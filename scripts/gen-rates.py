#!/usr/bin/env python3
"""Refresh the desktop plugin's offline USD-per-million-token price snapshot.

By default fetches the public catalogs over HTTPS with curl. For a reproducible
refresh, give --input-dir with models.dev.json, openrouter.json (all pages merged
into data), deepinfra.json, opencode-go.json, opencode.json, vercel.json and
kilo.json, and --as-of with the date they were fetched.
"""
import argparse
import json
import math
import os
import re
import subprocess
import tempfile
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.parse import urljoin, urlsplit

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "desktop" / "plugin.js"
DEEPSEEK_DOC = ROOT / "scripts" / "deepseek-pricing.json"
MODELS_DEV = "https://models.dev/api.json?type=all"
OPENROUTER = "https://openrouter.ai/api/v1/models?limit=500"
DEEPINFRA = "https://api.deepinfra.com/models/list"
PLATFORMS = ROOT / "scripts" / "priority-platforms.json"
DIRECT_FEEDS = {
    "opencode-go": "https://opencode.ai/inference/go/v1/models",
    "opencode": "https://opencode.ai/inference/v1/models",
    "vercel": "https://ai-gateway.vercel.sh/v1/models",
    "kilo": "https://api.kilo.ai/api/gateway/models",
}

# For unknown routes, references may come ONLY from the lab's own service. A lab
# can also resell other labs' models, so require canonical_model_id to agree.
PUBLISHERS = {
    "alibaba": "alibaba", "anthropic": "anthropic", "cohere": "cohere",
    "deepseek": "deepseek", "google": "google", "meta": "meta", "minimax": "minimax",
    "mistral": "mistral", "moonshotai": "moonshotai", "openai": "openai",
    "perplexity": "perplexity", "stepfun": "stepfun", "xai": "xai",
    "xiaomi": "xiaomi", "zai": "zhipuai",
}

BEGIN = "/* BEGIN GENERATED PRICING */"
END = "/* END GENERATED PRICING */"
BLOCK = re.compile(rf"^{re.escape(BEGIN)}\n.*?^{re.escape(END)}$", re.M | re.S)


def fetch(url):
    return subprocess.check_output([
        "curl", "--fail", "--silent", "--show-error", "--location", "--compressed",
        "--proto", "=https", "--proto-redir", "=https", "--retry", "1", "--max-time", "40",
        "--max-filesize", "33554432", "--header", "Cache-Control: no-cache", url,
    ], timeout=90)


def load_source(url, source_dir, name):
    return json.loads((source_dir / name).read_bytes() if source_dir else fetch(url),
                      parse_float=Decimal)


def router_models(source_dir):
    url = OPENROUTER
    seen = set()
    rows = []
    while url:
        origin = urlsplit(url)
        if ((origin.scheme, origin.netloc, origin.path) != ("https", "openrouter.ai", "/api/v1/models")
                or url in seen or len(seen) >= 20):
            raise ValueError("invalid or excessive OpenRouter pagination")
        seen.add(url)
        page = load_source(url, source_dir, "openrouter.json")
        if not isinstance(page.get("data"), list):
            raise ValueError("invalid OpenRouter models list")
        rows.extend(page["data"])
        link = (page.get("links") or {}).get("next")
        if not link:
            total = page.get("total_count")
            if total is not None and len({r.get("id") for r in rows}) != total:
                raise ValueError("OpenRouter catalog snapshot is incomplete")
            return rows
        if source_dir:
            raise ValueError("openrouter.json must include all pages when using --input-dir")
        url = urljoin(url, link)


def number(value, scale=1):
    if value is None or isinstance(value, bool):
        return None
    try:
        n = float(Decimal(str(value)) * scale)
    except (InvalidOperation, ValueError, OverflowError):
        return None
    if not math.isfinite(n) or n < 0:
        return None
    return int(n) if n.is_integer() else n


def rates(inp, out, cached=None, written=None, scale=1):
    a, b, c, w = (number(x, scale) for x in (inp, out, cached, written))
    if a is None or b is None:
        return None  # No partial quotes or negative/dynamic sentinels as zero.
    if w is not None:
        return [a, b, a if c is None else c, w]
    return [a, b, c] if c is not None and c != a else [a, b]


def catalog_rates(cost):
    return rates(cost.get("input"), cost.get("output"), cost.get("cache_read"), cost.get("cache_write"))


def router_rates(pricing):
    # The source reports USD per token, not per million. Do not present a
    # priced-per-request-only route as free token usage.
    row = rates(pricing.get("prompt"), pricing.get("completion"),
                pricing.get("input_cache_read"), pricing.get("input_cache_write"), 1_000_000)
    if row and not any(row) and any(number(pricing.get(k)) for k in ("request", "image", "audio", "web_search", "internal_reasoning")):
        return None
    return row


def infra_rates(pricing):
    if pricing.get("type") != "tokens":
        return None
    inp = pricing.get("cents_per_input_token")
    out = pricing.get("cents_per_output_token")
    cache_factor = number(pricing.get("rate_per_input_token_cached"))
    cached = Decimal(str(inp)) * Decimal(str(cache_factor)) if cache_factor is not None and number(inp) is not None else None
    return rates(inp, out, cached, scale=10_000)  # cents/token -> USD/Mtok


def collect(models, get_id, get_rates):
    out = {}
    for model in models:
        key = get_id(model)
        row = get_rates(model)
        if not isinstance(key, str) or not key or key.lower() == "__proto__" or row is None:
            continue
        key = key.lower()
        if key in out and out[key] != row:
            raise ValueError(f"conflicting quotes for {key}")
        out[key] = row
    return out


def build_table(catalog, router, infra):
    if not isinstance(catalog, dict) or not isinstance(infra, list):
        raise ValueError("invalid models.dev or DeepInfra catalog")
    table = {}
    for provider, entry in catalog.items():
        rows = collect((entry.get("models") or {}).items(), lambda m: m[0],
                       lambda m: catalog_rates(m[1].get("cost") or {}))
        if rows and provider != "__proto__":
            table[provider] = rows
    if not table:
        raise ValueError("models.dev did not return any token prices")

    router_rows = [(m.get("id"), m.get("pricing") or {}) for m in router]
    infra_rows = [(m.get("model_name"), m.get("pricing") or {}) for m in infra if not m.get("private")]
    direct_counts = {}
    for provider, rows, read_rates in (("openrouter", router_rows, router_rates), ("deepinfra", infra_rows, infra_rates)):
        direct = collect(rows, lambda m: m[0], lambda m: read_rates(m[1]))
        if not direct:
            raise ValueError(f"{provider} did not return any token prices")
        # Prefer the primary feed, including when a listed route has only
        # non-token or dynamic pricing. Keep registry rows outside that feed.
        reported = {k.lower() for k, _ in rows if isinstance(k, str)}
        table[provider] = {**{k: v for k, v in table.get(provider, {}).items() if k not in reported}, **direct}
        direct_counts[provider] = len(direct)
    return table, direct_counts


def publisher_references(catalog, table):
    """Map exact canonical IDs to priced IDs on the actual publisher's service."""
    refs = {}
    for provider, lab in PUBLISHERS.items():
        if provider not in table:
            continue
        candidates = {}
        for model_id, model in catalog[provider]["models"].items():
            target = model_id.lower()
            canonical = model.get("canonical_model_id", "").lower()
            if target in table[provider] and canonical.startswith(lab + "/"):
                candidates.setdefault(canonical, []).append(target)
        for canonical, targets in candidates.items():
            tail = canonical.partition("/")[2]
            # Prefer the publisher's exact route ID; where multiple aliases quote
            # different prices, don't guess which one is the base reference.
            exact = next((t for t in (tail, canonical) if t in targets), None)
            if exact or all(table[provider][t] == table[provider][targets[0]] for t in targets):
                refs[canonical] = [provider, exact or min(targets)]
    return refs


def apply_deepseek_references(catalog, table, refs, verified):
    """Documented aliases, not a general rewrite that removes version numbers."""
    for api_id, doc in verified["models"].items():
        seen = catalog.get("deepseek", {}).get("models", {}).get(api_id, {})
        if seen.get("canonical_model_id") != doc["canonical_id"]:
            raise ValueError(f"DeepSeek changed the version behind {api_id}; recheck {verified['source']}")
        if table.get("deepseek", {}).get(api_id) != doc["off_peak"]:
            raise ValueError(f"DeepSeek prices for {api_id} changed; recheck {verified['source']}")
        for model_id in [doc["canonical_id"], *doc["reference_ids"]]:
            refs[model_id] = ["deepseek", api_id]


def opencode_rates(model):
    text = (model.get("cost") or {}).get("text") or {}
    inp, out = text.get("input") or {}, text.get("output") or {}
    cache = inp.get("cache") or {}
    written = cache.get("write")
    if isinstance(written, dict):
        written = None  # Cache TTL is not present in Hermes token counters.
    return rates(inp.get("price"), out.get("price"), cache.get("read"), written)


def vercel_rates(model):
    p = model.get("pricing") or {}
    if model.get("type") not in ("language", "embedding"):
        return None
    return rates(p.get("input"), p.get("output", 0 if model["type"] == "embedding" else None),
                 p.get("input_cache_read"), p.get("input_cache_write"), 1_000_000)


def apply_priority_catalogs(catalog, table, feeds, router, infra, manifest):
    """Retain exact platform/model rules even when they are not USD/token."""
    routes = {}
    for p in manifest["platforms"]:
        for slug in p["routes"]:
            plan_table = manifest["plans"]
            plan = plan_table.get(slug, {})
            plan = {**plan_table.get(plan.get("sameRulesAs"), {}), **plan}
            time_sensitive = {m for tariff in plan.get("timeTariffs", []) for m in tariff["models"]}
            entry = catalog.get(slug, {})
            records = {m.lower(): v for m, v in (entry.get("models") or {}).items()}
            if slug in feeds:
                feed, models = feeds[slug], None
                if isinstance(feed, dict):
                    models = feed.get("data")
                if (not isinstance(models, list) or not models or
                        any(not isinstance(m, dict) or not isinstance(m.get("id"), str) or not m["id"] or
                            m["id"].lower() == "__proto__" for m in models)):
                    raise ValueError(f"invalid {slug} direct model list")
                records = {m["id"].lower(): m for m in models}
                if len(records) != len(models):
                    raise ValueError(f"duplicate {slug} model IDs")
                parser = (opencode_rates if slug.startswith("opencode") else vercel_rates if slug == "vercel"
                          else lambda m: router_rates(m.get("pricing") or {}))
                table[slug] = collect(models, lambda m: m["id"], parser)
                if not table[slug]:
                    raise ValueError(f"no {slug} direct token rates")
            elif slug == "openrouter":
                records.update((m["id"].lower(), m) for m in router if isinstance(m.get("id"), str))
            elif slug == "deepinfra":
                records.update((m["model_name"].lower(), m) for m in infra if isinstance(m.get("model_name"), str) and not m.get("private"))
            for m, quote in manifest.get("verifiedModelQuotes", {}).get(slug, {}).items():
                if not isinstance(quote.get("rates"), list) or len(quote["rates"]) not in (2, 3, 4) or any(number(v) is None for v in quote["rates"]):
                    raise ValueError(f"invalid verified quote for {slug}/{m}")
                records.setdefault(m, {})
                table.setdefault(slug, {})[m] = quote["rates"]
            if not records:
                raise ValueError(f"no public catalog for priority route {slug}")
            flat = table.get(slug, {})
            if plan.get("kind") == "plan-only":
                # Registry zeros mean included in a paid plan, not a free API.
                table.pop(slug, None)
                flat = {}
            model_rules = {}
            for m, row in records.items():
                if m == "__proto__":
                    continue
                if plan.get("kind") == "plan-only":
                    model_rules[m] = {"kind": "quota"}  # Plan-native terms are in the route record.
                    continue
                raw = row.get("pricing") or row.get("cost") or {}
                rule = {"kind": "token" if m in flat else "not-token"}
                if slug.startswith("opencode"):
                    text = raw.get("text") or {}
                    cache = (text.get("input") or {}).get("cache") or {}
                    if set(raw) - {"text"} or any(v.get("overrides") for v in text.values()) or isinstance(cache.get("write"), dict):
                        rule["details"] = raw
                    if any(v.get("overrides") for v in text.values()) or any(
                        set(v.get("when", {})) - {"batch", "date"} or any(k == "gt" or k == "gte" for k in (v.get("when", {}).get("date") or {}))
                        for v in raw.get("multipliers", [])
                    ):
                        rule["needsDetail"] = True
                    if isinstance(cache.get("write"), dict):
                        rule["needsCacheTtl"] = True
                    if row.get("go", {}).get("monthly_usage"):
                        rule["monthlyUsageUsd"] = row["go"]["monthly_usage"]
                else:
                    conditional = {k: v for k, v in raw.items() if k not in {
                        "input", "output", "cache_read", "cache_write", "prompt", "completion", "input_cache_read", "input_cache_write"
                    } and v not in (0, "0", False, None, [], {})}
                    if conditional:
                        rule["details"] = conditional
                    if any(conditional.get(k) for k in ("tiers", "context_over_200k", "input_tiers", "output_tiers")):
                        rule["needsDetail"] = True
                if m in time_sensitive:
                    rule["needsDetail"] = True
                # Flat rows are already in FALLBACK_RATES; don't duplicate them.
                if rule != {"kind": "token"}:
                    model_rules[m] = rule
            routes[slug] = {"platform": p["name"], "source": plan.get("source", p["source"]),
                            "feed": DIRECT_FEEDS.get(slug, {"openrouter": OPENROUTER, "deepinfra": DEEPINFRA}.get(slug, MODELS_DEV)),
                            "listed": len(records), "baseQuotes": len(flat), "plan": plan, "models": model_rules}
            if slug in manifest.get("verifiedModelQuotes", {}):
                routes[slug]["verifiedModelQuotes"] = manifest["verifiedModelQuotes"][slug]
    return routes


def literal(name, entries):
    compact = lambda v: json.dumps(v, sort_keys=True, separators=(",", ":"), allow_nan=False, default=float)
    lines = [f"  {compact(key)}:{compact(value)}" for key, value in sorted(entries.items())]
    return f"const {name} = /* @generated */ {{\n" + ",\n".join(lines) + "\n}"


def replace_snapshot(source, table, refs, as_of, platforms=None):
    block = "\n".join([
        BEGIN, f"// Public token-price snapshot retrieved {as_of} (UTC). Run scripts/gen-rates.py to refresh.",
        literal("FALLBACK_RATES", table), literal("PUBLISHER_REFS", refs),
        literal("BILLING_ROUTES", platforms or {}), END,
    ])
    updated, count = BLOCK.subn(lambda _: block, source)
    if count != 1:
        raise ValueError("expected exactly one generated pricing block in desktop/plugin.js")
    return updated


def write_atomic(path, content):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as out:
        staged = Path(out.name)
        try:
            out.write(content)
            out.close()
            staged.chmod(path.stat().st_mode & 0o777)
            os.replace(staged, path)
        finally:
            staged.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", type=Path, help="replay downloaded public catalogs without networking")
    parser.add_argument("--as-of", type=date.fromisoformat, help="UTC date of an offline input snapshot (YYYY-MM-DD)")
    parser.add_argument("--check", action="store_true", help="report whether the snapshot is current without writing")
    parser.add_argument("--report", action="store_true", help="print catalog coverage per priority platform")
    args = parser.parse_args()
    if bool(args.input_dir) != bool(args.as_of):
        parser.error("--input-dir and --as-of must be supplied together")
    as_of = args.as_of or datetime.now(timezone.utc).date()

    try:
        catalog = load_source(MODELS_DEV, args.input_dir, "models.dev.json")
        router = router_models(args.input_dir)
        infra = load_source(DEEPINFRA, args.input_dir, "deepinfra.json")
        table, direct_counts = build_table(catalog, router, infra)
        manifest = json.loads(PLATFORMS.read_text(encoding="utf-8"))
        feeds = {slug: load_source(url, args.input_dir, f"{slug}.json") for slug, url in DIRECT_FEEDS.items()}
        platforms = apply_priority_catalogs(catalog, table, feeds, router, infra, manifest)
        refs = publisher_references(catalog, table)
        apply_deepseek_references(catalog, table, refs, json.loads(DEEPSEEK_DOC.read_text(encoding="utf-8")))
        current = PLUGIN.read_text(encoding="utf-8")
        updated = replace_snapshot(current, table, refs, as_of, platforms)
        if args.check and updated != current:
            parser.exit(1, "snapshot differs; run the generator without --check to update it\n")
        if not args.check and updated != current:
            write_atomic(PLUGIN, updated)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError) as error:
        parser.exit(1, f"price refresh failed; snapshot not updated: {error}\n")

    print(f"{as_of} | {len(table)} providers | {sum(map(len, table.values()))} provider/model prices"
          f" | {len(refs)} publisher IDs/aliases | direct prices: {direct_counts}")
    if args.report:
        print("Platform | Routes | Listed IDs | USD/token base quotes")
        for entry in manifest["platforms"]:
            rows = [platforms[slug] for slug in entry["routes"]]
            print(f"{entry['name']} | {len(rows)} | {sum(row['listed'] for row in rows)} | "
                  f"{sum(row['baseQuotes'] for row in rows)}")
        print(f"{len(manifest['platforms'])} priority platforms | {len(platforms)} routes"
              f" | {sum(row['listed'] for row in platforms.values())} listed IDs (per route)"
              f" | {sum(row['baseQuotes'] for row in platforms.values())} base quotes")


if __name__ == "__main__":
    main()
