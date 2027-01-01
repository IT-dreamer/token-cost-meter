# Technical details

The details behind [Token & Cost Meter](../README.md): install options, how the
cost is computed, what the ledger stores, and how the bundled rate table is
refreshed.

## Install options

### Pin a specific commit

`hermes plugins install IT-dreamer/token-cost-meter` tracks the default branch.
To pin an exact commit instead:

```bash
hermes plugins install IT-dreamer/token-cost-meter --ref <40-char-commit-sha>
```

Hermes notes that this is a custom, unreviewed source — the catalog entry
(`hermes plugins install token-cost-meter`) installs the reviewed, pinned version.

### Manual install

Copy `desktop/plugin.js` into your desktop plugin directory:

```bash
mkdir -p ~/.hermes/desktop-plugins/token-cost-meter
cp desktop/plugin.js ~/.hermes/desktop-plugins/token-cost-meter/
```

Then in the Hermes desktop app: **⌘K → Reload desktop plugins**.

The standalone frontend only shows Desktop-observed usage. To enable persisted
totals, install the full package and run `hermes -p <profile> plugins enable token-cost-meter`
for the profile you want to view.

### Persisted totals (issue #10)

The authenticated Hermes plugin route `GET /api/plugins/token-cost-meter/usage`
queries the admitted profile's `state.db` read-only. With `session_id`, it
returns totals for the session, compression lineage and delegate descendants;
without it, it summarizes retained model-usage rows across the profile. Rows
are grouped by model/provider, with cache reads and writes separate. Both paths
use `session_model_usage` once: cache-warm accounting and live event counters
are not added on top. Costs are the recorded estimates/amounts and may be partial.

The Desktop queries the backend about every 15 seconds while a consuming view
is mounted. It scope-checks the response and falls back to the observed view
when the backend is unavailable. No old ledger records are rewritten. The
profile lifetime total is separate from the date filters and exports, which
still represent Desktop-observed events only. Exact historic daily allocation
requires timestamped per-call records rather than cumulative model-usage rows;
cross-profile caller attribution requires an explicit execution link.

The pane shows a price from the first of these that has one, never from a
source that only reports unpriced tokens: the persisted totals, then the
conversation's ledger bucket, then the live counters priced at their resolved
rates. A persisted row the gateway could not bill (`cost_status: "unknown"`,
both cost columns zero) does not suppress the ledger's settled amount, and a
conversation with no bucket yet is still shown at an estimate instead of no
price at all. A route with no rate anywhere stays `n/a` — that is a pricing gap,
not a display gap.

## How the cost is computed

Rates are resolved in this order, and the pane always tells you which one it
used:

| # | Source | Shown as |
|---|--------|----------|
| 1 | The active provider's live catalog pricing | `computed from catalog pricing` |
| 2 | Rates remembered from an earlier live hit on that route | `remembered catalog rates` |
| 3 | The serving provider's row in the bundled snapshot | `estimated from bundled provider rates` |
| 4 | The exact model on its publisher's own service | ⚠ `public reference — not your route’s bill` |
| 5 | No match | `n/a` (the token counts are still recorded) |

Prices are keyed by **provider and model ID**, not model name alone. The fallback
uses a publisher reference only for an exact version or a documented alias. It
never substitutes a different model version or an unrelated reseller's quote.
When the gateway itself reports a cost, that takes priority over the catalog
estimate.

### Token streams

Hermes' `CanonicalUsage` defines `prompt = input + cache_read + cache_write`, so
each stream is billed at its own rate rather than counted twice:

- `input` → the input rate
- `cache_read` and `cache_write` → their published rates, falling back to the input rate if unavailable
- `output` → the output rate

### Cache savings

Savings is what the cached tokens *would* have cost at the full input rate,
minus what they cost at the cache-read rate. This metric does not subtract
cache-write fees; those are included in the usage cost when known.

The ledger uses raw cache read/write counters from `session.usage` when present.
If the gateway only supplies rounded `cache_hit_pct`, that percentage can be
shown live, but it does not establish a cache split for the ledger. The ledger
keeps prompt tokens with an unknown split, omits the combined hit rate, and does
not estimate their charges from token rates.

## Priority platforms and subscription plans

The [priority manifest](../scripts/priority-platforms.json) selects 20 platforms
using public traffic samples, developer gateway comparisons, and coding-plan
adoption proxies. It is **not a market-share ranking**. The rest of the public
registry is still included. The generated `BILLING_ROUTES` map keeps the source,
plan terms and conditional model rules; the base rates are in `FALLBACK_RATES`.
OpenCode Go and Console, Kilo and Vercel are read from their public endpoints,
in addition to the existing direct OpenRouter and DeepInfra sources. Other
platforms use the public registry and any explicitly sourced exact overrides.

- OpenCode Go's token rate measures **plan usage value**, not cash paid. For a
  confirmed Token Harbor route, `mimo-v2.5` uses Token Harbor's own exact quote,
  never Xiaomi's v2.6 rate. Token Harbor Pass charges can differ from the base
  token rate displayed.
- Credit/request quotas, subscription fees and optional overages are not
  converted to cash from local counters. Plan routes without a USD token
  quote show no amount rather than `$0`. Per-request context tiers, timed
  surcharges and variable cache write TTLs require the relevant billing detail;
  where it is missing, those deltas remain unpriced. A gateway-reported cost
  still takes precedence. Audio/video, tool fees, taxes and account-wide
  remaining allowance are not reconstructed by this desktop token ledger.
- A private or unidentified route never borrows another aggregator's price.
  Custom OpenCode and Token Harbor routes use the official platform base rate
  only when the current session catalog identifies the official HTTPS endpoint.

Run the generator with `--report` to see the number of model IDs and base
quotes per platform. Use `--check` with the same downloaded inputs and date
to check that the snapshot is reproducible.

## The ledger

Gateway counters are cumulative per live agent. The ledger serializes events
and keeps checkpoints by **Desktop connection + runtime session ID**, not by
the focus-dependent profile fallback. Totals are kept for 400 local calendar
days and bucketed by **profile + provider + model**.

Conversation totals are scoped to the connection and the durable session ID
announced by `session.info`. Until that binding is known, increments go only
to the dated ledger and the conversation's coverage is marked partial once
it is identified. Focus changes cannot bind a runtime to a different chat.
Old unscoped conversation buckets remain on disk but are not mixed into
connection-scoped views, since their originating connection is unknown.

The primary gateway is one identity, not two: frames arrive stamped
`connectionId: "local"`, while the renderer's owner hint reports that same
connection as absent, so both sides normalize `"local"` to an empty connection
before keying a checkpoint or a conversation bucket. A named remote connection
keeps its own key and never borrows the local buckets. Buckets written by an
earlier build under the literal `"local"` key are still read, and a conversation
holding one under each shape is shown as one merged total rather than whichever
half the lookup happened to find.

An unknown first reading is a baseline only. The ledger counts from zero if
it observes a raw zero reading or a live, ordered lazy-agent boundary. On the
same route and replay epoch, a live raw reading stamped with a newer canonical
execution claim can replace the baseline when both prompt tokens and API calls
roll back and output does not increase. That reading is not charged; only
subsequent increments are. A turn stamp alone, a projection, or a replay is
not reset evidence. Without this evidence the ledger preserves the high-water
mark and may remain incomplete rather than double-counting. Old profile-keyed
checkpoints are not reused, and previously booked amounts are not rewritten.

**Costs are settled when recorded.** Each delta is priced at that moment with the
provider identified by the usage stream, not the selection returned by
`model.options`. The catalog supplies rates only. Dollars are stored with
their rate source (`gateway` / `live` / `remembered` / `bundled` / `official` / `planvalue`;
older records may use `foreign`).
A later catalog change never rewrites history. Tokens with no known rate are
counted separately and the total is shown as `≥`.

Ledgers from 1.x (`ledger.v1`, tokens only) are migrated to `ledger.v2` on first
load; the old key is left untouched as a backup. Those rows are labelled
"pre-1.0" and are still estimated at current rates, since no price was stored.

The full page exports the ledger as CSV (one row per day × bucket, with the cost
basis) or copies it as JSON. A failed storage write raises a warning instead of
being silently dropped.

Accounting consumes `session.usage`, `message.complete`, and the gateway’s
session/stream boundary events. The focused desktop snapshot is display-only.
Existing ledger amounts are not rewritten when the checkpoint format changes.

Data lives in the plugin's own `ctx.storage` namespace. Nothing is sent
anywhere.

## Refreshing the rate table

Run from this checkout (Python 3.9+ and `curl`; no API keys required):

```bash
python3 scripts/gen-rates.py
```

It fetches [models.dev’s public catalog](https://models.dev/api.json?type=all)
without a provider whitelist, using the [OpenRouter Models API](https://openrouter.ai/api/v1/models)
and [DeepInfra model catalog](https://api.deepinfra.com/models/list) over models.dev
for IDs in those two feeds. It records the snapshot date and prints the number
of priced provider/model pairs. Download or validation failures leave the previous
snapshot intact. For an offline replay, see `python3 scripts/gen-rates.py --help`.
The plugin does not fetch these public feeds at runtime.

[DeepSeek’s official pricing](https://api-docs.deepseek.com/quick_start/pricing/)
identifies API ID `deepseek-flash` as `DeepSeek-V4.1-Flash-1214`.
Its Flash reference is **$0.15 input / $0.60 output / $0.003 cached input** per
million tokens off-peak, and **$0.30 / $1.20 / $0.006** at peak. Both tiers and
the documented aliases are recorded in [scripts/deepseek-pricing.json](../scripts/deepseek-pricing.json).
The bundled estimate uses the **off-peak** baseline; it does not infer which
pricing window a request used. If the upstream version or base rates change,
recheck the official page and update the verified data before regenerating.

## Accuracy

These are **estimates**, not billing data. The snapshot represents public base
token rates in USD, not every negotiated price, account plan, service tier,
long-context surcharge, or per-call/tool/image fee. A publisher reference across
providers is not a claim about what your private gateway or subscription charged.

## Limitations

- **No backfill.** Only usage seen while the plugin was running is recorded.
  Sessions from before you installed it aren't in the ledger.
- **Desktop only.** Usage from the CLI/TUI doesn't reach this ledger.
