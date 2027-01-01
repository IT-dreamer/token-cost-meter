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

Then enable the **Desktop** switch under **Capabilities → Plugins**. For recorded
session and profile totals, also enable the backend in each profile you want to view:

```bash
hermes -p <profile> plugins enable token-cost-meter
```

Install the full package in that profile if needed. The standalone `plugin.js`
continues to show Desktop-observed usage only.

Installing the latest commit from GitHub instead of the reviewed catalog version:

```bash
hermes plugins install IT-dreamer/token-cost-meter
```

Manual copy and commit pinning: [docs/TECHNICAL.md](docs/TECHNICAL.md#install-options).

## In Hermes Desktop

The **Tokens & Cost** tab in the right pane shows this session's token breakdown,
prompt-cache hit rate, and the rates behind its estimate.

![Hermes Desktop session pane showing DeepSeek Flash usage, a 94% cache hit rate, and the source of the estimated cost](image/desktop-session.png)

Click the status bar readout or choose **Tokens & Cost** in the left sidebar to open
the ledger. Use the date filters to review recorded usage by model.

![Hermes Desktop ledger showing date filters, a per-model cost estimate, and buttons to export CSV or copy JSON](image/desktop-ledger.png)

## Scope & accuracy

- **Recorded session total** — includes persisted subagents, background review and auxiliary calls. Recorded cost may be partial; it is not an invoice.
- **Recorded profile total** — the ledger page shows all retained usage for the selected profile, including CLI, Bot Chat and Kanban runs whose usage Hermes persisted. Switch to the executing profile to see its work. It is not charged to the caller's conversation.
- **Dated ledger and exports** — still cover Desktop-observed usage only. Hermes' cumulative records cannot reconstruct exact per-day usage, so recorded totals are shown separately and never added to the dated ledger.
- **Profile-scoped** — the backend reads only the active profile's usage database through Hermes; it does not send usage to a pricing service.

Pricing order, token accounting, ledger internals and rate-table refresh:
[docs/TECHNICAL.md](docs/TECHNICAL.md).

## License

Apache-2.0
