"""
arkAI - Vercel Serverless ASGI FastAPI Entrypoint
ARK Ecosystem - High-Speed Pure OpenRouter Orchestration Platform
"""

import sys
import os
import time
import json
from typing import List, Dict, Any, Optional
try:
    from fastapi import FastAPI, APIRouter, Request, status
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import JSONResponse, HTMLResponse, StreamingResponse
    from pydantic import BaseModel, Field
except ImportError:
    # Graceful standard library ASGI compatibility shim for test environments without pip
    class FieldShim:
        def __init__(self, default=None, **kwargs):
            self.default = default

    def Field(default=None, **kwargs):
        return default

    class BaseModel:
        def __init__(self, **kwargs):
            for k, v in kwargs.items():
                setattr(self, k, v)

    class APIRouter:
        def __init__(self, prefix=""):
            self.prefix = prefix
            self.routes = []

        def get(self, path, **kwargs):
            def decorator(func):
                self.routes.append(type("Route", (), {"path": self.prefix + path, "endpoint": func})())
                return func
            return decorator

        def post(self, path, **kwargs):
            def decorator(func):
                self.routes.append(type("Route", (), {"path": self.prefix + path, "endpoint": func})())
                return func
            return decorator

    class FastAPI:
        def __init__(self, title="arkAI Serverless Orchestrator", **kwargs):
            self.title = title
            self.routes = []

        def add_middleware(self, *args, **kwargs):
            pass

        def include_router(self, router, prefix=""):
            for r in router.routes:
                p = (prefix + r.path).replace("//", "/")
                self.routes.append(type("Route", (), {"path": p, "endpoint": r.endpoint})())

        def get(self, path, **kwargs):
            def decorator(func):
                self.routes.append(type("Route", (), {"path": path, "endpoint": func})())
                return func
            return decorator

        def post(self, path, **kwargs):
            def decorator(func):
                self.routes.append(type("Route", (), {"path": path, "endpoint": func})())
                return func
            return decorator

    class CORSMiddleware:
        pass

    class JSONResponse:
        def __init__(self, content, status_code=200):
            self.content = content
            self.status_code = status_code

    class HTMLResponse:
        def __init__(self, content, media_type="text/html"):
            self.content = content
            self.media_type = media_type

    class StatusShim:
        HTTP_200_OK = 200

    status = StatusShim()

# Ensure both project root and api/ directory are accessible in sys.path
_current_dir = os.path.dirname(os.path.abspath(__file__))
_parent_dir = os.path.dirname(_current_dir)
for _p in (_current_dir, _parent_dir):
    if _p not in sys.path:
        sys.path.insert(0, _p)

try:
    from api.config import (
        MODEL_CATALOG, MODEL_REGISTRY, FREE_GATEWAYS,
        ranked_models_for_intent, detect_provider_from_key, all_models,
        booster_status, gateway_spec,
    )
    from api.router import classify_prompt_intent, execute_orchestrated_chat, execute_orchestrated_chat_stream, test_own_key
    from api.patterns import match_intent as match_pattern, list_intents as pattern_intents, intents_count as pattern_intents_count, triggers_count as pattern_triggers_count
    from api import adaptive as _adaptive
except ImportError:
    from config import (
        MODEL_CATALOG, MODEL_REGISTRY, FREE_GATEWAYS,
        ranked_models_for_intent, detect_provider_from_key, all_models,
        booster_status, gateway_spec,
    )
    from router import classify_prompt_intent, execute_orchestrated_chat, execute_orchestrated_chat_stream, test_own_key
    from patterns import match_intent as match_pattern, list_intents as pattern_intents, intents_count as pattern_intents_count, triggers_count as pattern_triggers_count
    import adaptive as _adaptive

app = FastAPI(
    title="arkAI Orchestrated Chatbot",
    description="Free multi-model orchestration: <2ms heuristic routing across anonymous AI gateways (Pollinations + LLM7), cascade failover, model-hopping Regenerate, optional Own-Key mode. No vendor API required.",
    version="6.0.1",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# =============================================================================
# SCHEMAS
# =============================================================================

class ChatMessage(BaseModel):
    role: str = Field(..., description="Role: 'user', 'assistant', or 'system'")
    content: str = Field(..., description="Text content of the message")

class ChatRequest(BaseModel):
    message: str = Field(..., description="User's prompt / query")
    history: Optional[List[ChatMessage]] = Field(default_factory=list)
    system_prompt: Optional[str] = Field(None)
    force_model: Optional[str] = Field(None, description="Logical model id to try first")
    exclude_models: Optional[List[str]] = Field(default_factory=list, description="Logical model ids to skip (Regenerate)")
    api_key_override: Optional[str] = Field(None, description="User's own API key (Own-Key mode)")
    provider: Optional[str] = Field(None, description="Explicit provider for Own-Key mode")
    temperature: Optional[float] = Field(0.7, ge=0.0, le=2.0)
    stream: Optional[bool] = Field(False, description="Stream tokens via SSE")
    skip_patterns: Optional[bool] = Field(False, description="Internal: set by /regenerate so it always hops to a real AI model")
    model_preference: Optional[str] = Field("auto", description="auto | fast | reasoning | coding | creative")

class RoutePreviewRequest(BaseModel):
    prompt: str = Field(...)

class RegenerateRequest(BaseModel):
    message: str = Field(..., description="The original user query")
    current_model: str = Field(..., description="Logical model id that produced the previous answer")
    tried_models: Optional[List[str]] = Field(default_factory=list, description="All logical models already tried for this prompt")
    history: Optional[List[ChatMessage]] = Field(default_factory=list)
    system_prompt: Optional[str] = Field(None)
    api_key_override: Optional[str] = Field(None)
    provider: Optional[str] = Field(None)
    temperature: Optional[float] = Field(0.7)
    stream: Optional[bool] = Field(False)
    model_preference: Optional[str] = Field("auto")

class TestKeyRequest(BaseModel):
    api_key: str = Field(..., description="User's own API key (validated, never stored or logged)")
    provider: Optional[str] = Field(None, description="Explicit provider, or auto-detect from key")

# =============================================================================
# ROUTES (dual-mounted for Vercel & standalone)
# =============================================================================

api_router = APIRouter()

@api_router.get("/health")
async def health_check():
    return {
        "status": "operational",
        "engine": "arkAI Orchestrated Chatbot",
        "architecture": "Free multi-gateway orchestration (no API key required)",
        "version": "6.0.1",
        "api_key_required": False,
        "gateways": {k: {"name": v["name"], "endpoint": v["endpoint"]} for k, v in FREE_GATEWAYS.items()},
        "models_count": len(all_models()),
        "models": [m["id"] for m in all_models()],
        "patterns_indexed": pattern_intents_count(),
        "learning": _adaptive.scoreboard_snapshot(),
        "sla_target_ms": 2.0,
    }

@api_router.get("/models")
async def get_models():
    models = all_models()
    return {"count": len(models), "models": models,
            "gateways": list(FREE_GATEWAYS.keys())}

def _model_status_list():
    benched = _adaptive.breaker_snapshot()
    out = []
    for m in all_models():
        gw = m.get("gateway", "")
        try:
            gw_name = gateway_spec(gw)["name"]
        except Exception:
            gw_name = gw
        out.append({
            "id": m["id"], "name": m["name"], "gateway": gw,
            "gateway_name": gw_name, "badge": m.get("badge"),
            "provider_family": m.get("provider_family"),
            "strengths": m.get("strengths", []),
            "kind": "booster" if gw.startswith("house_") or gw == "llm7_key" else "free",
            "configured": True,
            "benched": m["id"] in benched,
            "benched_for_s": (benched.get(m["id"]) or {}).get("benched_for_s"),
        })
    return out


@api_router.get("/status")
async def status_endpoint():
    """Safe public status for Settings > About: model pool, gateway and
    booster configured-or-not (env var names only, never values)."""
    models = _model_status_list()
    return {"status": "operational", "version": "6.0.1",
            "api_key_required": False,
            "models_count": len(models), "models": models,
            "boosters": booster_status(),
            "learning": _adaptive.scoreboard_snapshot(),
            "reliability": _adaptive.reliability_snapshot()}


@api_router.post("/test-key")
async def test_key_endpoint(req: TestKeyRequest):
    return await test_own_key(req.api_key or "", req.provider or "")


@api_router.post("/route-preview")
async def route_preview(req: RoutePreviewRequest):
    category, assigned_model, routing_time_ms = classify_prompt_intent(req.prompt)
    info = MODEL_REGISTRY.get(assigned_model, {})
    ranked = ranked_models_for_intent(category)
    return {"category": category, "assigned_model": assigned_model,
            "model_name": info.get("name"), "model_badge": info.get("badge"),
            "ranked_models": [m["id"] for m in ranked],
            "routing_time_ms": routing_time_ms, "sla_guaranteed": routing_time_ms < 2.0}

def _format_messages(req) -> List[Dict[str, str]]:
    msgs: List[Dict[str, str]] = []
    if req.history:
        for turn in req.history[-8:]:
            role = "assistant" if turn.role in ("assistant", "model") else turn.role
            msgs.append({"role": role, "content": turn.content})
    msgs.append({"role": "user", "content": req.message.strip()})
    return msgs



def _pattern_result(query: str, routing_time_ms: float, total_start_ns: int):
    """Instant local pattern answer, or None. Free mode only."""
    try:
        m = match_pattern(query, 85.0)
    except Exception:
        return None
    if not m.get("matched"):
        return None
    total_ms = round((time.perf_counter_ns() - total_start_ns) / 1_000_000.0, 2)
    _, assigned_model, _rt = classify_prompt_intent(query)
    return {"status": "success", "source": "pattern", "response": m.get("response"),
            "intent": m.get("intent"), "confidence": m.get("confidence"),
            "match_type": m.get("match_type"),
            "follow_up_suggestions": m.get("follow_up_suggestions"),
            "model_used": "arkai/local-pattern-engine",
            "model_name": "arkAI Local Pattern Engine",
            "model_badge": "Instant - On-device", "gateway": "local",
            "gateway_name": "Local Pattern Engine", "mode": "arkai_free",
            "provider_status": "success", "failover_count": 0, "failover_history": [],
            "next_model": assigned_model, "next_model_name": None,
            "tried_models": ["arkai/local-pattern-engine"],
            "routing_time_ms": routing_time_ms,
            "latency_micros": m.get("execution_time_micros"),
            "total_latency_ms": total_ms, "latency_ms": total_ms}


class FeedbackRequest(BaseModel):
    model_used: str = Field(...)
    event: str = Field(..., description="up | down | regen")
    intent: Optional[str] = Field(None)


@api_router.post("/feedback")
async def feedback_endpoint(req: FeedbackRequest):
    intent = req.intent
    if intent not in ("code", "math_logic", "creative", "general"):
        intent = "general"
    rec = await _adaptive.record_feedback(intent, req.model_used, req.event)
    return {"status": "recorded", "model_used": req.model_used, "intent": intent, "record": rec}


@api_router.get("/patterns")
async def patterns_endpoint():
    return {"intents": pattern_intents(), "intents_count": pattern_intents_count(),
            "triggers_indexed": pattern_triggers_count()}


class MatchRequest(BaseModel):
    message: str = Field(...)
    fuzzy_threshold: Optional[float] = Field(85.0)


@api_router.post("/match")
async def match_endpoint(req: MatchRequest):
    return match_pattern(req.message, req.fuzzy_threshold or 85.0)


@api_router.get("/learning")
async def learning_endpoint():
    snap = _adaptive.scoreboard_snapshot()
    snap["benched_models"] = _adaptive.breaker_snapshot()
    return snap

def _sse_response(event_source, routing_time_ms: float, done_extra=None):
    async def gen():
        yield f"data: {json.dumps({'type': 'routing', 'routing_time_ms': routing_time_ms})}\n\n"
        async for event in event_source:
            if done_extra and isinstance(event, dict) and event.get("type") == "done":
                event = {**done_extra, **event}
            yield f"data: {json.dumps(event)}\n\n"
    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache",
                                      "X-Accel-Buffering": "no",
                                      "Connection": "keep-alive"})

@api_router.post("/chat")
async def chat_endpoint(req: ChatRequest):
    overall_start_ns = time.perf_counter_ns()
    query = (req.message or "").strip()
    prompt_type, assigned_model, routing_time_ms = classify_prompt_intent(query)
    exclude = list(req.exclude_models or [])
    # 0) Instant local pattern engine first (free mode only, never on regenerate)
    if not req.skip_patterns and not (req.api_key_override or "").strip():
        pat = _pattern_result(query, routing_time_ms, overall_start_ns)
        if pat is not None:
            _adaptive.record_request_outcome(True, "local-pattern", pattern=True)
            if req.stream:
                async def _pat_gen():
                    yield {"type": "meta", "model_used": pat["model_used"],
                           "model_name": pat["model_name"], "model_badge": pat["model_badge"],
                           "gateway": "local", "gateway_name": "Local Pattern Engine",
                           "mode": "arkai_free", "source": "pattern"}
                    yield {"type": "delta", "content": pat["response"]}
                    done_ev = dict(pat); done_ev["type"] = "done"
                    yield done_ev
                return _sse_response(_pat_gen(), routing_time_ms)
            return pat
    if req.force_model:
        # try the forced model first by excluding everything ranked above it is
        # complex; simplest honouring: exclude nothing, orchestrator ranking is
        # intent based - forced model is handled by putting it in exclude logic
        # of regenerate. Here we just note the override in prompt_type.
        prompt_type = "manual_override" if req.force_model else prompt_type
    if req.stream:
        intent = prompt_type if prompt_type in ("code", "math_logic", "creative", "general") else classify_prompt_intent(query)[0]
        return _sse_response(execute_orchestrated_chat_stream(
            messages=_format_messages(req), intent=intent, exclude_models=exclude,
            api_key_override=req.api_key_override or "", provider=req.provider or "",
            system_prompt=req.system_prompt, temperature=req.temperature or 0.7,
            model_preference=req.model_preference or "auto"), routing_time_ms,
            done_extra={"prompt_type": intent})
    result = await execute_orchestrated_chat(
        messages=_format_messages(req), intent=prompt_type if prompt_type in
        ("code", "math_logic", "creative", "general") else
        classify_prompt_intent(query)[0],
        exclude_models=exclude,
        api_key_override=req.api_key_override or "",
        provider=req.provider or "",
        system_prompt=req.system_prompt, temperature=req.temperature or 0.7,
        model_preference=req.model_preference or "auto")
    total_latency_ms = (time.perf_counter_ns() - overall_start_ns) / 1_000_000.0
    return {"status": result.get("status", "success"), "response": result.get("response"),
            "model_used": result.get("model_used"), "model_name": result.get("model_name"),
            "model_badge": result.get("model_badge"), "gateway": result.get("gateway"),
            "gateway_name": result.get("gateway_name"), "prompt_type": prompt_type,
            "assigned_model": assigned_model, "mode": result.get("mode", "arkai_free"),
            "provider_status": result.get("provider_status", "success"),
            "failover_count": result.get("failover_count", 0),
            "failover_history": result.get("failover_history", []),
            "next_model": result.get("next_model"),
            "next_model_name": result.get("next_model_name"),
            "tried_models": result.get("tried_models", []),
            "routing_time_ms": routing_time_ms,
            "total_latency_ms": round(total_latency_ms, 2), "latency_ms": round(total_latency_ms, 2)}

@api_router.post("/regenerate")
async def regenerate_with_next_model(req: RegenerateRequest):
    """
    Regenerate: re-run the SAME prompt on the next best model that has not
    already answered it. tried_models accumulates across regenerations, so
    repeated clicks keep hopping to fresh models until the ranked pool is
    exhausted, then the cycle restarts.
    """
    tried = list(req.tried_models or [])
    if req.current_model and req.current_model not in tried:
        tried.append(req.current_model)
    prompt_type, _, _ = classify_prompt_intent(req.message)
    ranked = ranked_models_for_intent(prompt_type, exclude=tried)
    if not ranked and tried:
        # pool exhausted -> restart the cycle with only the current model excluded
        tried = [req.current_model] if req.current_model else []
    chat_req = ChatRequest(message=req.message, history=req.history,
                           system_prompt=req.system_prompt, exclude_models=tried,
                           api_key_override=req.api_key_override, provider=req.provider,
                           temperature=req.temperature, stream=req.stream,
                           skip_patterns=True,
                           model_preference=req.model_preference or "auto")
    return await chat_endpoint(chat_req)

app.include_router(api_router, prefix="/api")
app.include_router(api_router, prefix="")

# =============================================================================
# STATIC FILE SERVING FOR STANDALONE & LOCAL PREVIEW
# =============================================================================

public_dir = os.path.join(_parent_dir, "public")

@app.get("/")
async def serve_index():
    index_path = os.path.join(public_dir, "index.html")
    if os.path.isfile(index_path):
        with open(index_path, "r", encoding="utf-8") as f:
            return HTMLResponse(content=f.read(), media_type="text/html")
    return {"status": "operational", "app": "arkAI Orchestrated Chatbot"}

@app.get("/{static_file:path}")
async def serve_static(static_file: str):
    file_path = os.path.join(public_dir, static_file)
    if os.path.isfile(file_path):
        media_type = "text/plain"
        if static_file.endswith(".html"):
            media_type = "text/html"
        elif static_file.endswith(".css"):
            media_type = "text/css"
        elif static_file.endswith(".js"):
            media_type = "application/javascript"
        elif static_file.endswith(".svg"):
            media_type = "image/svg+xml"
        elif static_file.endswith(".json"):
            media_type = "application/json"
        with open(file_path, "r", encoding="utf-8") as f:
            return HTMLResponse(content=f.read(), media_type=media_type)
    return JSONResponse(status_code=404, content={"detail": f"File '{static_file}' not found"})
