"""
arkAI - Free Orchestration Configuration (NO API key required by default)

arkAI is an *orchestrated* chatbot: by default it does NOT depend on any
single vendor API (not Gemini, not OpenRouter, not anyone). Every query is
classified locally in <2ms and dispatched to the best-ranked model that is
reachable through FREE, anonymous AI gateways:

  1. Pollinations Classic  - https://text.pollinations.ai/openai
     Anonymous, no key. Verified live. Serves GPT-OSS 20B (reasoning).
  2. LLM7 Anonymous         - https://api.llm7.io/v1/chat/completions
     Anonymous free tier, no key. Serves DeepSeek Flash, GLM Flash,
     GPT-OSS and more (subject to the gateway's anonymous daily quota;
     failures simply cascade to the next model).

A "logical model" in the catalog below is one (gateway, upstream model)
pair. Regenerate excludes every logical model already tried for a prompt
and picks the next best-ranked one, so the user always gets a *different*
model's answer.

Optional "Own Key" mode: if (and only if) the user supplies their own API
key in Settings, arkAI uses ONLY that provider's models - see
OWN_KEY_PROVIDERS. There is no arkAI server key and no fallback into the
free pool in that mode.
"""

import os
from typing import Dict, Any, List

# ---------------------------------------------------------------- gateways
FREE_GATEWAYS: Dict[str, Dict[str, Any]] = {
    "pollinations": {
        "name": "Pollinations",
        "endpoint": "https://text.pollinations.ai/openai",
        "requires_key": False,
        "timeout_seconds": 45.0,
    },
    "llm7": {
        "name": "LLM7",
        "endpoint": "https://api.llm7.io/v1/chat/completions",
        "requires_key": False,
        "timeout_seconds": 30.0,
    },
}

# ------------------------------------------------------------- model catalog
# strengths: the intents this model is best at, in order of excellence.
MODEL_CATALOG: List[Dict[str, Any]] = [
    {
        "id": "pollinations/gpt-oss-20b",
        "gateway": "pollinations",
        "upstream_model": "openai-fast",
        "name": "GPT-OSS 20B",
        "provider_family": "OpenAI (open weights)",
        "badge": "Reasoning",
        "strengths": ["math_logic", "general", "code", "creative"],
        "speed_rank": 2,
        "description": "Open-weight reasoning model served anonymously by Pollinations. Fast, dependable all-rounder and arkAI's primary free model.",
    },
    {
        "id": "llm7/glm-5.3-flash",
        "gateway": "llm7",
        "upstream_model": "GLM-5.3-Flash",
        "name": "GLM 5.3 Flash",
        "provider_family": "Z.ai (GLM)",
        "badge": "Ultra-Fast",
        "strengths": ["general", "creative", "code"],
        "speed_rank": 1,
        "description": "Very fast GLM flash model via LLM7. Great for general chat and creative writing.",
    },
    {
        "id": "llm7/codestral",
        "gateway": "llm7",
        "upstream_model": "codestral-latest",
        "name": "Codestral",
        "provider_family": "Mistral AI",
        "badge": "Code Specialist",
        "strengths": ["code", "math_logic"],
        "speed_rank": 4,
        "description": "Mistral's code-specialised model via LLM7. Elite for programming, debugging and code review.",
    },
    {
        "id": "llm7/nemotron-3-nano",
        "gateway": "llm7",
        "upstream_model": "nemotron-3-nano:30b",
        "name": "Nemotron 3 Nano",
        "provider_family": "NVIDIA",
        "badge": "Fast Reasoning",
        "strengths": ["math_logic", "general", "code"],
        "speed_rank": 3,
        "description": "NVIDIA Nemotron 3 Nano 30B via LLM7. Efficient reasoning model, great for logic and analysis.",
    },
]

MODEL_REGISTRY: Dict[str, Dict[str, Any]] = {m["id"]: m for m in MODEL_CATALOG}

# Ranked logical-model ids per intent (best first). Regenerate walks this
# list, skipping everything already tried for the prompt.
INTENT_RANKINGS: Dict[str, List[str]] = {
    # v6 evidence (live probe 2026-12-25): Pollinations answered in 0.91s;
    # LLM7 anonymous quota was exhausted (429, retry ~9.2h) and its
    # DeepSeek route returned model_unavailable. Pollinations is therefore
    # the reliability anchor ranked first for every intent; LLM7 routes are
    # kept as cascade/Regenerate diversity, never as the first hope.
    "code": ["pollinations/gpt-oss-20b", "llm7/codestral", "llm7/nemotron-3-nano", "llm7/glm-5.3-flash"],
    "math_logic": ["pollinations/gpt-oss-20b", "llm7/nemotron-3-nano", "llm7/glm-5.3-flash", "llm7/codestral"],
    "creative": ["pollinations/gpt-oss-20b", "llm7/glm-5.3-flash", "llm7/nemotron-3-nano", "llm7/codestral"],
    "general": ["pollinations/gpt-oss-20b", "llm7/glm-5.3-flash", "llm7/nemotron-3-nano", "llm7/codestral"],
}

# User model preference (Settings > General). "auto" = intent ranking.
MODEL_PREFERENCES = ("auto", "fast", "reasoning", "coding", "creative")


def apply_model_preference(models: List[Dict[str, Any]], intent: str,
                           preference: str = "auto") -> List[Dict[str, Any]]:
    """Re-rank an already-ranked model list for the user's preference.
    Stable sort, so ties keep the reliability order. Booster (house)
    models stay ahead of free models within each preference tier only
    via their speed_rank / strengths, never by breaking the cascade."""
    pref = (preference or "auto").lower().strip()
    if pref not in MODEL_PREFERENCES or pref == "auto":
        return models
    # Preference re-ranks within free and booster tiers separately so it
    # can never spend dedicated booster quota before free routes.
    free = [m for m in models if not (str(m.get("gateway","")).startswith("house_") or m.get("gateway") == "llm7_key")]
    house = [m for m in models if m not in free]
    if free and house:
        return apply_model_preference(free, intent, pref) + apply_model_preference(house, intent, pref)
    if pref == "fast":
        return sorted(models, key=lambda m: m.get("speed_rank", 5))
    if pref == "reasoning":
        return sorted(models, key=lambda m: 0 if "math_logic" in (m.get("strengths") or [])[:1] else 1)
    if pref == "coding":
        return sorted(models, key=lambda m: 0 if "code" in (m.get("strengths") or [])[:1] else 1)
    if pref == "creative":
        return sorted(models, key=lambda m: 0 if "creative" in (m.get("strengths") or [])[:1] else 1)
    return models

# ------------------------------------------------------------ own-key mode
# Used ONLY when the user pastes their own key in Settings. arkAI then
# calls that provider alone, with that provider's own best models.
OWN_KEY_PROVIDERS: Dict[str, Dict[str, Any]] = {
    "openai": {
        "name": "OpenAI",
        "endpoint": "https://api.openai.com/v1/chat/completions",
        "models": ["gpt-6-luna", "gpt-6.2-sol"],
        "key_prefixes": ["sk-"],
    },
    "openrouter": {
        "name": "OpenRouter",
        "endpoint": "https://openrouter.ai/api/v1/chat/completions",
        "models": ["openrouter/free", "openrouter/auto"],
        "key_prefixes": ["sk-or-"],
    },
    "deepseek": {
        "name": "DeepSeek",
        "endpoint": "https://api.deepseek.com/chat/completions",
        "models": ["deepseek-flash", "deepseek-v4-pro"],
        "key_prefixes": [],
    },
    "grok": {
        "name": "xAI Grok",
        "endpoint": "https://api.x.ai/v1/chat/completions",
        "models": ["grok-4.3", "grok-4.7"],
        "key_prefixes": ["xai-"],
    },
    "meta": {
        "name": "Meta LLaMA (Groq)",
        "endpoint": "https://api.groq.com/openai/v1/chat/completions",
        "models": ["openai/gpt-oss-20b", "openai/gpt-oss-120b"],
        "key_prefixes": ["gsk_"],
    },
    "qwen": {
        "name": "Alibaba Qwen",
        "endpoint": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions",
        "models": ["qwen3.8-flash", "qwen3.8-max"],
        "key_prefixes": [],
    },
    "gemini": {
        "name": "Google Gemini",
        "endpoint": "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        "models": ["gemini-3.5-flash-lite", "gemini-3.8-flash"],
        "key_prefixes": ["AIza"],
    },
    "claude": {
        "name": "Anthropic Claude",
        "endpoint": "https://api.anthropic.com/v1/messages",
        "models": ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-sonnet-5-5"],
        "key_prefixes": ["sk-ant-"],
    },
    "huggingface": {
        "name": "Hugging Face",
        "endpoint": "https://router.huggingface.co/v1/chat/completions",
        # Verified present in the live HF router catalogue 2026-12-25.
        # Hosted HF inference needs token credits (not free); errors are
        # surfaced clearly and never fall back to the free pool in own-key mode.
        "models": ["openai/gpt-oss-20b", "openai/gpt-oss-120b",
                   "Qwen/Qwen3-Coder-30B-A3B-Instruct",
                   "deepseek-ai/DeepSeek-V4-Flash", "zai-org/GLM-5.3-Flash"],
        "key_prefixes": ["hf_"],
    },
}

# GET endpoints used to validate a user key + discover which preferred
# models their account can actually use (dynamic model fetching).
OWN_KEY_MODELS_URLS: Dict[str, str] = {
    "openai": "https://api.openai.com/v1/models",
    "openrouter": "https://openrouter.ai/api/v1/models",
    "deepseek": "https://api.deepseek.com/models",
    "grok": "https://api.x.ai/v1/models",
    "meta": "https://api.groq.com/openai/v1/models",
    "qwen": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai/models",
    "claude": "https://api.anthropic.com/v1/models",
    # HF router catalogue is public, so a models GET cannot validate a
    # token; test-connection uses a 1-token chat call for HF instead.
    "huggingface": "",
}


def detect_provider_from_key(key: str = "", explicit_provider: str = "") -> str:
    """Detect which provider an own-key belongs to (explicit wins)."""
    explicit = (explicit_provider or "").lower().strip()
    if explicit and explicit in OWN_KEY_PROVIDERS:
        return explicit
    trimmed = (key or "").strip()
    # order matters: sk-or- and sk-ant- also start with sk-
    for prefix, provider in (("sk-or-", "openrouter"), ("sk-ant-", "claude"),
                             ("xai-", "grok"), ("gsk_", "meta"), ("AIza", "gemini"),
                             ("hf_", "huggingface")):
        if trimmed.startswith(prefix):
            return provider
    if trimmed.startswith("sk-"):
        return "openai"
    return "openai"


# ------------------------------------------------------------ booster house keys (optional)
# If the OWNER sets a free-tier key as a server env var, arkAI gains extra
# gateways with their own dedicated quota - invisible to end users, who
# still need no key. Supported: ARKAI_GROQ_API_KEY / GROQ_API_KEY,
# ARKAI_LLM7_API_KEY / LLM7_API_KEY, ARKAI_OPENROUTER_API_KEY / OPENROUTER_API_KEY.
import os as _os

HOUSE_KEYS: Dict[str, str] = {
    "groq": _os.environ.get("ARKAI_GROQ_API_KEY") or _os.environ.get("GROQ_API_KEY") or "",
    "llm7": _os.environ.get("ARKAI_LLM7_API_KEY") or _os.environ.get("LLM7_API_KEY") or "",
    "openrouter": _os.environ.get("ARKAI_OPENROUTER_API_KEY") or _os.environ.get("OPENROUTER_API_KEY") or "",
    # Hugging Face booster (owner token with Inference Providers credits).
    # Optional: without it arkAI runs exactly as before on the free pool.
    "huggingface": _os.environ.get("ARKAI_HF_TOKEN") or _os.environ.get("HF_TOKEN") or "",
}

HOUSE_GATEWAYS: Dict[str, Dict[str, Any]] = {
    "house_groq": {"name": "Groq (house key)", "endpoint": "https://api.groq.com/openai/v1/chat/completions", "key_env": "groq", "timeout_seconds": 30.0},
    "llm7_key": {"name": "LLM7 (house key)", "endpoint": "https://api.llm7.io/v1/chat/completions", "key_env": "llm7", "timeout_seconds": 30.0},
    "house_openrouter": {"name": "OpenRouter (house key)", "endpoint": "https://openrouter.ai/api/v1/chat/completions", "key_env": "openrouter", "timeout_seconds": 45.0},
    "house_hf": {"name": "Hugging Face (house token)", "endpoint": "https://router.huggingface.co/v1/chat/completions", "key_env": "huggingface", "timeout_seconds": 45.0},
}

# Optional booster gateways and whether each is configured (names only,
# never values) - safe to expose in /api/status.
def booster_status() -> List[Dict[str, Any]]:
    return [
        {"gateway": "house_groq", "name": "Groq booster", "env_var": "ARKAI_GROQ_API_KEY", "configured": bool(HOUSE_KEYS.get("groq"))},
        {"gateway": "llm7_key", "name": "LLM7 booster", "env_var": "ARKAI_LLM7_API_KEY", "configured": bool(HOUSE_KEYS.get("llm7"))},
        {"gateway": "house_openrouter", "name": "OpenRouter booster", "env_var": "ARKAI_OPENROUTER_API_KEY", "configured": bool(HOUSE_KEYS.get("openrouter"))},
        {"gateway": "house_hf", "name": "Hugging Face booster", "env_var": "ARKAI_HF_TOKEN", "configured": bool(HOUSE_KEYS.get("huggingface"))},
    ]


def house_models() -> List[Dict[str, Any]]:
    """Logical models backed by owner-provided keys (only when configured)."""
    out: List[Dict[str, Any]] = []
    if HOUSE_KEYS["groq"]:
        out += [
            {"id": "house/groq-gpt-oss-120b", "gateway": "house_groq", "upstream_model": "openai/gpt-oss-120b",
             "name": "GPT-OSS 120B (Groq)", "provider_family": "OpenAI open weights (via Groq)", "badge": "House Key · Fast",
             "strengths": ["general", "creative", "code", "math_logic"], "speed_rank": 2,
             "description": "Meta Llama 3.3 70B on Groq's ultra-fast inference, via the owner's booster key."},
            {"id": "house/groq-gpt-oss-20b", "gateway": "house_groq", "upstream_model": "openai/gpt-oss-20b",
             "name": "GPT-OSS 20B (Groq)", "provider_family": "OpenAI open weights (via Groq)", "badge": "House Key · Instant",
             "strengths": ["general", "creative"], "speed_rank": 1,
             "description": "Near-instant Llama 3.1 8B on Groq, via the owner's booster key."},
        ]
    if HOUSE_KEYS["llm7"]:
        for src in MODEL_CATALOG:
            if src["gateway"] == "llm7":
                out.append({**src, "id": "llm7key/" + src["id"].split("/", 1)[1],
                            "gateway": "llm7_key",
                            "name": src["name"] + " · Key",
                            "description": src["description"] + " (Dedicated-quota route via owner's LLM7 key.)"})
    if HOUSE_KEYS["openrouter"]:
        out += [
            {"id": "house/openrouter-free-router", "gateway": "house_openrouter", "upstream_model": "openrouter/free",
             "name": "OpenRouter Free Router", "provider_family": "OpenRouter (auto free pool)", "badge": "House Key · Free",
             "strengths": ["general", "creative", "code", "math_logic"],
             "description": "OpenRouter's own free-model router via the owner's key - it picks a live free model per request."},
            {"id": "house/openrouter-nemotron-super", "gateway": "house_openrouter", "upstream_model": "nvidia/nemotron-3-super-120b-a12b:free",
             "name": "Nemotron 3 Super 120B (OpenRouter Free)", "provider_family": "NVIDIA (via OpenRouter)", "badge": "House Key · Reasoning",
             "strengths": ["math_logic", "code", "general"],
             "description": "Free NVIDIA Nemotron 3 Super 120B route on OpenRouter via the owner's key."},
        ]
    if HOUSE_KEYS["huggingface"]:
        # IDs verified in the live HF router catalogue (109 models,
        # 2026-12-25). Hosted HF inference is credit-based, not free:
        # on 401/402 the orchestrator benches all HF routes at once and
        # cascades to the free pool, so a missing/empty credit balance
        # can never break arkAI.
        out += [
            {"id": "house/hf-gpt-oss-20b", "gateway": "house_hf", "upstream_model": "openai/gpt-oss-20b",
             "name": "GPT-OSS 20B (Hugging Face)", "provider_family": "OpenAI (open weights, via HF)", "badge": "HF Booster · Reasoning",
             "strengths": ["general", "math_logic", "code", "creative"], "speed_rank": 2,
             "description": "GPT-OSS 20B via the Hugging Face router, using the owner's booster token."},
            {"id": "house/hf-gpt-oss-120b", "gateway": "house_hf", "upstream_model": "openai/gpt-oss-120b",
             "name": "GPT-OSS 120B (Hugging Face)", "provider_family": "OpenAI (open weights, via HF)", "badge": "HF Booster · Deep Reasoning",
             "strengths": ["math_logic", "code", "general"], "speed_rank": 4,
             "description": "Larger GPT-OSS 120B via the Hugging Face router, using the owner's booster token."},
            {"id": "house/hf-qwen3-coder", "gateway": "house_hf", "upstream_model": "Qwen/Qwen3-Coder-30B-A3B-Instruct",
             "name": "Qwen3 Coder 30B (Hugging Face)", "provider_family": "Alibaba Qwen (via HF)", "badge": "HF Booster · Code",
             "strengths": ["code", "math_logic", "general"], "speed_rank": 3,
             "description": "Qwen3 Coder instruct model via the Hugging Face router."},
            {"id": "house/hf-deepseek-v4-flash", "gateway": "house_hf", "upstream_model": "deepseek-ai/DeepSeek-V4-Flash",
             "name": "DeepSeek V4 Flash (Hugging Face)", "provider_family": "DeepSeek (via HF)", "badge": "HF Booster · Fast Reasoning",
             "strengths": ["code", "math_logic", "general"], "speed_rank": 2,
             "description": "DeepSeek V4 Flash via the Hugging Face router."},
            {"id": "house/hf-glm-5.3-flash", "gateway": "house_hf", "upstream_model": "zai-org/GLM-5.3-Flash",
             "name": "GLM 5.3 Flash (Hugging Face)", "provider_family": "Z.ai GLM (via HF)", "badge": "HF Booster · Ultra-Fast",
             "strengths": ["general", "creative", "code"], "speed_rank": 1,
             "description": "GLM 5.3 Flash via the Hugging Face router."},
        ]
    return out


def gateway_spec(gateway_id: str) -> Dict[str, Any]:
    """Endpoint + auth for any gateway id (free or house)."""
    if gateway_id in FREE_GATEWAYS:
        return {**FREE_GATEWAYS[gateway_id], "auth_header": None}
    spec = HOUSE_GATEWAYS[gateway_id]
    key = HOUSE_KEYS[spec["key_env"]]
    return {**spec, "auth_header": {"Authorization": f"Bearer {key}"} if key else None}


def all_models() -> List[Dict[str, Any]]:
    return MODEL_CATALOG + house_models()


def ranked_models_for_intent(intent: str, exclude: List[str] = None, preference: str = "auto") -> List[Dict[str, Any]]:
    """Best-first logical models for an intent, skipping excluded ids."""
    exclude_set = set(exclude or [])
    ranking = INTENT_RANKINGS.get(intent) or INTENT_RANKINGS["general"]
    ordered = [MODEL_REGISTRY[mid] for mid in ranking if mid in MODEL_REGISTRY]
    # append any catalog model not in the ranking, as a last resort
    for m in MODEL_CATALOG:
        if m["id"] not in ranking:
            ordered.append(m)
    # Quota-conserving order (v6.0.1, 95/100 target): anonymous free
    # routes first (fast first-token deadline abandons stalls), dedicated
    # booster quota is the guaranteed rescue before any busy message.
    # Booster daily caps are small, so spending them first would exhaust
    # the rescue exactly when it is needed.
    houses = house_models()
    if houses:
        strong = [m for m in houses if intent in (m.get("strengths") or [])]
        rest = [m for m in houses if m not in strong]
        ordered = ordered + strong + rest
    ordered = [m for m in ordered if m["id"] not in exclude_set]
    return apply_model_preference(ordered, intent, preference)


def next_model_for_regenerate(intent: str, tried: List[str]) -> Dict[str, Any] | None:
    """Next best model that has NOT already answered this prompt."""
    remaining = ranked_models_for_intent(intent, exclude=tried)
    return remaining[0] if remaining else None


# ------------------------------------------------- legacy compat (old tests)
# The old OpenRouter-only pool is gone. These names are kept as thin aliases
# so nothing external breaks, but arkAI no longer depends on them.
FREE_MODEL_POOL: List[str] = [m["id"] for m in MODEL_CATALOG]


def get_next_fallback_model(current_model: str) -> str:
    ids = [m["id"] for m in MODEL_CATALOG]
    if current_model in ids:
        return ids[(ids.index(current_model) + 1) % len(ids)]
    return ids[0]


def get_server_openrouter_key() -> str:
    """Legacy helper: arkAI needs NO server key anymore. Always ''."""
    return ""


def resolve_effective_key(client_override_key: str = "") -> str:
    return (client_override_key or "").strip()


def is_demo_mode(api_key: str = "") -> bool:
    """There is no demo mode anymore - free orchestration always works."""
    return False
