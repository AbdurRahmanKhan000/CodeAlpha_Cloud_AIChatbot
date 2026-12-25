<div align="center">

# 🚀 arkAI — The Orchestrated AI Chatbot

### One chatbot. Many AI brains. **Zero API key needed.**

[![Version](https://img.shields.io/badge/version-6.0.1-indigo)](https://github.com/AbdurRahmanKhan000/CodeAlpha_Cloud_AIChatbot)
[![Models](https://img.shields.io/badge/free%20models-4%20pruned%20routes%20%C2%B7%20HF%20booster-success)](https://github.com/AbdurRahmanKhan000/CodeAlpha_Cloud_AIChatbot)
[![API Key](https://img.shields.io/badge/API%20key-NOT%20required-brightgreen)](https://github.com/AbdurRahmanKhan000/CodeAlpha_Cloud_AIChatbot)
[![Routing](https://img.shields.io/badge/routing-%3C2ms%20heuristic-orange)](https://github.com/AbdurRahmanKhan000/CodeAlpha_Cloud_AIChatbot)
[![Stack](https://img.shields.io/badge/stack-React%2019%20%C2%B7%20FastAPI%20%C2%B7%20TypeScript-blue)](https://github.com/AbdurRahmanKhan000/CodeAlpha_Cloud_AIChatbot)
[![License](https://img.shields.io/badge/license-MIT-lightgrey)](https://github.com/AbdurRahmanKhan000/CodeAlpha_Cloud_AIChatbot)

**arkAI is not tied to any single AI company.** Every question is classified locally in **under 2 milliseconds**, then dispatched to the **best available free AI model** for that kind of question. If a model is busy, arkAI cascades to the next one — and it **learns** from anonymous feedback which models actually deserve your questions.

[✨ Features](#-features) · [🧠 Model Pool](#-the-free-model-pool) · [🏗️ Architecture](#️-architecture) · [⚙️ Backend](#️-backend-features) · [🔌 API](#-api-reference) · [🚀 Run Locally](#-run-locally)

</div>

---

## ✨ Features

| | Feature | How it works |
| :--- | :--- | :--- |
| 🆓 | **No API key, no cost, no setup** | Default mode runs on free anonymous gateways — **Pollinations** and **LLM7**. Not Gemini-locked, not OpenRouter-locked, not any single vendor. |
| 🧭 | **Best model per question** | A sub-2ms heuristic router classifies every prompt (**code / math & logic / creative / general**) and ranks the model pool per intent. The most reliable route anchors every intent, with specialist models cascading behind it; a Settings preference (Auto/Fast/Reasoning/Coding/Creative) re-ranks the cascade. |
| ⚡ | **Instant local answers** | A built-in **pattern engine** answers arkAI's own FAQs (pricing, hours, services, refunds, SLA, security, API limits…) in **microseconds** — no network call at all. |
| 🔄 | **Regenerate = a different brain** | Every reply has **Regenerate**: the same question is re-asked on the **next best model that hasn't answered it yet**. Repeated clicks keep hopping — never a repeat — and your previous answer is **kept** if every other model is momentarily busy. |
| 📥 | **Download any reply** | Export any answer as a beautifully designed **PDF** or **Word (.docx)** — arkAI logo on **every page**, real tables, clean math, question + model + page numbers included. |
| 🏷️ | **Model always shown** | Every answer ends with the exact model and gateway that produced it. No mystery meat. |
| 🎛️ | **ChatGPT/Gemini-style Settings** | General, Models & API Keys, Personalization, Appearance (System/Light/Dark), Data & Privacy (export/import), About with live model-pool status. Two modes: | **arkAI Models** (free & orchestrated) *or* **Your Own API Key** — paste a key and arkAI uses **only that provider's** models (OpenAI, OpenRouter, DeepSeek, Grok, Groq, Qwen, Gemini, Claude, Hugging Face — auto-detected from the key, with a Test connection button). |
| 📡 | **True token streaming** | Answers stream in token-by-token like professional chatbots, with a **Stop** button, smart auto-scroll, and clean rendering: **real tables, KaTeX maths, code blocks with copy buttons**. |
| 🧠 | **It learns (privately)** | 👍/👎 and Regenerate clicks feed an **anonymous aggregate scoreboard** on the server — counters only, *never* your questions or answers — and the router re-ranks models by what's actually winning. Nothing is stored on your device. |

---

## 🧠 The Model Pool (v6, evidence-pruned)

Four free logical models across two anonymous gateways — plus optional owner "booster" routes on independent quotas. The pool was pruned on live evidence (probe, 25 Dec 2026): Pollinations answered in 0.91s while LLM7's anonymous quota was exhausted (HTTP 429, retry ≈9.2h) and its DeepSeek route returned `model_unavailable`. Removed: LLM7 DeepSeek V4 Flash (unavailable), Mistral Nemo (older/weaker), and the duplicate GPT-OSS LLM7 route (same model, same exhausted quota). Pollinations anchors every intent; LLM7 routes remain as cascade/Regenerate diversity.

| # | Logical model | Family | Gateway | Role |
| :-: | :--- | :--- | :--- | :--- |
| 1 | **GPT-OSS 20B** | OpenAI (open weights) | Pollinations | Reliability anchor — first for every intent |
| 2 | **GLM 5.3 Flash** | Z.ai (GLM) | LLM7 | Ultra-fast cascade / creative |
| 3 | **Codestral** | Mistral AI | LLM7 | Code specialist cascade |
| 4 | **Nemotron 3 Nano 30B** | NVIDIA | LLM7 | Fast reasoning cascade |

**Reliability target:** “all models busy” less than 5 times in 100 attempts. A busy message is only shown after the **full cascade fails and one bounded second cascade** (short backoff honouring `retry_after`, capped 12s) also fails. Gateway diversity — independent failure domains — is the lever, not many models sharing one quota. Free anonymous quotas can still be exhausted for hours; each configured booster below adds an independent route and closes that gap.

> 🔑 **Booster house keys (optional, owner-only):** set any of `ARKAI_HF_TOKEN` (Hugging Face router: GPT-OSS 20B/120B, Qwen3 Coder 30B, DeepSeek V4 Flash, GLM 5.3 Flash — IDs verified in the live HF catalogue; hosted HF inference needs account credit, it is not free), `ARKAI_GROQ_API_KEY`, `ARKAI_LLM7_API_KEY`, or `ARKAI_OPENROUTER_API_KEY` (or `OPENROUTER_API_KEY`) as server environment variables. Boosters are tried first; if a booster has no credit (401/402) all its routes are benched at once and arkAI cascades to the free pool — a booster can never break arkAI. End users still need **nothing**. `GET /api/status` shows which boosters are configured (names only, never values).

---

## 🏗️ Architecture

```mermaid
flowchart TD
    U["👤 User"] --> UI["⚛️ React 19 UI<br/>src/App.tsx — streaming, Markdown + KaTeX,<br/>PDF/Word export, Settings"]
    UI -->|"POST /api/chat · SSE"| API
    UI -->|"POST /api/regenerate"| API
    UI -->|"POST /api/feedback 👍👎"| API
    API["🐍 FastAPI Orchestrator (deployed on Vercel)<br/>api/index.py · api/router.py · api/config.py"]
    API --> P["⚡ Pattern Engine<br/>api/patterns.py — instant FAQ answers"]
    API --> C["🧭 Heuristic Classifier &lt;2ms<br/>code · math_logic · creative · general"]
    C --> A["🛡️ Adaptive Layer — api/adaptive.py<br/>circuit breaker · learning scoreboard"]
    A --> G1["🌐 Pollinations (anonymous)"]
    A --> G2["🌐 LLM7 (anonymous)"]
    A --> G3["🔑 Booster gateways (owner keys, optional)"]
    A --> K["🎛️ Own-Key mode (user's provider only)"]
```

> The entire orchestration logic exists **twice, in sync**: Python (`api/`) — what Vercel deploys — and TypeScript (`server.ts` + `src/orchestrator.ts`) for local development. Same rankings, same cascade, same behaviour.

---

## ⚙️ Backend Features

The invisible engineering that keeps arkAI fast and dependable:

| Feature | What it does |
| :--- | :--- |
| **Cascade failover** | Models are tried best-first; any failure (429 quota, 503, timeout, empty stream) moves instantly to the next model. The conversation never drops. |
| **First-token deadline (7s)** | A model that can't produce its *first token* within **7 seconds** is abandoned and the cascade moves on. This eliminated the 30–60s stalls caused by waiting out full gateway timeouts. Once tokens flow, a 30s idle gap is tolerated. |
| **Circuit breaker** | A model that fails **3 times in a row** is benched for **3 minutes** (per server instance), so requests stop wasting time on a dead quota. A single success restores it. |
| **Cascade retry (<5/100 busy target)** | Busy is only reported after the full cascade **and** one bounded second cascade fail. Permanent failures (401/402/unavailable) and long quota waits are never retried. |
| **Retry-after patience** | When a gateway replies *"retry after N seconds"*, arkAI waits and retries — but **only when that model is the last one left**, capped at 12s, and the UI shows a *"Free models are busy — retrying…"* notice so it never looks stuck. |
| **Learning scoreboard** | Anonymous counters per *(intent, model)*: thumbs up/down + regenerate-away events. Laplace-smoothed win-rates gently re-rank the router (max ~1 position shift) — arkAI routes smarter the more it's used. Counters live in server memory and **auto-persist** to Upstash/Vercel KV when `UPSTASH_REDIS_REST_URL/TOKEN` or `KV_REST_API_URL/TOKEN` are set. **No prompts, answers, or user data are ever stored.** |
| **Pattern engine** | `data/patterns.json` (9 intents, 80+ triggers) with exact → regex → fuzzy matching. Powers instant answers *and* `/api/match` + `/api/patterns`. Regenerate deliberately skips it so you always get a real AI model on re-ask. |
| **Dual-mirrored backends** | Python FastAPI (production) + TypeScript Express (local) implement identical logic; a shared test suite keeps them honest. |
| **Zero server keys by default** | The free pool needs no credentials at all. User-supplied own-keys are used only for that request's provider and are never stored server-side. |

Every chat response also carries full telemetry: `model_used`, `model_name`, `gateway_name`, `routing_time_ms`, `total_latency_ms`, `failover_history`, `next_model`, and `tried_models`.

---

## 🔌 API Reference

| Method & path | Purpose |
| :--- | :--- |
| `POST /api/chat` | Chat (JSON, or **SSE streaming** with `"stream": true`: `routing → meta → delta* → done`) |
| `POST /api/regenerate` | Same prompt on the next untried model (`current_model`, `tried_models[]`) |
| `POST /api/feedback` | Anonymous learning signal: `{ model_used, event: "up" \| "down" \| "regen", intent }` |
| `GET /api/learning` | Learning scoreboard + circuit-breaker snapshot |
| `GET /api/health` | Status, version, model count, patterns indexed, learning state |
| `GET /api/models` | Full model catalog (free pool + active boosters) |
| `GET /api/status` | Version, live model pool with gateway/health, booster configured-or-not (env names only) |
| `POST /api/test-key` | Validate a user own-key with a minimal call; plain-words result, key never stored/logged/echoed |
| `POST /api/route-preview` | See which model a prompt would be routed to, and the routing time |
| `POST /api/match` · `GET /api/patterns` | Pattern-engine lookup and intent catalogue |

---

## 🖥️ Frontend Highlights

- **Streaming UI** with Stop button, per-message status notices, and smart auto-scroll (never yanks you away from what you're reading)
- **Professional rendering** — one consistent font, GFM tables, KaTeX equations, code blocks with copy buttons; partial Markdown is healed live while streaming
- **Branded exports** — PDF (jsPDF) & Word (docx) with the arkAI logo on every page, real table grids, and maths converted to clean text (never garbled glyphs)
- **Thoughtful UX guards** — *"Are you sure?"* confirmations before deleting a chat or clearing all, full-screen Settings with **✕ / Back to Chat**, hover message actions, rename via the sidebar **⋯** menu
- **System/Light/Dark themes**, multiple conversations, per-chat draft autosave, offline banner with recovery, retry that preserves your prompt, export/import all chats, keyboard shortcuts (Ctrl/Cmd+K, Ctrl/Cmd+,)

---

## 🚀 Run Locally

```bash
# Frontend + TypeScript backend (port 3000)
bun install        # or: npm install --legacy-peer-deps
bun run dev        # or: npx tsx server.ts

# Python backend (same API, port 8000)
pip install -r requirements.txt
uvicorn api.index:app --port 8000
```

No environment variables are required for the default free mode.

## ✅ Testing

```bash
npx tsx tests/run_all_tests.ts     # routing, patterns, failover, v6 reliability,
                                   # adaptive learning, latency discipline,
                                   # exports, themes + the Python suites
python3 -m unittest discover tests # Python tests (router, audit, v5, latency, v6 busy-rate simulation)
bun run build                      # production build must stay green
```

## ☁️ Deployment

Deployed on **Vercel** as two services from `vercel.json`: the Vite app at the root and the FastAPI service from `CodeAlpha_AIChatbot/`. Optional environment variables: `ARKAI_HF_TOKEN`, `ARKAI_GROQ_API_KEY`, `ARKAI_LLM7_API_KEY`, `ARKAI_OPENROUTER_API_KEY` (booster quotas) and `UPSTASH_REDIS_REST_URL/TOKEN` or `KV_REST_API_URL/TOKEN` (learning persistence).

---

<div align="center">

**arkAI** · ARK Ecosystem · CodeAlpha_Cloud_AIChatbot · **License: MIT**
*Many models. One conversation. No keys, no lock-in, no dead ends.*

</div>

## Reliability: the 95/100 target (v6.0.1)

"All models are busy" must stay under 5 in 100 attempts. How arkAI is built for that:

- **Quota-conserving order:** anonymous free routes are tried first (a 7s first-token deadline abandons stalls); dedicated booster quota is the guaranteed rescue attempted before any busy message, so small daily booster caps are not spent on questions free routes could answer.
- **Full cascade, always:** benched routes are half-open probed (earliest cooling first), never dropped; busy is declared only after every configured route was attempted plus one bounded second cascade. A house gateway with an invalid key / no credit (401/402) is benched for the instance and does not count as a genuine attempt.
- **Measured, not promised:** `/api/status` reports aggregate reliability counters (requests, successes, busy, per-gateway outcomes, success rate vs the 95% target; no prompt data), also shown in Settings → About.
- **Quota protection:** answers are capped (`max_tokens` 2048), context is trimmed to the last 12 turns, and identity/FAQ pattern answers never burn model quota.

Dedicated daily capacity the owner can add (env var names only; set values in Vercel, never in code): a free Groq key (`ARKAI_GROQ_API_KEY`, roughly 100 requests/day/model on the free tier) is the best first booster; a valid OpenRouter key (`OPENROUTER_API_KEY`, free models roughly 50/day, 1000/day after $10 lifetime credits); `ARKAI_HF_TOKEN` with Hugging Face Inference Providers credit; `ARKAI_LLM7_API_KEY` for dedicated LLM7 quota. Anonymous Pollinations/LLM7 quotas are shared and can be exhausted for hours — code cannot create quota, which is why at least one booster is recommended for a sustained 95/100.
