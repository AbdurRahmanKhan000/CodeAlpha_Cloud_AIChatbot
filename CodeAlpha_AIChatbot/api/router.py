"""
arkAI - Sub-2ms Heuristic Router + Free Multi-Model Orchestrator

1. classify_prompt_intent(): pre-compiled regex classifier (<2ms) that
   labels a prompt code / math_logic / creative / general.
2. execute_orchestrated_chat(): walks the intent's ranked logical models
   (see config.INTENT_RANKINGS), calling free anonymous gateways in order
   until one answers. Every failure (429/503/timeout/quota) cascades to
   the next model. `exclude_models` powers Regenerate: models already
   tried for the prompt are never repeated.
3. Own-Key mode: when the caller supplies their own API key, ONLY that
   provider is called (its own ranked models) - never the free pool.
"""

import re
import time
import json
import asyncio
from typing import Dict, Any, List, Optional, Tuple

try:
    import httpx
except ImportError:
    httpx = None

import urllib.request
import urllib.error

try:
    from api.config import (
        FREE_GATEWAYS, MODEL_CATALOG, MODEL_REGISTRY, INTENT_RANKINGS,
        OWN_KEY_PROVIDERS, OWN_KEY_MODELS_URLS, ranked_models_for_intent,
        detect_provider_from_key, gateway_spec, all_models,
    )
    from api import adaptive
except ImportError:
    from config import (
        FREE_GATEWAYS, MODEL_CATALOG, MODEL_REGISTRY, INTENT_RANKINGS,
        OWN_KEY_PROVIDERS, OWN_KEY_MODELS_URLS, ranked_models_for_intent,
        detect_provider_from_key, gateway_spec, all_models,
    )
    import adaptive

# ---------------------------------------------------------------- classifier
CODE_PATTERNS = [
    r"\b(def\s+\w+|function\s*\(|function\s+\w+|class\s+\w+|async\s+def|return\s+\S+)\b",
    r"\b(const\s+\w+|let\s+\w+|var\s+\w+|import\s+\w+|from\s+[\w\.]+\s+import|export\s+(default|const|let|var|function|class))\b",
    r"\b(python|javascript|typescript|react|vue|angular|node|express|fastapi|django|flask)\b",
    r"\b(c\+\+|c#|golang|rust|java|kotlin|swift|php|ruby|scala|sql|nosql|postgres|mysql|sqlite)\b",
    r"\b(html|css|tailwind|scss|json|yaml|xml|bash|shell|zsh|docker|kubernetes|git|github)\b",
    r"\b(code|coding|script|algorithm|refactor|debug|compile|syntax|regex|syntax error)\b",
    r"\b(bug|error|exception|traceback|stacktrace|segfault|undefined|nullpointer|fix this code)\b",
    r"\b(api|rest|graphql|sdk|endpoint|crud|webhook|npm|pip|cargo|composer)\b",
    r"```[\s\S]*?```",
    r"=>|===|!==|!=|==|\+=|-=|\*=|/=|::",
]
MATH_LOGIC_PATTERNS = [
    r"\b(math|mathematics|algebra|calculus|geometry|trigonometry|arithmetic|derivative|integral)\b",
    r"\b(calculate|computation|solve|equation|formula|matrix|vector|probability|statistics|theorem)\b",
    r"\b(logic|deduction|premise|syllogism|riddle|puzzle|proof|prove that|counterexample)\b",
    r"\b(step[- ]by[- ]step|think step by step|chain of thought|reasoning|deep reasoning)\b",
    r"\b(why is|how does it work logically|scientific method|hypothesis|analyze the paradox)\b",
    r"[0-9]+\s*[\+\-\*\/\^%]\s*[0-9]+",
    r"\b(log_2|sqrt|pi|summation|infinity|factorial)\b",
]
CREATIVE_PATTERNS = [
    r"\b(essay|story|poem|poetry|novel|narrative|dialogue|scriptwriting|screenplay)\b",
    r"\b(email|letter|proposal|pitch|press release|memo|newsletter|cover letter|resume)\b",
    r"\b(blog|article|content|copywriting|headline|slogan|marketing|social media post)\b",
    r"\b(write a|compose|draft|brainstorm|rewrite|paraphrase|summarize|critique|rephrase)\b",
    r"\b(creative|metaphor|analogy|tone of voice|persuasive|formal tone|informal tone)\b",
]
COMPILED_CODE_REGEX = [re.compile(p, re.IGNORECASE) for p in CODE_PATTERNS]
COMPILED_MATH_REGEX = [re.compile(p, re.IGNORECASE) for p in MATH_LOGIC_PATTERNS]
COMPILED_CREATIVE_REGEX = [re.compile(p, re.IGNORECASE) for p in CREATIVE_PATTERNS]


def classify_prompt_intent(prompt: str) -> Tuple[str, str, float]:
    """Returns (category, best_logical_model_id, routing_time_ms)."""
    start_ns = time.perf_counter_ns()
    text = (prompt or "").strip()

    def done(category: str):
        elapsed = (time.perf_counter_ns() - start_ns) / 1_000_000.0
        best = ranked_models_for_intent(category)
        return category, (best[0]["id"] if best else MODEL_CATALOG[0]["id"]), round(elapsed, 3)

    if not text:
        return done("general")
    for pattern in COMPILED_CODE_REGEX:
        if pattern.search(text):
            return done("code")
    for pattern in COMPILED_MATH_REGEX:
        if pattern.search(text):
            return done("math_logic")
    for pattern in COMPILED_CREATIVE_REGEX:
        if pattern.search(text):
            return done("creative")
    return done("general")


# ---------------------------------------------------------------- transport
async def _post_json(url: str, payload: Dict[str, Any], headers: Dict[str, str],
                     timeout_seconds: float) -> Tuple[int, Any]:
    """POST JSON, via httpx when present, else urllib in a thread."""
    if httpx is not None:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_seconds), trust_env=False) as client:
            resp = await client.post(url, json=payload, headers=headers)
            try:
                return resp.status_code, resp.json()
            except Exception:
                return resp.status_code, {"raw": resp.text[:300]}

    def _sync() -> Tuple[int, Any]:
        req = urllib.request.Request(
            url, data=json.dumps(payload).encode("utf-8"),
            headers={**headers, "Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=timeout_seconds) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as he:
            body = he.read().decode("utf-8", errors="replace") if he.fp else ""
            try:
                return he.code, json.loads(body)
            except Exception:
                return he.code, {"raw": body[:300]}
        except Exception as e:
            return 0, {"error": str(e)}

    return await asyncio.to_thread(_sync)


def _extract_openai_content(data: Any) -> str:
    if isinstance(data, dict):
        choices = data.get("choices") or []
        if choices:
            msg = choices[0].get("message") or {}
            return (msg.get("content") or "").strip()
    return ""


async def _call_gateway_model(logical: Dict[str, Any], messages: List[Dict[str, str]],
                              temperature: float) -> Tuple[bool, str, str]:
    """One free-gateway attempt. Returns (ok, content, error_reason)."""
    gateway = gateway_spec(logical["gateway"])
    headers = {"Content-Type": "application/json", **(gateway.get("auth_header") or {})}
    payload = {"model": logical["upstream_model"], "messages": messages,
               "temperature": temperature, "max_tokens": 2048}
    try:
        status, data = await _post_json(gateway["endpoint"], payload, headers,
                                        gateway["timeout_seconds"])
    except Exception as e:
        return False, "", f"{e.__class__.__name__}: {e}"
    if status != 200:
        err = ""
        if isinstance(data, dict):
            e = data.get("error")
            err = str(e.get("message") if isinstance(e, dict) else (e or data.get("raw") or ""))[:160]
        return False, "", f"HTTP {status} {err}".strip()
    content = _extract_openai_content(data)
    if not content:
        return False, "", "Empty response from model"
    return True, content, ""


# ------------------------------------------------- own-key validation
import hashlib as _hashlib
_models_cache: Dict[str, Any] = {}


def _sanitize(text: str, key: str = "") -> str:
    out = str(text or "")
    if key:
        out = out.replace(key, "[key hidden]")
    return out[:220]


async def _get_json(url: str, headers: Dict[str, str], timeout_seconds: float = 10.0):
    if httpx is not None:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_seconds), trust_env=False) as client:
            resp = await client.get(url, headers=headers)
            try:
                return resp.status_code, resp.json()
            except Exception:
                return resp.status_code, {"raw": resp.text[:300]}

    def _sync():
        req = urllib.request.Request(url, headers=headers, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=timeout_seconds) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as he:
            body = he.read().decode("utf-8", errors="replace") if he.fp else ""
            try:
                return he.code, json.loads(body)
            except Exception:
                return he.code, {"raw": body[:300]}
        except Exception as e:
            return 0, {"error": str(e)}

    return await asyncio.to_thread(_sync)


def _provider_auth_headers(provider: str, api_key: str) -> Dict[str, str]:
    if provider == "claude":
        return {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
    return {"Authorization": f"Bearer {api_key}"}


async def resolve_own_key_models(provider: str, api_key: str) -> List[str]:
    """Preferred models for this provider, filtered to what the user's
    account actually lists via its /models endpoint (cached 10 min per
    key fingerprint; the key itself is never stored or logged).
    Falls back to the built-in preferred list on any error."""
    spec = OWN_KEY_PROVIDERS[provider]
    preferred = list(spec["models"])
    url = OWN_KEY_MODELS_URLS.get(provider) or ""
    if not url or not api_key:
        return preferred
    cache_key = provider + ":" + _hashlib.sha256(api_key.encode()).hexdigest()[:12]
    hit = _models_cache.get(cache_key)
    if hit and time.time() - hit[0] < 600:
        return list(hit[1])
    try:
        status, data = await _get_json(url, _provider_auth_headers(provider, api_key), 8.0)
    except Exception:
        return preferred
    if status != 200 or not isinstance(data, dict):
        return preferred
    available = [str(m.get("id")) for m in (data.get("data") or []) if isinstance(m, dict) and m.get("id")]
    if not available:
        return preferred
    usable = [m for m in preferred if m in available]
    result = usable if usable else preferred
    _models_cache[cache_key] = (time.time(), result)
    return list(result)


def _plain_key_error(provider_name: str, status: int, detail: str = "") -> str:
    if status in (401, 403):
        return f"{provider_name} rejected this key (HTTP {status}). Check that the key is correct, active, and for {provider_name}."
    if status == 402:
        return f"{provider_name} says this account has no credit left (HTTP 402). Add credit or use arkAI Models (free) in Settings."
    if status == 429:
        return f"{provider_name} rate-limited this key (HTTP 429). Wait a little, then test again."
    if status == 0:
        return f"Could not reach {provider_name} to test the key. Check your connection and try again."
    return f"{provider_name} returned HTTP {status} while testing the key." + (f" {detail}" if detail else "")


async def test_own_key(api_key: str, provider: str = "") -> Dict[str, Any]:
    """Validate a user's own key with the smallest possible call.
    Returns plain-words result; never echoes or logs the key."""
    key = (api_key or "").strip()
    detected = detect_provider_from_key(key, provider)
    spec = OWN_KEY_PROVIDERS[detected]
    if not key:
        return {"ok": False, "provider": detected, "provider_name": spec["name"],
                "model": None, "message": "Paste an API key first, then test the connection."}
    try:
        if detected == "huggingface":
            # HF catalogue is public, so validate with a tiny chat call;
            # this also proves the account has Inference Providers credit.
            status, data = await _post_json(
                spec["endpoint"],
                {"model": spec["models"][0],
                 "messages": [{"role": "user", "content": "Reply with exactly: OK"}],
                 "max_tokens": 8, "temperature": 0},
                {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}, 30.0)
            if status == 200 and _extract_openai_content(data):
                return {"ok": True, "provider": detected, "provider_name": spec["name"],
                        "model": spec["models"][0],
                        "message": f"Connected to {spec['name']}. arkAI will use {spec['models'][0]} first."}
            detail = ""
            if isinstance(data, dict):
                e = data.get("error")
                detail = _sanitize(str(e.get("message") if isinstance(e, dict) else (e or "")), key)
            return {"ok": False, "provider": detected, "provider_name": spec["name"],
                    "model": None, "message": _plain_key_error(spec["name"], status, detail)}
        url = OWN_KEY_MODELS_URLS.get(detected) or ""
        status, data = await _get_json(url, _provider_auth_headers(detected, key), 12.0)
        if status == 200 and isinstance(data, dict):
            available = [str(m.get("id")) for m in (data.get("data") or []) if isinstance(m, dict) and m.get("id")]
            usable = [m for m in spec["models"] if m in available]
            model = usable[0] if usable else (spec["models"][0] if spec["models"] else None)
            note = "" if usable else " Your account did not list arkAI's preferred models, so arkAI will try them in order and report clearly if one is unavailable."
            return {"ok": True, "provider": detected, "provider_name": spec["name"],
                    "model": model,
                    "message": f"Connected to {spec['name']}. arkAI will use {model} first.{note}"}
        detail = ""
        if isinstance(data, dict):
            e = data.get("error")
            detail = _sanitize(str(e.get("message") if isinstance(e, dict) else (e or "")), key)
        return {"ok": False, "provider": detected, "provider_name": spec["name"],
                "model": None, "message": _plain_key_error(spec["name"], status, detail)}
    except Exception as e:
        return {"ok": False, "provider": detected, "provider_name": spec["name"],
                "model": None,
                "message": f"Could not reach {spec['name']} to test the key ({_sanitize(str(e), key)}). Try again in a moment."}


def _bench_gateway(gateway_id: str) -> None:
    """Bench every model on a gateway at once (e.g. HF token has no
    credit: 401/402 will fail identically for all HF routes, so do not
    waste the user's time cascading through each one)."""
    adaptive.bench_gateway_permanent(gateway_id)
    for m in all_models():
        if m.get("gateway") == gateway_id:
            for _ in range(3):
                adaptive.record_failure(m["id"])


async def _call_own_key(provider: str, api_key: str, messages: List[Dict[str, str]],
                        temperature: float, exclude_models: List[str] = None
                        ) -> Dict[str, Any]:
    """Own-Key mode: call ONLY the user's provider, its models in order."""
    spec = OWN_KEY_PROVIDERS[provider]
    exclude = set(exclude_models or [])
    history: List[Dict[str, Any]] = []
    models = await resolve_own_key_models(provider, api_key)
    for model in models:
        logical_id = f"ownkey/{provider}/{model}"
        if logical_id in exclude or model in exclude:
            continue
        start_ns = time.perf_counter_ns()
        if provider == "claude":
            headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01",
                       "Content-Type": "application/json"}
            sys_msgs = [m["content"] for m in messages if m["role"] == "system"]
            chat = [{"role": ("assistant" if m["role"] == "assistant" else "user"),
                     "content": m["content"]} for m in messages if m["role"] != "system"]
            payload = {"model": model, "max_tokens": 4096, "temperature": temperature,
                       "messages": chat}
            if sys_msgs:
                payload["system"] = "\n".join(sys_msgs)
        else:
            headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
            payload = {"model": model, "messages": messages, "temperature": temperature}
        try:
            status, data = await _post_json(spec["endpoint"], payload, headers, 45.0)
        except Exception as e:
            history.append({"model": logical_id, "reason": str(e)})
            continue
        latency = round((time.perf_counter_ns() - start_ns) / 1_000_000.0, 2)
        content = ""
        if provider == "claude" and isinstance(data, dict):
            blocks = data.get("content") or []
            if blocks:
                content = (blocks[0].get("text") or "").strip()
        else:
            content = _extract_openai_content(data)
        if status == 200 and content:
            return {"response": content, "model_used": logical_id, "model_name": model,
                    "model_badge": spec["name"], "gateway": provider,
                    "gateway_name": spec["name"], "provider_status": "success",
                    "status": "success", "failover_count": len(history),
                    "failover_history": history, "mode": "own_key",
                    "total_latency_ms": latency}
        err = ""
        if isinstance(data, dict):
            e = data.get("error")
            err = str(e.get("message") if isinstance(e, dict) else (e or ""))[:160]
        history.append({"model": logical_id, "status_code": status,
                        "latency_ms": latency, "reason": err or f"HTTP {status}"})
    last = history[-1] if history else {}
    reason = _sanitize(str(last.get("reason") or ""), api_key)
    status_code = int(last.get("status_code") or 0)
    message = (_plain_key_error(spec["name"], status_code, reason) if status_code
               else f"{spec['name']} did not return an answer. {reason} Check the key and provider in Settings, then try again.").strip()
    return {"response": message,
            "model_used": f"ownkey/{provider}", "model_name": spec["name"],
            "model_badge": spec["name"], "gateway": provider, "gateway_name": spec["name"],
            "provider_status": "exhausted", "status": "exhausted",
            "failover_count": len(history), "failover_history": history, "mode": "own_key"}


# ---------------------------------------------------------------- helpers: patience + breaker
# Latency discipline (v5.1): a model that cannot produce its FIRST token in
# 7s is abandoned and the cascade moves on - serial full-timeout waits were
# the main cause of 30-60s answers. Once tokens flow, a generous 30s idle
# gap is allowed between chunks. The retry-after "patience" wait is spent
# ONLY when the failing model is the last one left (cap 12s).
FIRST_TOKEN_SECONDS = 7.0
IDLE_SECONDS = 30.0
PATIENCE_MAX_SECONDS = 12.0


def _parse_retry_after(reason: str) -> float:
    if not reason:
        return 0.0
    m = re.search(r"[Rr]etry after (\d+(?:\.\d+)?)", reason)
    if m:
        return float(m.group(1))
    m = re.search(r'"retry_after":\s*(\d+(?:\.\d+)?)', reason)
    if m:
        return float(m.group(1))
    return 0.0


def _cascade_order(ranked):
    """Live routes first, then benched routes as half-open probes (earliest
    cooling first). Benched routes are NEVER dropped from the cascade:
    dropping them once reduced a fresh prompt to a single attempt before
    "all models busy" (owner screenshot 2026-12-25). Busy may only be
    declared after every configured route was attempted in this request."""
    ranked = [m for m in ranked
              if not adaptive.is_gateway_permanently_benched(m["gateway"])]
    live = [m for m in ranked if not adaptive.is_benched(m["id"])]
    benched = sorted((m for m in ranked if adaptive.is_benched(m["id"])),
                     key=lambda m: adaptive.benched_remaining_s(m["id"]))
    return live + benched


ARKAI_IDENTITY = (
    "You are arkAI, an orchestrated AI assistant. Always present yourself "
    "as arkAI. Never claim to be Nemotron, ChatGPT, Gemini, Claude, Llama, "
    "or any other model or company, even if asked what model you are; if "
    "asked, say you are arkAI and that arkAI routes each question to the "
    "best available model. You do not know the user's identity unless "
    "they tell you in this conversation."
)


def _with_identity(messages, system_prompt):
    """Effective messages with the arkAI identity instruction first."""
    # Quota protection: keep system + last 12 turns, cap each message.
    trimmed = [dict(m) for m in messages[-12:]]
    for m in trimmed:
        if isinstance(m.get("content"), str) and len(m["content"]) > 8000:
            m["content"] = m["content"][:8000]
    effective = trimmed
    parts = [ARKAI_IDENTITY]
    if system_prompt and system_prompt.strip() and ARKAI_IDENTITY not in system_prompt:
        parts.append(system_prompt.strip())
    if effective and effective[0].get("role") == "system":
        existing = (effective[0].get("content") or "").strip()
        if existing and ARKAI_IDENTITY not in existing:
            parts.append(existing)
        effective[0] = {"role": "system", "content": "\n\n".join(parts)}
    else:
        effective.insert(0, {"role": "system", "content": "\n\n".join(parts)})
    return effective


def _genuine_attempts(failover_history):
    """Attempts that could actually have answered. A house gateway
    rejecting its key (401/402) is not a genuine model attempt and must
    not inflate the tried count."""
    return [h for h in failover_history
            if not (str(h.get("gateway", "")).startswith("house_")
                    and re.match(r"HTTP (401|402)\b", str(h.get("reason") or "")))]


def _busy_response(failover_history):
    genuine = _genuine_attempts(failover_history)
    gateways = len({h.get("gateway") for h in genuine if h.get("gateway")})
    return ("All available AI models are busy right now. arkAI tried "
            f"{len(genuine)} model route(s) across {gateways} gateway(s) "
            "with automatic failover and an automatic retry. Please wait a "
            "moment and press Regenerate, or add your own API key in Settings.")


# ---------------------------------------------------------------- orchestrator
async def _execute_orchestrated_chat_once(
    messages: List[Dict[str, str]],
    intent: str = "general",
    exclude_models: List[str] = None,
    api_key_override: str = "",
    provider: str = "",
    system_prompt: Optional[str] = None,
    temperature: float = 0.7,
    model_preference: str = "auto",
) -> Dict[str, Any]:
    """
    The arkAI orchestrator.
    - Own-Key mode (api_key_override set): only that provider is used.
    - Free mode (default): ranked free logical models for the intent,
      skipping exclude_models (Regenerate), first success wins.
    """
    overall_start_ns = time.perf_counter_ns()
    effective = _with_identity(messages, system_prompt)

    if (api_key_override or "").strip():
        detected = detect_provider_from_key(api_key_override, provider)
        result = await _call_own_key(detected, api_key_override.strip(), effective,
                                     temperature, exclude_models)
        result["total_latency_ms"] = round(
            (time.perf_counter_ns() - overall_start_ns) / 1_000_000.0, 2)
        ranked = [f"ownkey/{detected}/{m}" for m in OWN_KEY_PROVIDERS[detected]["models"]]
        tried = list(exclude_models or []) + [result["model_used"]]
        remaining = [m for m in ranked if m not in tried]
        result["next_model"] = remaining[0] if remaining else None
        result["tried_models"] = tried
        return result

    ranked = _cascade_order(adaptive.apply_learning(
        intent, ranked_models_for_intent(intent, exclude=exclude_models,
                                         preference=model_preference)))
    failover_history: List[Dict[str, Any]] = []
    patience_used = False
    for idx, logical in enumerate(ranked):
        start_ns = time.perf_counter_ns()
        ok, content, reason = False, "", ""
        for attempt in range(2):
            ok, content, reason = await _call_gateway_model(logical, effective, temperature)
            if ok:
                adaptive.record_success(logical["id"])
                break
            adaptive.record_failure(logical["id"], reason)
            if logical["gateway"].startswith("house_") and re.match(r"HTTP (401|402)\b", reason or ""):
                _bench_gateway(logical["gateway"])
                break
            ra = _parse_retry_after(reason)
            if not patience_used and 0 < ra <= PATIENCE_MAX_SECONDS and attempt == 0 and idx == len(ranked) - 1:
                patience_used = True
                await asyncio.sleep(min(ra + 1, PATIENCE_MAX_SECONDS))
                continue
            break
        latency = round((time.perf_counter_ns() - start_ns) / 1_000_000.0, 2)
        adaptive.record_gateway_attempt(logical["gateway"], ok)
        if ok:
            tried = list(exclude_models or []) + [logical["id"]]
            remaining = ranked_models_for_intent(intent, exclude=tried)
            return {
                "response": content,
                "model_used": logical["id"],
                "model_name": logical["name"],
                "model_badge": logical["badge"],
                "gateway": logical["gateway"],
                "gateway_name": gateway_spec(logical["gateway"])["name"],
                "provider_family": logical["provider_family"],
                "provider_status": "success",
                "status": "success",
                "mode": "arkai_free",
                "failover_count": len(failover_history),
                "failover_history": failover_history,
                "next_model": remaining[0]["id"] if remaining else None,
                "next_model_name": remaining[0]["name"] if remaining else None,
                "tried_models": tried,
                "total_latency_ms": round(
                    (time.perf_counter_ns() - overall_start_ns) / 1_000_000.0, 2),
                "model_latency_ms": latency,
            }
        failover_history.append({"model": logical["id"], "gateway": logical["gateway"],
                                 "latency_ms": latency, "reason": reason})

    total = round((time.perf_counter_ns() - overall_start_ns) / 1_000_000.0, 2)
    return {
        "response": _busy_response(failover_history),
        "model_used": "none", "model_name": "All free models busy",
        "model_badge": "Failover Exhausted", "gateway": "none", "gateway_name": "-",
        "provider_status": "exhausted", "status": "exhausted", "mode": "arkai_free",
        "failover_count": len(failover_history), "failover_history": failover_history,
        "next_model": None, "tried_models": list(exclude_models or []) + [h["model"] for h in failover_history],
        "total_latency_ms": total,
    }


# ---------------------------------------------------------------- streaming
class _StreamOpenError(Exception):
    def __init__(self, status: int, message: str = ""):
        super().__init__(message or f"HTTP {status}")
        self.status = status


def _parse_sse_delta(line: str) -> str:
    """Extract delta text from one OpenAI-style SSE line."""
    if not line.startswith("data:"):
        return ""
    data = line[5:].strip()
    if not data or data == "[DONE]":
        return ""
    try:
        obj = json.loads(data)
        choices = obj.get("choices") or []
        if choices:
            delta = choices[0].get("delta") or choices[0].get("message") or {}
            return delta.get("content") or ""
    except Exception:
        return ""
    return ""


async def _stream_post_lines(url: str, payload: Dict[str, Any],
                             headers: Dict[str, str], timeout_seconds: float):
    """Async generator of raw response lines from a streaming POST.
    Raises _StreamOpenError on HTTP error status (before any content)."""
    if httpx is not None:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_seconds), trust_env=False) as client:
            async with client.stream("POST", url, json=payload, headers=headers) as resp:
                if resp.status_code >= 400:
                    body = (await resp.aread()).decode("utf-8", errors="replace")[:200]
                    raise _StreamOpenError(resp.status_code, body)
                async for line in resp.aiter_lines():
                    yield line
        return

    queue: "asyncio.Queue" = asyncio.Queue()
    loop = asyncio.get_running_loop()

    def _sync_worker():
        try:
            req = urllib.request.Request(
                url, data=json.dumps(payload).encode("utf-8"),
                headers={**headers, "Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(req, timeout=timeout_seconds) as r:
                for raw in r:
                    loop.call_soon_threadsafe(queue.put_nowait, raw.decode("utf-8", errors="replace"))
        except urllib.error.HTTPError as he:
            body = he.read().decode("utf-8", errors="replace") if he.fp else ""
            loop.call_soon_threadsafe(queue.put_nowait, _StreamOpenError(he.code, body[:200]))
        except Exception as e:  # noqa: BLE001
            loop.call_soon_threadsafe(queue.put_nowait, e)
        finally:
            loop.call_soon_threadsafe(queue.put_nowait, None)

    asyncio.get_running_loop().run_in_executor(None, _sync_worker)
    while True:
        item = await queue.get()
        if item is None:
            return
        if isinstance(item, Exception):
            raise item
        yield item


async def _stream_gateway_model(logical, messages, temperature):
    """Yield deltas from one free gateway model; raises before first delta on failure."""
    gateway = gateway_spec(logical["gateway"])
    headers = {"Content-Type": "application/json", **(gateway.get("auth_header") or {})}
    payload = {"model": logical["upstream_model"], "messages": messages,
               "temperature": temperature, "stream": True, "max_tokens": 2048}
    got_any = False
    async for line in _stream_post_lines(gateway["endpoint"], payload,
                                         headers,
                                         gateway["timeout_seconds"] + 60):
        delta = _parse_sse_delta(line)
        if delta:
            got_any = True
            yield delta
    if not got_any:
        raise _StreamOpenError(502, "Empty stream from model")


async def _execute_orchestrated_chat_stream_once(
    messages, intent="general", exclude_models=None, api_key_override="",
    provider="", system_prompt=None, temperature=0.7, model_preference="auto",
):
    """Streaming twin of execute_orchestrated_chat. Yields event dicts:
    {type:'meta', ...} once a model starts answering, {type:'delta', content}
    per token chunk, and a final {type:'done', ...result}."""
    overall_start_ns = time.perf_counter_ns()
    effective = _with_identity(messages, system_prompt)

    def _done(result):
        result["type"] = "done"
        result["total_latency_ms"] = round(
            (time.perf_counter_ns() - overall_start_ns) / 1_000_000.0, 2)
        return result

    # Own-Key mode: OpenAI-compatible providers stream; Claude falls back to
    # one-shot delivery emitted as a single delta.
    if (api_key_override or "").strip():
        detected = detect_provider_from_key(api_key_override, provider)
        spec = OWN_KEY_PROVIDERS[detected]
        if detected == "claude":
            result = await _call_own_key(detected, api_key_override.strip(), effective,
                                         temperature, exclude_models)
            ranked = [f"ownkey/{detected}/{m}" for m in spec["models"]]
            tried = list(exclude_models or []) + [result["model_used"]]
            remaining = [m for m in ranked if m not in tried]
            result["next_model"] = remaining[0] if remaining else None
            result["tried_models"] = tried
            yield {"type": "meta", "model_used": result["model_used"],
                   "model_name": result["model_name"], "model_badge": result["model_badge"],
                   "gateway": detected, "gateway_name": spec["name"], "mode": "own_key"}
            if result["response"]:
                yield {"type": "delta", "content": result["response"]}
            yield _done(result)
            return
        headers = {"Authorization": f"Bearer {api_key_override.strip()}",
                   "Content-Type": "application/json"}
        history = []
        for model in spec["models"]:
            logical_id = f"ownkey/{detected}/{model}"
            if logical_id in (exclude_models or []) or model in (exclude_models or []):
                continue
            payload = {"model": model, "messages": effective,
                       "temperature": temperature, "stream": True}
            collected = ""
            try:
                yield {"type": "meta", "model_used": logical_id, "model_name": model,
                       "model_badge": spec["name"], "gateway": detected,
                       "gateway_name": spec["name"], "mode": "own_key"}
                async for line in _stream_post_lines(spec["endpoint"], payload, headers, 120):
                    delta = _parse_sse_delta(line)
                    if delta:
                        collected += delta
                        yield {"type": "delta", "content": delta}
                if not collected:
                    raise _StreamOpenError(502, "Empty stream")
            except Exception as e:  # noqa: BLE001
                if collected:
                    pass  # mid-stream failure: keep what arrived
                else:
                    history.append({"model": logical_id, "reason": str(e)})
                    continue
            ranked = [f"ownkey/{detected}/{m}" for m in spec["models"]]
            tried = list(exclude_models or []) + [logical_id]
            remaining = [m for m in ranked if m not in tried]
            yield _done({
                "response": collected, "model_used": logical_id, "model_name": model,
                "model_badge": spec["name"], "gateway": detected,
                "gateway_name": spec["name"], "provider_status": "success",
                "status": "success", "mode": "own_key",
                "failover_count": len(history), "failover_history": history,
                "next_model": remaining[0] if remaining else None,
                "tried_models": tried})
            return
        yield _done({
            "response": "Your API key's provider did not return an answer. "
                        "Check the key and provider in Settings, then try again.",
            "model_used": f"ownkey/{detected}", "model_name": spec["name"],
            "model_badge": spec["name"], "gateway": detected,
            "gateway_name": spec["name"], "provider_status": "exhausted",
            "status": "exhausted", "mode": "own_key",
            "failover_count": len(history), "failover_history": history,
            "next_model": None, "tried_models": list(exclude_models or [])})
        return

    ranked = _cascade_order(adaptive.apply_learning(
        intent, ranked_models_for_intent(intent, exclude=exclude_models,
                                         preference=model_preference)))
    failover_history = []
    patience_used = False

    async def _attempt(logical, state):
        """One streaming attempt with a first-token deadline (7s) and a
        per-chunk idle deadline (30s). Yields meta/delta events; progress is
        tracked in state['collected']. Raises on failure before/at any point;
        partial content stays in state and counts as success upstream."""
        agen = _stream_gateway_model(logical, effective, temperature)
        try:
            try:
                delta = await asyncio.wait_for(agen.__anext__(), FIRST_TOKEN_SECONDS)
            except StopAsyncIteration:
                raise _StreamOpenError(502, "Empty stream from model")
            except (asyncio.TimeoutError, TimeoutError):
                raise _StreamOpenError(504, f"No first token within {FIRST_TOKEN_SECONDS}s")
            yield {"type": "meta", "model_used": logical["id"],
                   "model_name": logical["name"], "model_badge": logical["badge"],
                   "gateway": logical["gateway"],
                   "gateway_name": gateway_spec(logical["gateway"])["name"],
                   "provider_family": logical["provider_family"],
                   "mode": "arkai_free"}
            state["collected"] += delta
            yield {"type": "delta", "content": delta}
            while True:
                try:
                    delta = await asyncio.wait_for(agen.__anext__(), IDLE_SECONDS)
                except StopAsyncIteration:
                    break
                except (asyncio.TimeoutError, TimeoutError):
                    break  # stalled mid-answer: keep what we have
                state["collected"] += delta
                yield {"type": "delta", "content": delta}
        finally:
            try:
                await agen.aclose()
            except Exception:
                pass

    for idx, logical in enumerate(ranked):
        state = {"collected": ""}
        error = None
        try:
            async for event in _attempt(logical, state):
                yield event
        except Exception as e:  # noqa: BLE001
            error = e
        if state["collected"]:
            adaptive.record_success(logical["id"])
        else:
            adaptive.record_failure(logical["id"], str(error) if error else "")
            if logical["gateway"].startswith("house_") and error and re.search(r"HTTP (401|402)\b", str(error)):
                _bench_gateway(logical["gateway"])
            ra = _parse_retry_after(str(error)) if error else 0.0
            is_last = idx == len(ranked) - 1
            if not patience_used and 0 < ra <= PATIENCE_MAX_SECONDS and is_last:
                # Patience is a LAST resort only: waiting is expensive, so we
                # spend it solely when no other model is left to try.
                patience_used = True
                wait_s = min(ra + 1, PATIENCE_MAX_SECONDS)
                yield {"type": "status",
                       "message": f"Free models are busy - retrying in {int(wait_s)}s..."}
                await asyncio.sleep(wait_s)
                try:
                    async for event in _attempt(logical, state):
                        yield event
                except Exception:
                    pass
                if state["collected"]:
                    adaptive.record_success(logical["id"])
            if not state["collected"]:
                failover_history.append({"model": logical["id"],
                                         "gateway": logical["gateway"],
                                         "reason": str(error) if error else "no response"})
                continue
        tried = list(exclude_models or []) + [logical["id"]]
        remaining = ranked_models_for_intent(intent, exclude=tried)
        yield _done({
            "response": state["collected"], "model_used": logical["id"],
            "model_name": logical["name"], "model_badge": logical["badge"],
            "gateway": logical["gateway"],
            "gateway_name": gateway_spec(logical["gateway"])["name"],
            "provider_family": logical["provider_family"],
            "provider_status": "success", "status": "success", "mode": "arkai_free",
            "failover_count": len(failover_history),
            "failover_history": failover_history,
            "next_model": remaining[0]["id"] if remaining else None,
            "next_model_name": remaining[0]["name"] if remaining else None,
            "tried_models": tried})
        return

    yield _done({
        "response": _busy_response(failover_history),
        "model_used": "none", "model_name": "All free models busy",
        "model_badge": "Failover Exhausted", "gateway": "none", "gateway_name": "-",
        "provider_status": "exhausted", "status": "exhausted", "mode": "arkai_free",
        "failover_count": len(failover_history), "failover_history": failover_history,
        "next_model": None, "tried_models": list(exclude_models or [])})


# ------------------------------------------------- cascade retry (<5/100 busy)
# Owner acceptance target: "all models busy" < 5 in 100 attempts.
# A busy message is only allowed after the FULL cascade fails AND one
# bounded second cascade (after a short backoff honouring retry_after,
# capped 12s) also fails. Permanent failures (401/402/model unavailable)
# are not retried - retrying them only burns quota and user time.
_PERMANENT_RE = re.compile(r"HTTP (401|402|404)\b|model_unavailable|currently unavailable", re.I)


def _cascade_retryable(failover_history) -> float:
    """Seconds to wait before a second cascade, or 0 for no retry."""
    if not failover_history:
        return 0.0
    reasons = [str(h.get("reason") or "") for h in failover_history]
    if all(_PERMANENT_RE.search(r) for r in reasons):
        return 0.0
    waits = [w for w in (_parse_retry_after(r) for r in reasons) if 0 < w <= PATIENCE_MAX_SECONDS]
    if waits:
        return min(min(waits) + 1, PATIENCE_MAX_SECONDS)
    if all(re.search(r"HTTP 429\b", r) or _PERMANENT_RE.search(r) for r in reasons):
        return 0.0  # quota exhausted for hours: a quick retry cannot help
    # Transient failures (5xx/timeout/connection) get one short backoff.
    return 1.5


async def execute_orchestrated_chat(messages, intent="general", exclude_models=None,
                                    api_key_override="", provider="",
                                    system_prompt=None, temperature=0.7,
                                    model_preference="auto"):
    result = await _execute_orchestrated_chat_once(
        messages=messages, intent=intent, exclude_models=exclude_models,
        api_key_override=api_key_override, provider=provider,
        system_prompt=system_prompt, temperature=temperature,
        model_preference=model_preference)
    if result.get("status") == "exhausted" and not (api_key_override or "").strip():
        wait_s = _cascade_retryable(result.get("failover_history") or [])
        if wait_s > 0:
            await asyncio.sleep(wait_s)
            retry = await _execute_orchestrated_chat_once(
                messages=messages, intent=intent, exclude_models=exclude_models,
                api_key_override="", provider="", system_prompt=system_prompt,
                temperature=temperature, model_preference=model_preference)
            retry["cascade_retries"] = 1
            adaptive.record_request_outcome(
                retry.get("status") == "success",
                retry.get("gateway") if retry.get("status") == "success" else "")
            retry["failover_history"] = (result.get("failover_history") or []) + (retry.get("failover_history") or [])
            retry["failover_count"] = len(retry["failover_history"])
            if retry.get("status") == "exhausted":
                retry["response"] = _busy_response(retry["failover_history"])
                retry["tried_models"] = list(exclude_models or []) + [h["model"] for h in retry["failover_history"]]
            return retry
    result["cascade_retries"] = 0
    if not (api_key_override or "").strip():
        adaptive.record_request_outcome(
            result.get("status") == "success",
            result.get("gateway") if result.get("status") == "success" else "")
    return result


async def execute_orchestrated_chat_stream(messages, intent="general", exclude_models=None,
                                           api_key_override="", provider="",
                                           system_prompt=None, temperature=0.7,
                                           model_preference="auto"):
    async for event in _execute_orchestrated_chat_stream_once(
            messages, intent=intent, exclude_models=exclude_models,
            api_key_override=api_key_override, provider=provider,
            system_prompt=system_prompt, temperature=temperature,
            model_preference=model_preference):
        if event.get("type") == "done" and event.get("status") == "success" and not (api_key_override or "").strip():
            adaptive.record_request_outcome(True, event.get("gateway") or "")
            yield event
            return
        if (event.get("type") == "done" and event.get("status") == "exhausted"
                and not (api_key_override or "").strip()):
            wait_s = _cascade_retryable(event.get("failover_history") or [])
            if wait_s > 0:
                yield {"type": "status",
                       "message": "Models are busy - retrying automatically..."}
                await asyncio.sleep(wait_s)
                async for retry_event in _execute_orchestrated_chat_stream_once(
                        messages, intent=intent, exclude_models=exclude_models,
                        api_key_override="", provider="",
                        system_prompt=system_prompt, temperature=temperature,
                        model_preference=model_preference):
                    if retry_event.get("type") == "done":
                        merged = first_history + (retry_event.get("failover_history") or [])
                        retry_event = {**retry_event, "cascade_retries": 1,
                                       "failover_history": merged,
                                       "failover_count": len(merged)}
                        if retry_event.get("status") == "exhausted":
                            retry_event["response"] = _busy_response(merged)
                            retry_event["tried_models"] = list(exclude_models or []) + [h["model"] for h in merged]
                    if retry_event.get("type") == "done":
                        adaptive.record_request_outcome(
                            retry_event.get("status") == "success",
                            retry_event.get("gateway") if retry_event.get("status") == "success" else "")
                    yield retry_event
                return
            adaptive.record_request_outcome(False)
        yield event


# ------------------------------------------------------- legacy compat alias
async def execute_openrouter_cascade(messages, primary_model, api_key="",
                                     system_prompt=None, temperature=0.7,
                                     max_retries=4, timeout_seconds=25.0):
    """Backwards-compatible alias: now runs the free orchestrator, or the
    caller's OpenRouter key in Own-Key mode when a key is supplied."""
    intent = "general"
    if messages:
        intent, _, _ = classify_prompt_intent(messages[-1].get("content", ""))
    return await execute_orchestrated_chat(
        messages=messages, intent=intent,
        api_key_override=api_key or "", provider="openrouter" if api_key else "",
        system_prompt=system_prompt, temperature=temperature)
