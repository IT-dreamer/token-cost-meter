"""Read-only totals for the profile admitted by Hermes' plugin host."""

from contextlib import closing
from pathlib import Path
import sqlite3
import time
from typing import Optional

from fastapi import APIRouter, HTTPException, Query

router = APIRouter()

# Walk up only compression edges. Walk down compression and delegate edges.
# UNION (not UNION ALL) visits each session once even if legacy lineage cycles.
CHILD_FLAGS = "CASE WHEN json_valid(c.model_config) THEN c.model_config ELSE '{}' END"
BRANCH = f"json_extract({CHILD_FLAGS}, '$._branched_from')"
DELEGATE = f"json_extract({CHILD_FLAGS}, '$._delegate_from')"
RESET = f"json_extract({CHILD_FLAGS}, '$._reset_from')"
# Compaction can inherit model_config; markers pointing at an earlier segment
# must not cut the continuation of a branched or delegated conversation.
SEPARATE_FORK = f"{BRANCH} IS p.id OR {RESET} IS p.id"
CONTINUATION = f"""c.source = p.source AND NOT ({SEPARATE_FORK})
      AND {DELEGATE} IS NOT p.id
      AND COALESCE(c.end_reason, '') NOT IN ('ws_orphan_reap', 'orphaned_compression')"""

SESSION_SCOPE = f"""
WITH RECURSIVE
ancestors(id) AS (
    SELECT id FROM sessions WHERE id = ?
    UNION
    SELECT p.id FROM ancestors a
    JOIN sessions c ON c.id = a.id
    JOIN sessions p ON p.id = c.parent_session_id
    WHERE p.end_reason = 'compression' AND {CONTINUATION}
),
included(id) AS (
    SELECT id FROM ancestors
    UNION
    SELECT c.id FROM included i JOIN sessions p ON p.id = i.id
    JOIN sessions c ON c.parent_session_id = p.id
    WHERE NOT ({SEPARATE_FORK})
      AND (
        c.source = 'subagent' AND (
            p.source <> 'subagent' OR p.end_reason IS NOT 'compression'
            OR {DELEGATE} IS p.id
        )
        OR (p.end_reason = 'compression' AND {CONTINUATION})
      )
)
"""

TOTALS = """
SELECT model, billing_provider AS provider,
       SUM(input_tokens) AS input, SUM(output_tokens) AS output,
       SUM(cache_read_tokens) AS cacheRead, SUM(cache_write_tokens) AS cacheWrite,
       SUM(api_call_count) AS calls,
       SUM(CASE WHEN actual_cost_usd > 0 THEN actual_cost_usd ELSE estimated_cost_usd END) AS recordedCost,
       SUM(CASE WHEN actual_cost_usd > 0 OR estimated_cost_usd > 0 THEN 0 ELSE
           input_tokens + output_tokens + cache_read_tokens + cache_write_tokens END) AS unpricedTokens
FROM session_model_usage
"""


def read_usage(db: Path, session_id: Optional[str] = None) -> list[dict]:
    """Return one row per recorded model/provider, never merge live counters."""
    sql = TOTALS
    params = ()
    if session_id is not None:
        sql = SESSION_SCOPE + sql + ' JOIN included ON included.id = session_model_usage.session_id'
        params = (session_id,)
    sql += ' GROUP BY model, billing_provider ORDER BY model, billing_provider'
    deadline = time.monotonic() + 2.0
    with closing(sqlite3.connect(db.absolute().as_uri() + '?mode=ro', uri=True, timeout=0.5)) as conn:
        conn.row_factory = sqlite3.Row
        conn.set_progress_handler(lambda: int(time.monotonic() >= deadline), 10000)
        return [dict(row) for row in conn.execute(sql, params)]


@router.get('/usage')
def usage(session_id: Optional[str] = Query(default=None, min_length=1, max_length=256)) -> dict:
    from hermes_constants import get_hermes_home

    # Never take a profile or filesystem path from the caller. The gateway routes
    # the call to the consented profile's own host before this function runs.
    home = get_hermes_home()
    profile = home.name if home.parent.name == 'profiles' else 'default'
    try:
        rows = read_usage(home / 'state.db', session_id)
    except sqlite3.Error:
        raise HTTPException(status_code=503, detail='Persisted usage unavailable') from None
    return {'version': 1, 'profile': profile, 'sessionId': session_id, 'rows': rows}
