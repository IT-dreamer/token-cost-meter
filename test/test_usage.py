import importlib.util
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch


class UsageTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / 'state.db'
        with sqlite3.connect(self.db) as conn:
            conn.executescript('''
                CREATE TABLE sessions(id TEXT PRIMARY KEY, parent_session_id TEXT, source TEXT,
                                      model_config TEXT, end_reason TEXT);
                CREATE TABLE session_model_usage(session_id TEXT, model TEXT, billing_provider TEXT,
                    task TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER,
                    cache_write_tokens INTEGER, api_call_count INTEGER, estimated_cost_usd REAL,
                    actual_cost_usd REAL, cost_status TEXT);
                INSERT INTO sessions VALUES
                    ('root', NULL, 'desktop', NULL, 'compression'),
                    ('tip', 'root', 'desktop', NULL, NULL),
                    ('child', 'root', 'subagent', '{"_delegate_from":"root"}', NULL),
                    ('nested', 'child', 'subagent', '{"_delegate_from":"child"}', NULL),
                    ('branch', 'root', 'desktop', '{"_branched_from":"root"}', 'compression'),
                    ('branch-tip', 'branch', 'desktop', '{"_branched_from":"root"}', NULL),
                    ('orphan', 'root', 'desktop', NULL, 'ws_orphan_reap'),
                    ('worker', NULL, 'kanban', NULL, NULL),
                    ('reset', 'root', 'desktop', '{"_reset_from":"root"}', NULL);
            ''')
            for sid, task, n in [('root', '', 10), ('tip', '', 20), ('child', '', 30),
                                 ('nested', '', 40), ('root', 'background_review', 50),
                                 ('tip', 'cache_warm', 60), ('branch', '', 70), ('worker', '', 80),
                                 ('reset', '', 90), ('branch-tip', '', 100), ('orphan', '', 110)]:
                conn.execute('INSERT INTO session_model_usage VALUES (?, ?, ?, ?, ?, 1, 2, 3, 1, 0, 0, NULL)',
                             (sid, 'model', 'vendor', task, n))

    def read(self, session=None):
        path = Path(__file__).resolve().parents[1] / 'dashboard' / 'plugin_api.py'
        if not path.exists():
            self.fail('The plugin cannot read persisted background usage yet')
        spec = importlib.util.spec_from_file_location('token_cost_usage_api', path)
        module = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, fastapi=MagicMock()):
            spec.loader.exec_module(module)
        return module.read_usage(self.db, session)

    def test_session_counts_auxiliary_and_nested_children_once_but_not_branch_or_worker(self):
        for sid in ('tip', 'root'):
            rows = self.read(sid)
            self.assertEqual(sum(r['input'] for r in rows), 210)
            self.assertEqual(sum(r['cacheRead'] for r in rows), 12)
        for sid in ('branch', 'branch-tip'):
            self.assertEqual(sum(r['input'] for r in self.read(sid)), 170)
        self.assertEqual(sum(r['input'] for r in self.read('child')), 70)

    def test_profile_includes_headless_execution_without_inflating_child_or_warmer(self):
        rows = self.read()
        self.assertEqual(sum(r['input'] for r in rows), 660)
        self.assertEqual(sum(r['calls'] for r in rows), 11)
        self.assertEqual(self.read("' OR 1=1 --"), [])

    def test_group_does_not_mark_all_tokens_priced_when_only_one_row_has_cost(self):
        with sqlite3.connect(self.db) as conn:
            conn.execute("UPDATE session_model_usage SET estimated_cost_usd=0.5 WHERE task='background_review'")
        row = self.read()[0]
        self.assertEqual(row['recordedCost'], 0.5)
        self.assertEqual(row.get('unpricedTokens'), 670)

    def test_missing_database_is_not_created(self):
        self.db.unlink()
        with self.assertRaises(sqlite3.OperationalError):
            self.read()
        self.assertFalse(self.db.exists())
