"""arkAI v6.0.1 defect regressions (owner screenshot 2026-12-25 23:03 PKT).

1. Fresh prompt must never declare "all models busy" after ONE attempt
   while other configured routes exist (benched routes are half-open
   probes at the end of the cascade, never dropped).
2. Identity questions answered by patterns; system prompt presents arkAI.
3. Busy message tried-count is accurate.
"""
import asyncio
import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from api import adaptive, router as router_mod
from api.config import ranked_models_for_intent
from api.patterns import match_intent


def _bench(model_id):
    for _ in range(3):
        adaptive.record_failure(model_id)


class TestSingleAttemptBusy(unittest.TestCase):
    def setUp(self):
        for m in ranked_models_for_intent("general"):
            adaptive.record_success(m["id"])  # clear bench state

    def test_all_but_one_benched_still_attempts_every_route(self):
        ranked = ranked_models_for_intent("general")
        self.assertGreater(len(ranked), 1)
        for m in ranked[1:]:
            _bench(m["id"])
            self.assertTrue(adaptive.is_benched(m["id"]))

        attempts = []

        async def fake_call(logical, messages, temperature):
            attempts.append(logical["id"])
            return False, "", "HTTP 429 quota retry after 99999"

        with patch.object(router_mod, "_call_gateway_model", fake_call):
            result = asyncio.run(router_mod.execute_orchestrated_chat(
                messages=[{"role": "user", "content": "hello there friend"}],
                intent="general"))

        # Every configured route attempted (live first, benched half-open),
        # never a single-attempt busy.
        self.assertEqual(result["status"], "exhausted")
        self.assertEqual(sorted(attempts), sorted(m["id"] for m in ranked))
        self.assertGreater(len(attempts), 1)
        self.assertEqual(attempts[0], ranked[0]["id"])  # live route first
        # Busy message count is real and matches history/tried_models.
        self.assertIn(f"tried {len(attempts)} model route(s)", result["response"])
        self.assertEqual(result["failover_count"], len(attempts))
        self.assertEqual(sorted(result["tried_models"]), sorted(attempts))

    def test_benched_route_can_answer_as_half_open_probe(self):
        ranked = ranked_models_for_intent("general")
        for m in ranked[:-1]:
            _bench(m["id"])
        last = ranked[-1]

        async def fake_call(logical, messages, temperature):
            if logical["id"] == last["id"]:
                return True, "half-open answer", ""
            return False, "", "HTTP 503 busy"

        with patch.object(router_mod, "_call_gateway_model", fake_call):
            result = asyncio.run(router_mod._execute_orchestrated_chat_once(
                messages=[{"role": "user", "content": "a normal question"}],
                intent="general"))
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["model_used"], last["id"])
        self.assertEqual(result["response"], "half-open answer")


class TestIdentity(unittest.TestCase):
    def test_who_am_i_pattern_does_not_claim_user_identity(self):
        m = match_intent("who am I?")
        self.assertTrue(m["matched"], m)
        self.assertEqual(m["intent"], "user_identity")
        self.assertIn("don't know your name", m["response"])
        self.assertIn("arkAI", m["response"])

    def test_who_are_you_pattern_presents_arkai(self):
        for q in ["who are you?", "what is your name?", "are you Nemotron?",
                  "are you ChatGPT?", "which model are you?"]:
            m = match_intent(q)
            self.assertTrue(m["matched"], (q, m))
            self.assertEqual(m["intent"], "arkai_identity", q)
            self.assertIn("arkAI", m["response"])
            self.assertNotIn("My name is Nemotron", m["response"])

    def test_system_prompt_identity_always_first(self):
        eff = router_mod._with_identity(
            [{"role": "user", "content": "hi"}], "Be concise.")
        self.assertEqual(eff[0]["role"], "system")
        self.assertIn("You are arkAI", eff[0]["content"])
        self.assertIn("Never claim to be Nemotron", eff[0]["content"])
        self.assertIn("Be concise.", eff[0]["content"])
        # Existing system message is preserved after the identity block.
        eff2 = router_mod._with_identity(
            [{"role": "system", "content": "Custom."},
             {"role": "user", "content": "hi"}], None)
        self.assertIn("You are arkAI", eff2[0]["content"])
        self.assertIn("Custom.", eff2[0]["content"])


if __name__ == "__main__":
    unittest.main()


class TestLiveSnapshot2306(unittest.TestCase):
    """Exact prod snapshot 23:06 PKT: Pollinations live, 3 LLM7 benched,
    2 invalid-OpenRouter house routes, no other boosters."""

    def test_snapshot_attempts_all_free_routes_house_401_not_counted(self):
        free = ranked_models_for_intent("general")
        house = [
            {"id": "house/openrouter-free-router", "gateway": "house_openrouter",
             "upstream_model": "openrouter/free", "name": "OR Free", "badge": "x",
             "provider_family": "OpenRouter", "strengths": ["general"]},
            {"id": "house/openrouter-nemotron-super", "gateway": "house_openrouter",
             "upstream_model": "nvidia/nemotron:free", "name": "OR Nem", "badge": "x",
             "provider_family": "NVIDIA", "strengths": ["general"]},
        ]
        ranked = house + free
        for m in free:
            adaptive.record_success(m["id"])
        for m in free[1:]:  # all LLM7 benched, Pollinations live
            _bench(m["id"])
        attempts = []

        async def fake_call(logical, messages, temperature):
            attempts.append(logical["id"])
            if logical["gateway"] == "house_openrouter":
                return False, "", "HTTP 401 User not found"
            return False, "", "HTTP 429 quota retry after 99999"

        with patch.object(router_mod, "ranked_models_for_intent",
                          lambda *a, **k: list(ranked)), \
             patch.object(router_mod, "_call_gateway_model", fake_call):
            result = asyncio.run(router_mod.execute_orchestrated_chat(
                messages=[{"role": "user", "content": "about Youtube?"}],
                intent="general"))
            first_attempts = list(attempts)
            attempts.clear()
            result2 = asyncio.run(router_mod.execute_orchestrated_chat(
                messages=[{"role": "user", "content": "about me"}],
                intent="general"))

        # All 4 free routes attempted despite benching; house 401 once,
        # second house route skipped after permanent bench, and the busy
        # count counts only genuine (free) attempts.
        for m in free:
            self.assertIn(m["id"], first_attempts)
        self.assertIn(f"tried {len(free)} model route(s)", result["response"])
        # Second request: invalid house gateway consumes zero attempts,
        # free routes all half-open probed again.
        self.assertTrue(all(not a.startswith("house/") for a in attempts), attempts)
        for m in free:
            self.assertIn(m["id"], attempts)
        self.assertIn(f"tried {len(free)} model route(s)", result2["response"])


class TestQuotaConservingOrderAndCounters(unittest.TestCase):
    def test_free_routes_before_booster_rescue(self):
        from api import config as cfg
        old = cfg.HOUSE_KEYS.get("groq", "")
        cfg.HOUSE_KEYS["groq"] = "test-key-not-real"
        try:
            ranked = cfg.ranked_models_for_intent("general")
            gateways = [m["gateway"] for m in ranked]
            self.assertIn("house_groq", gateways)
            first_house = min(i for i, g in enumerate(gateways) if g.startswith("house_"))
            self.assertTrue(all(not g.startswith("house_") for g in gateways[:first_house]))
            self.assertEqual(gateways[0], "pollinations")
            # Preference cannot spend booster quota first either.
            fast = cfg.ranked_models_for_intent("general", preference="fast")
            self.assertFalse(fast[0]["gateway"].startswith("house_"))
        finally:
            cfg.HOUSE_KEYS["groq"] = old

    def test_reliability_counters_and_success_rate(self):
        before = adaptive.reliability_snapshot()
        adaptive.record_request_outcome(True, "pollinations")
        adaptive.record_request_outcome(False)
        adaptive.record_request_outcome(True, "local-pattern", pattern=True)
        after = adaptive.reliability_snapshot()
        self.assertEqual(after["requests"], before["requests"] + 3)
        self.assertEqual(after["successes"], before["successes"] + 2)
        self.assertEqual(after["busy"], before["busy"] + 1)
        self.assertEqual(after["pattern_successes"], before["pattern_successes"] + 1)
        self.assertEqual(after["target_success_rate"], 0.95)
        self.assertIsNotNone(after["success_rate"])
