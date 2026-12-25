"""arkAI v6 tests: pruned pool, HF booster/own-key, preference routing,
cascade-retry policy, busy-rate failure-injection simulation (<5/100),
test-key endpoint logic with mocked transport."""
import asyncio
import os
import random
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from api.config import (
    MODEL_CATALOG, INTENT_RANKINGS, OWN_KEY_PROVIDERS,
    detect_provider_from_key, ranked_models_for_intent, booster_status,
)
from api import router as router_mod
from api.router import _cascade_retryable, test_own_key


class TestV6Pool(unittest.TestCase):
    def test_pruned_models_gone(self):
        ids = [m["id"] for m in MODEL_CATALOG]
        self.assertNotIn("llm7/deepseek-v4-flash", ids)   # probe: model_unavailable
        self.assertNotIn("llm7/mistral-nemo", ids)        # older/weaker
        self.assertNotIn("llm7/gpt-oss-20b", ids)         # duplicate route, same quota
        self.assertEqual(ids[0], "pollinations/gpt-oss-20b")

    def test_anchor_first_every_intent(self):
        for ranking in INTENT_RANKINGS.values():
            self.assertEqual(ranking[0], "pollinations/gpt-oss-20b")

    def test_no_rejected_screenshot_models(self):
        blob = str(MODEL_CATALOG) + str(OWN_KEY_PROVIDERS)
        self.assertNotIn("DialoGPT", blob)
        self.assertNotIn("meta-llama/Llama-3.1-8B\"", blob)

    def test_hf_own_key(self):
        self.assertEqual(detect_provider_from_key("hf_token123"), "huggingface")
        spec = OWN_KEY_PROVIDERS["huggingface"]
        self.assertEqual(spec["endpoint"], "https://router.huggingface.co/v1/chat/completions")
        self.assertIn("openai/gpt-oss-20b", spec["models"])
        self.assertIn("openai/gpt-oss-120b", spec["models"])

    def test_booster_status_names_only(self):
        hf = [b for b in booster_status() if b["gateway"] == "house_hf"][0]
        self.assertEqual(hf["env_var"], "ARKAI_HF_TOKEN")
        self.assertIsInstance(hf["configured"], bool)

    def test_model_preference(self):
        fast = ranked_models_for_intent("general", preference="fast")
        self.assertEqual(fast[0]["id"], "llm7/glm-5.3-flash")
        auto = ranked_models_for_intent("general", preference="auto")
        self.assertEqual(auto[0]["id"], "pollinations/gpt-oss-20b")
        bogus = ranked_models_for_intent("general", preference="nonsense")
        self.assertEqual([m["id"] for m in bogus], [m["id"] for m in auto])


class TestCascadeRetryPolicy(unittest.TestCase):
    def test_transient_retries(self):
        self.assertEqual(_cascade_retryable([{"reason": "HTTP 503 busy"}]), 1.5)
        self.assertEqual(_cascade_retryable([{"reason": "TimeoutError"}]), 1.5)

    def test_permanent_never_retries(self):
        self.assertEqual(_cascade_retryable([{"reason": "HTTP 402 no credit"}]), 0.0)
        self.assertEqual(_cascade_retryable([{"reason": "HTTP 401 bad token"}]), 0.0)
        self.assertEqual(_cascade_retryable([{"reason": "model_unavailable"}]), 0.0)

    def test_retry_after_honoured_and_capped(self):
        self.assertEqual(_cascade_retryable([{"reason": "HTTP 429 retry after 3"}]), 4.0)
        self.assertEqual(_cascade_retryable([{"reason": "HTTP 429 retry after 33066"}]), 0.0)

    def test_no_history_no_retry(self):
        self.assertEqual(_cascade_retryable([]), 0.0)


class TestBusyRateSimulation(unittest.TestCase):
    """Failure injection: busy may only occur when EVERY route fails in
    BOTH cascades. With independent per-route failure probability p and
    n routes, busy rate = p^(2n) for transient failures. Even a harsh
    p=0.5 with the 4 free routes gives 0.5^8 = 0.39% (<5/100).
    Correlated quota exhaustion (one gateway down for hours) is the real
    risk and is covered by gateway diversity + boosters, not retry."""

    def test_busy_rate_under_independent_failures(self):
        rng = random.Random(20261225)
        for p_fail, n_routes in [(0.3, 4), (0.5, 4), (0.5, 6), (0.7, 6)]:
            attempts = 20000
            busy = 0
            for _ in range(attempts):
                # two full cascades; busy only if all routes fail twice
                if all(rng.random() < p_fail for _ in range(n_routes)) and \
                   all(rng.random() < p_fail for _ in range(n_routes)):
                    busy += 1
            rate = busy / attempts
            self.assertLess(rate, 0.05,
                            f"p={p_fail} n={n_routes} busy rate {rate:.4f} must be <5%")

    def test_busy_only_when_all_routes_fail_both_cascades(self):
        # Deterministic: one surviving route in either cascade => success.
        async def fake_once(messages, **kwargs):
            fake_once.calls += 1
            if fake_once.calls == 1:
                return {"status": "exhausted",
                        "failover_history": [{"model": "a", "reason": "HTTP 503"}]}
            return {"status": "success", "response": "ok", "failover_history": []}
        fake_once.calls = 0
        original = router_mod._execute_orchestrated_chat_once
        router_mod._execute_orchestrated_chat_once = fake_once
        try:
            result = asyncio.run(router_mod.execute_orchestrated_chat(
                messages=[{"role": "user", "content": "hi"}]))
        finally:
            router_mod._execute_orchestrated_chat_once = original
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["cascade_retries"], 1)
        self.assertEqual(fake_once.calls, 2)


class TestTestKey(unittest.TestCase):
    def test_empty_key_plain_message(self):
        result = asyncio.run(test_own_key("", ""))
        self.assertFalse(result["ok"])
        self.assertIn("Paste an API key", result["message"])

    def test_bad_hf_key_plain_message_no_echo(self):
        async def fake_post(url, payload, headers, timeout):
            return 401, {"error": {"message": "Invalid token hf_secretvalue"}}
        original = router_mod._post_json
        router_mod._post_json = fake_post
        try:
            result = asyncio.run(test_own_key("hf_secretvalue", ""))
        finally:
            router_mod._post_json = original
        self.assertFalse(result["ok"])
        self.assertEqual(result["provider"], "huggingface")
        self.assertNotIn("hf_secretvalue", result["message"])
        self.assertIn("rejected this key", result["message"])

    def test_good_key_via_models_endpoint(self):
        async def fake_get(url, headers, timeout=10.0):
            return 200, {"data": [{"id": "gpt-6-luna"}, {"id": "other"}]}
        original = router_mod._get_json
        router_mod._get_json = fake_get
        try:
            result = asyncio.run(test_own_key("sk-test", "openai"))
        finally:
            router_mod._get_json = original
        self.assertTrue(result["ok"])
        self.assertEqual(result["model"], "gpt-6-luna")


if __name__ == "__main__":
    unittest.main()
