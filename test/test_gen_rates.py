"""Offline regression tests for the generator's input schemas and provenance."""
import importlib.util
import json
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "scripts" / "gen-rates.py"
SPEC = importlib.util.spec_from_file_location("gen_rates", SOURCE)
GEN = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(GEN)


class CatalogPrices(unittest.TestCase):
    def test_usd_token_and_cache_fields_are_normalized_without_guessing(self):
        self.assertEqual(GEN.router_rates({
            "prompt": "0.00000005", "completion": "0.00000024", "input_cache_read": "0.000000018",
        }), [0.05, 0.24, 0.018])
        self.assertEqual(GEN.infra_rates({
            "type": "tokens", "cents_per_input_token": 1.4e-5, "cents_per_output_token": 4.2e-5,
            "rate_per_input_token_cached": 0.03,
        }), [0.14, 0.42, 0.0042])
        self.assertEqual(GEN.catalog_rates({"input": 2, "output": 10, "cache_read": 0, "cache_write": 3}), [2, 10, 0, 3])
        self.assertEqual(GEN.catalog_rates({"input": 2, "output": 10}), [2, 10])
        self.assertEqual(GEN.router_rates({"prompt": "0", "completion": "0"}), [0, 0])
        self.assertIsNone(GEN.router_rates({"prompt": "0", "completion": "0", "request": "0.01"}))
        self.assertIsNone(GEN.router_rates({"prompt": "-1", "completion": "-1"}))
        self.assertIsNone(GEN.catalog_rates({"input": 2}))
        self.assertIsNone(GEN.catalog_rates({"input": float("inf"), "output": 4}))

    def test_provider_api_replaces_its_quote_only_and_no_whitelist_filters_routes(self):
        catalog = {
            "an-unlisted-provider": {"models": {"X": {"cost": {"input": 7, "output": 9}}}},
            "openrouter": {"models": {
                "vendor/x": {"cost": {"input": 1, "output": 2}},
                "vendor/call-only": {"cost": {"input": 0, "output": 0}},
            }},
        }
        router = [
            {"id": "vendor/x", "pricing": {"prompt": "0.000002", "completion": "0.000004"}},
            {"id": "vendor/call-only", "pricing": {"prompt": "0", "completion": "0", "request": "0.01"}},
        ]
        infra = [{"model_name": "vendor/x", "pricing": {
            "type": "tokens", "cents_per_input_token": 0.0003, "cents_per_output_token": 0.0005,
        }}]
        table, counts = GEN.build_table(catalog, router, infra)
        self.assertEqual(table, {
            "an-unlisted-provider": {"x": [7, 9]}, "openrouter": {"vendor/x": [2, 4]},
            "deepinfra": {"vendor/x": [3, 5]},
        })
        self.assertEqual(counts, {"openrouter": 1, "deepinfra": 1})
        with self.assertRaisesRegex(ValueError, "openrouter"):
            GEN.build_table(catalog, [], infra)

    def test_reference_requires_a_publisher_and_an_unambiguous_canonical_id(self):
        catalog = {"openai": {"models": {
            "model-1": {"canonical_model_id": "openai/model-1"},
            "resold-model": {"canonical_model_id": "another-lab/resold-model"},
            "another-model": {"canonical_model_id": "openai/model-2"},
            "different-price": {"canonical_model_id": "openai/model-2"},
        }}, "reseller": {"models": {"model-3": {"canonical_model_id": "openai/model-3"}}}}
        table = {"openai": {"model-1": [1, 2], "resold-model": [2, 3],
                            "another-model": [1, 2], "different-price": [2, 4]},
                 "reseller": {"model-3": [3, 4]}}
        self.assertEqual(GEN.publisher_references(catalog, table), {"openai/model-1": ["openai", "model-1"]})

    def test_documented_aliases_do_not_silently_follow_a_new_release_or_price(self):
        doc = json.loads(GEN.DEEPSEEK_DOC.read_text(encoding="utf-8"))
        catalog = {"deepseek": {"models": {m: {"canonical_model_id": info["canonical_id"]}
                                            for m, info in doc["models"].items()}}}
        table = {"deepseek": {m: info["off_peak"] for m, info in doc["models"].items()}}
        refs = {}
        GEN.apply_deepseek_references(catalog, table, refs, doc)
        self.assertEqual(refs["deepseek/deepseek-v4.1-flash"], ["deepseek", "deepseek-flash"])
        self.assertNotIn("deepseek/deepseek-v4-flash", refs)
        table["deepseek"]["deepseek-flash"] = [1, 2]
        with self.assertRaisesRegex(ValueError, "prices for deepseek-flash changed"):
            GEN.apply_deepseek_references(catalog, table, {}, doc)
        catalog["deepseek"]["models"]["deepseek-flash"]["canonical_model_id"] = "deepseek/another-model"
        with self.assertRaisesRegex(ValueError, "changed the version"):
            GEN.apply_deepseek_references(catalog, table, {}, doc)

    def test_platform_sync_tracks_modalities_and_plan_quotas_without_fake_token_rates(self):
        plans = {"plan": {"kind": "plan-only", "unit": "credits"}}
        catalog = {"plan": {"models": {"x": {"cost": {"input": 0, "output": 0}}}}}
        table = {"plan": {"x": [0, 0]}, "opencode-go": {"retired": [1, 1]}}
        text = {"input": {"price": 1, "cache": {"read": 0.1, "write": {"12h": 2}}}, "output": {"price": 3}}
        feeds = {"opencode-go": {"data": [
            {"id": "chat", "cost": {"text": text}, "go": {"monthly_usage": {"go": 15}}},
            {"id": "video", "cost": {"video": {"per_second": 0.1}}},
        ]}}
        manifest = {"plans": plans, "platforms": [{"name": "Provider", "routes": ["opencode-go", "plan"], "source": "https://example.com"}]}
        result = GEN.apply_priority_catalogs(catalog, table, feeds, [], [], manifest)
        self.assertEqual(table, {"opencode-go": {"chat": [1, 3, 0.1]}})
        self.assertEqual(result["opencode-go"]["listed"], 2)
        self.assertEqual(result["opencode-go"]["models"]["chat"]["monthlyUsageUsd"], {"go": 15})
        self.assertTrue(result["opencode-go"]["models"]["chat"]["needsCacheTtl"])
        self.assertEqual(result["opencode-go"]["models"]["video"]["kind"], "not-token")
        self.assertEqual(result["plan"]["models"]["x"]["kind"], "quota")
        with self.assertRaisesRegex(ValueError, "invalid opencode-go"):
            GEN.apply_priority_catalogs(catalog, table, {"opencode-go": {"data": []}}, [], [], manifest)

    def test_generated_block_is_deterministic_and_does_not_touch_other_code(self):
        src = f"prefix\n{GEN.BEGIN}\nold\n{GEN.END}\nsuffix\n"
        args = ({"x": {"m": [0, 1]}}, {"x/m": ["x", "m"]}, "2026-12-30")
        updated = GEN.replace_snapshot(src, *args)
        self.assertTrue(updated.startswith("prefix\n"))
        self.assertTrue(updated.endswith("\nsuffix\n"))
        self.assertEqual(GEN.replace_snapshot(updated, *args), updated)
        with self.assertRaises(ValueError):
            GEN.replace_snapshot("no markers", *args)


if __name__ == "__main__":
    unittest.main()
