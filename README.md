# Token & Cost Meter

**English** · [简体中文](README.zh-CN.md)

Live token usage, estimated USD cost, and prompt-cache savings for Hermes Desktop — in the
status bar, in a session pane, and in a per-day ledger that survives restarts.

When Hermes doesn't report a cost, the plugin can estimate one from available rates.
On subscription routes, a public-price estimate is neither a charge nor a measure of quota used.

![Status bar chip: 505.4k input, 104.6k output, $12.45 session cost, 97% cache hit, $13.16 today](image/statusbar-chip-en.png)

## What you get

- **Status bar chip** — input/output tokens, session cost, cache hit rate, today's total.
- **Session pane** — this session's breakdown, the rates applied, and cache savings, with the rate source named.
- **Ledger page** — totals by model, with daily records kept for 400 days. Export CSV or copy JSON.
- **Bilingual UI** — English and 简体中文, following the app language.

## Install

Install from the [official Hermes Marketplace](https://hermesagent.com/marketplace/token-cost-meter):

```bash
hermes plugins install token-cost-meter
```

Then in the desktop app: enable its **Desktop** switch under **Capabilities → Plugins**,
or press **⌘K → Reload desktop plugins** if you copied it in by hand. No `config.yaml`
entry is needed — this is a pure front-end plugin.

Installing the latest commit from GitHub instead of the reviewed catalog version:

```bash
hermes plugins install IT-dreamer/token-cost-meter
```

To install a specific GitHub commit, add `--ref <commit-sha>`. For a manual install,
copy `desktop/plugin.js` to `~/.hermes/desktop-plugins/token-cost-meter/plugin.js`
and reload desktop plugins.

## In Hermes Desktop

These captures are from a development build. Rate labels may differ from the marketplace build.

The **Tokens & Cost** tab in the right pane shows this session's token breakdown,
prompt-cache hit rate, and the rates behind its estimate.

![Hermes Desktop session pane showing DeepSeek Flash usage, a 94% cache hit rate, and the source of the estimated cost](image/desktop-session.png)

Click the status bar readout or choose **Tokens & Cost** in the left sidebar to open
the ledger. Use the date filters to review recorded usage by model.

![Hermes Desktop ledger showing date filters, a per-model cost estimate, and buttons to export CSV or copy JSON](image/desktop-ledger.png)

## Scope & accuracy

- **Estimates, not bills** — public list rates; a cost reported by the gateway always wins.
- **Desktop only** — CLI/TUI usage never reaches this ledger.
- **No backfill** — recording starts when the plugin is installed.
- **Local only** — data stays in the plugin's own storage; no network calls.

Bundled rates are a snapshot. To refresh them in a source checkout, run
`python3 scripts/gen-rates.py`.

## License

Apache-2.0
