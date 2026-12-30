# Token & Cost Meter

**English** · [简体中文](README.zh-CN.md)

A Hermes Desktop plugin that shows, live in the status bar, how many tokens the
focused session has burned, what that costs in USD, and how much the prompt
cache is saving you. Everything it observes is folded into a local per-day
ledger, so the numbers are still there after you restart Hermes.

<img src="image/statusbar-chip-en.png" alt="Status bar chip: 505.4k input, 104.6k output, $12.45, 97% cache hit, $13.16 today" width="520">

Click the chip for the full ledger: today / 7 days / this month / all time,
broken down per model, with cache hit rate and savings per row.

## Why it exists

Hermes' gateway reports live token counters, but the cost side has two gaps:

- **Only 7 providers report pricing.** `hermes_cli/models_pricing.py` fetches
  live rates for `openrouter`, `nous`, `ai-gateway`, `novita`, `deepinfra`,
  `fireworks` and `kilocode`. Everything else — notably subscription/OAuth
  routes like **GitHub Copilot** — returns an empty `pricing` block, so a naive
  reader just shows "pricing unavailable".
- **The counters reset.** They live in the agent process, so quitting Hermes
  zeroes them. Nothing backfills them from the database on restart.

This plugin closes both: a bundled public price snapshot covers routes Hermes
doesn't price, and a `ctx.storage` ledger keeps the history.

## Install

### From this repository

```bash
hermes plugins install IT-dreamer/token-cost-meter
```

Hermes will note that this is a custom, unreviewed source — it is not (yet) in
the official plugin catalog. To pin an exact commit rather than tracking the
default branch:

```bash
hermes plugins install IT-dreamer/token-cost-meter --ref <40-char-commit-sha>
```

### Manually

Copy `desktop/plugin.js` into your desktop plugin directory:

```bash
mkdir -p ~/.hermes/desktop-plugins/token-cost-meter
cp desktop/plugin.js ~/.hermes/desktop-plugins/token-cost-meter/
```

Then in the Hermes desktop app: **⌘K → Reload desktop plugins**.

No entry in `config.yaml` is needed — this is a pure front-end plugin.

## What you get

**Status bar chip** — input/output tokens, session cost, cache hit rate, and
today's running total. Hover for details.

**Right-hand pane** — this session's token breakdown, the rates being applied,
and a prompt-cache section (hit rate, cached vs fresh, dollars saved). Range
totals live on the ledger page. Totals are kept per conversation, so reopening a
conversation after quitting Hermes shows what it has cost so far (conversations
from before v1.0.0 start counting from their next reply). It opens as a tab next
to **Files**, so the title bar's right-sidebar toggle shows and hides it too.

<img src="image/session-pane-en.png" alt="Session pane: claude-opus-5 on github-copilot, $12.45, 15.22M total tokens, 97% cache hit rate, $65.73 saved, rates $5/$25/$0.5 per Mtok" width="340">

**Ledger page** — a sortable per-model table across four time ranges, with a
grand total, aggregate cache hit rate and total savings.

Bilingual: English and 简体中文, following the app's language setting.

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
keeps prompt tokens with an unknown split, omits the combined hit rate, and
does not estimate their charges from token rates.

## Priority platforms and subscription plans

The [priority manifest](scripts/priority-platforms.json) selects 20 platforms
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

Gateway counters are cumulative per live agent. The ledger tracks the ordered
session stream and starts from zero only at a confirmed agent boundary. A model
returning later in the same conversation is a new run, not a continuation of
its old counters. Replays are fenced; ambiguous boundaries or replay gaps can
leave the ledger incomplete rather than double-counting. Totals are kept for
400 local calendar days and bucketed by **profile + provider + model**.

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

Two honest limitations:

- **No backfill.** Only usage seen while the plugin was running is recorded.
  Sessions from before you installed it aren't in the ledger.
- **Desktop only.** Usage from the CLI/TUI doesn't reach this ledger.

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
the documented aliases are recorded in [scripts/deepseek-pricing.json](scripts/deepseek-pricing.json).
The bundled estimate uses the **off-peak** baseline; it does not infer which
pricing window a request used. If the upstream version or base rates change,
recheck the official page and update the verified data before regenerating.

## Accuracy

These are **estimates**, not billing data. The snapshot represents public base
token rates in USD, not every negotiated price, account plan, service tier,
long-context surcharge, or per-call/tool/image fee. A publisher reference across
providers is not a claim about what your private gateway or subscription charged.

## License

Apache-2.0
