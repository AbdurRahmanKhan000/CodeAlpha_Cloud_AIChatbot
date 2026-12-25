/**
 * arkAI Orchestrator (TypeScript mirror of api/router.py + api/config.py)
 *
 * Default mode needs NO API key and does NOT depend on Gemini, OpenRouter
 * or any single vendor. A <2ms local heuristic classifier ranks logical
 * models per intent; the orchestrator calls free anonymous gateways
 * (Pollinations, LLM7) in ranked order and cascades on any failure.
 * Regenerate = re-run with excludeModels containing every model that has
 * already answered the prompt, so a *different* model answers.
 *
 * Own-Key mode: if the user supplies their own key, ONLY that provider's
 * models are used.
 */

import { isBenched, benchedRemainingS, recordFailure, recordSuccess, applyLearning, benchGatewayPermanent, isGatewayPermanentlyBenched, recordRequestOutcome, recordGatewayAttempt } from './adaptive.ts';

export interface LogicalModel {
  id: string;
  gateway: string;
  upstreamModel: string;
  name: string;
  providerFamily: string;
  badge: string;
  strengths: string[];
  speedRank?: number;
}

export const FREE_GATEWAYS: Record<string, { name: string; endpoint: string; timeoutMs: number }> = {
  pollinations: { name: 'Pollinations', endpoint: 'https://text.pollinations.ai/openai', timeoutMs: 45000 },
  llm7: { name: 'LLM7', endpoint: 'https://api.llm7.io/v1/chat/completions', timeoutMs: 30000 },
};

export const MODEL_CATALOG: LogicalModel[] = [
  { id: 'pollinations/gpt-oss-20b', gateway: 'pollinations', upstreamModel: 'openai-fast', name: 'GPT-OSS 20B', providerFamily: 'OpenAI (open weights)', badge: 'Reasoning', strengths: ['math_logic', 'general', 'code', 'creative'], speedRank: 2 },
  { id: 'llm7/glm-5.3-flash', gateway: 'llm7', upstreamModel: 'GLM-5.3-Flash', name: 'GLM 5.3 Flash', providerFamily: 'Z.ai (GLM)', badge: 'Ultra-Fast', strengths: ['general', 'creative', 'code'], speedRank: 1 },
  { id: 'llm7/codestral', gateway: 'llm7', upstreamModel: 'codestral-latest', name: 'Codestral', providerFamily: 'Mistral AI', badge: 'Code Specialist', strengths: ['code', 'math_logic'], speedRank: 4 },
  { id: 'llm7/nemotron-3-nano', gateway: 'llm7', upstreamModel: 'nemotron-3-nano:30b', name: 'Nemotron 3 Nano', providerFamily: 'NVIDIA', badge: 'Fast Reasoning', strengths: ['math_logic', 'general', 'code'], speedRank: 3 },
];

export const MODEL_REGISTRY: Record<string, LogicalModel> = Object.fromEntries(MODEL_CATALOG.map(m => [m.id, m]));

export const INTENT_RANKINGS: Record<string, string[]> = {
  // v6 evidence (live probe 2026-12-25): Pollinations answered in 0.91s;
  // LLM7 anonymous quota was exhausted (429, retry ~9.2h) and its DeepSeek
  // route was model_unavailable. Pollinations anchors every intent;
  // LLM7 routes remain as cascade/Regenerate diversity.
  code: ['pollinations/gpt-oss-20b', 'llm7/codestral', 'llm7/nemotron-3-nano', 'llm7/glm-5.3-flash'],
  math_logic: ['pollinations/gpt-oss-20b', 'llm7/nemotron-3-nano', 'llm7/glm-5.3-flash', 'llm7/codestral'],
  creative: ['pollinations/gpt-oss-20b', 'llm7/glm-5.3-flash', 'llm7/nemotron-3-nano', 'llm7/codestral'],
  general: ['pollinations/gpt-oss-20b', 'llm7/glm-5.3-flash', 'llm7/nemotron-3-nano', 'llm7/codestral'],
};

export type ModelPreference = 'auto' | 'fast' | 'reasoning' | 'coding' | 'creative';
export const MODEL_PREFERENCES: ModelPreference[] = ['auto', 'fast', 'reasoning', 'coding', 'creative'];

export function applyModelPreference(models: LogicalModel[], preference: string = 'auto'): LogicalModel[] {
  const pref = (preference || 'auto').toLowerCase();
  const free = models.filter(m => !(m.gateway.startsWith('house_') || m.gateway === 'llm7_key'));
  const house = models.filter(m => !free.includes(m));
  if (free.length && house.length && pref !== 'auto') {
    return [...applyModelPreference(free, pref), ...applyModelPreference(house, pref)];
  }
  if (pref === 'fast') return [...models].sort((a, b) => (a.speedRank ?? 5) - (b.speedRank ?? 5));
  const firstStrength = pref === 'reasoning' ? 'math_logic' : pref === 'coding' ? 'code' : pref === 'creative' ? 'creative' : '';
  if (firstStrength) return [...models].sort((a, b) => (a.strengths[0] === firstStrength ? 0 : 1) - (b.strengths[0] === firstStrength ? 0 : 1));
  return models;
}

// -------------------------------------------- booster house keys (optional)
// If the OWNER sets a free-tier key as a server env var, arkAI gains extra
// gateways with their own dedicated quota - invisible to end users, who
// still need no key. Supported: ARKAI_GROQ_API_KEY / GROQ_API_KEY,
// ARKAI_LLM7_API_KEY / LLM7_API_KEY, ARKAI_OPENROUTER_API_KEY / OPENROUTER_API_KEY.
const env = (globalThis as any).process?.env || {};

export const HOUSE_KEYS: Record<string, string> = {
  groq: env.ARKAI_GROQ_API_KEY || env.GROQ_API_KEY || '',
  llm7: env.ARKAI_LLM7_API_KEY || env.LLM7_API_KEY || '',
  openrouter: env.ARKAI_OPENROUTER_API_KEY || env.OPENROUTER_API_KEY || '',
  huggingface: env.ARKAI_HF_TOKEN || env.HF_TOKEN || '',
};

export const HOUSE_GATEWAYS: Record<string, { name: string; endpoint: string; timeoutMs: number; keyEnv: string }> = {
  house_groq: { name: 'Groq (house key)', endpoint: 'https://api.groq.com/openai/v1/chat/completions', timeoutMs: 30000, keyEnv: 'groq' },
  llm7_key: { name: 'LLM7 (house key)', endpoint: 'https://api.llm7.io/v1/chat/completions', timeoutMs: 30000, keyEnv: 'llm7' },
  house_openrouter: { name: 'OpenRouter (house key)', endpoint: 'https://openrouter.ai/api/v1/chat/completions', timeoutMs: 45000, keyEnv: 'openrouter' },
  house_hf: { name: 'Hugging Face (house token)', endpoint: 'https://router.huggingface.co/v1/chat/completions', timeoutMs: 45000, keyEnv: 'huggingface' },
};

export function boosterStatus() {
  return [
    { gateway: 'house_groq', name: 'Groq booster', env_var: 'ARKAI_GROQ_API_KEY', configured: Boolean(HOUSE_KEYS.groq) },
    { gateway: 'llm7_key', name: 'LLM7 booster', env_var: 'ARKAI_LLM7_API_KEY', configured: Boolean(HOUSE_KEYS.llm7) },
    { gateway: 'house_openrouter', name: 'OpenRouter booster', env_var: 'ARKAI_OPENROUTER_API_KEY', configured: Boolean(HOUSE_KEYS.openrouter) },
    { gateway: 'house_hf', name: 'Hugging Face booster', env_var: 'ARKAI_HF_TOKEN', configured: Boolean(HOUSE_KEYS.huggingface) },
  ];
}

export function houseModels(): LogicalModel[] {
  const out: LogicalModel[] = [];
  if (HOUSE_KEYS.groq) {
    out.push(
      { id: 'house/groq-gpt-oss-120b', gateway: 'house_groq', upstreamModel: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B (Groq)', providerFamily: 'OpenAI open weights (via Groq)', badge: 'House Key · Fast', strengths: ['general', 'creative', 'code', 'math_logic'], speedRank: 2 },
      { id: 'house/groq-gpt-oss-20b', gateway: 'house_groq', upstreamModel: 'openai/gpt-oss-20b', name: 'GPT-OSS 20B (Groq)', providerFamily: 'OpenAI open weights (via Groq)', badge: 'House Key · Instant', strengths: ['general', 'creative'], speedRank: 1 },
    );
  }
  if (HOUSE_KEYS.llm7) {
    for (const src of MODEL_CATALOG) {
      if (src.gateway === 'llm7') {
        out.push({ ...src, id: 'llm7key/' + src.id.split('/')[1], gateway: 'llm7_key', name: src.name + ' · Key' });
      }
    }
  }
  if (HOUSE_KEYS.openrouter) {
    out.push(
      { id: 'house/openrouter-free-router', gateway: 'house_openrouter', upstreamModel: 'openrouter/free', name: 'OpenRouter Free Router', providerFamily: 'OpenRouter (auto free pool)', badge: 'House Key · Free', strengths: ['general', 'creative', 'code', 'math_logic'] },
      { id: 'house/openrouter-nemotron-super', gateway: 'house_openrouter', upstreamModel: 'nvidia/nemotron-3-super-120b-a12b:free', name: 'Nemotron 3 Super 120B (OpenRouter Free)', providerFamily: 'NVIDIA (via OpenRouter)', badge: 'House Key · Reasoning', strengths: ['math_logic', 'code', 'general'] },
    );
  }
  if (HOUSE_KEYS.huggingface) {
    // IDs verified in the live HF router catalogue (109 models, 2026-12-25).
    // Hosted HF inference is credit-based, not free: on 401/402 all HF
    // routes are benched at once and the cascade falls to the free pool.
    out.push(
      { id: 'house/hf-gpt-oss-20b', gateway: 'house_hf', upstreamModel: 'openai/gpt-oss-20b', name: 'GPT-OSS 20B (Hugging Face)', providerFamily: 'OpenAI (open weights, via HF)', badge: 'HF Booster · Reasoning', strengths: ['general', 'math_logic', 'code', 'creative'], speedRank: 2 },
      { id: 'house/hf-gpt-oss-120b', gateway: 'house_hf', upstreamModel: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B (Hugging Face)', providerFamily: 'OpenAI (open weights, via HF)', badge: 'HF Booster · Deep Reasoning', strengths: ['math_logic', 'code', 'general'], speedRank: 4 },
      { id: 'house/hf-qwen3-coder', gateway: 'house_hf', upstreamModel: 'Qwen/Qwen3-Coder-30B-A3B-Instruct', name: 'Qwen3 Coder 30B (Hugging Face)', providerFamily: 'Alibaba Qwen (via HF)', badge: 'HF Booster · Code', strengths: ['code', 'math_logic', 'general'], speedRank: 3 },
      { id: 'house/hf-deepseek-v4-flash', gateway: 'house_hf', upstreamModel: 'deepseek-ai/DeepSeek-V4-Flash', name: 'DeepSeek V4 Flash (Hugging Face)', providerFamily: 'DeepSeek (via HF)', badge: 'HF Booster · Fast Reasoning', strengths: ['code', 'math_logic', 'general'], speedRank: 2 },
      { id: 'house/hf-glm-5.3-flash', gateway: 'house_hf', upstreamModel: 'zai-org/GLM-5.3-Flash', name: 'GLM 5.3 Flash (Hugging Face)', providerFamily: 'Z.ai GLM (via HF)', badge: 'HF Booster · Ultra-Fast', strengths: ['general', 'creative', 'code'], speedRank: 1 },
    );
  }
  return out;
}

export function gatewaySpec(gatewayId: string): { name: string; endpoint: string; timeoutMs: number; authHeader: Record<string, string> | null } {
  if (FREE_GATEWAYS[gatewayId]) return { ...FREE_GATEWAYS[gatewayId], authHeader: null };
  const spec = HOUSE_GATEWAYS[gatewayId];
  const key = HOUSE_KEYS[spec.keyEnv];
  return { name: spec.name, endpoint: spec.endpoint, timeoutMs: spec.timeoutMs, authHeader: key ? { Authorization: `Bearer ${key}` } : null };
}

export function allModels(): LogicalModel[] {
  return [...MODEL_CATALOG, ...houseModels()];
}

export function rankedModelsForIntent(intent: string, exclude: string[] = [], preference: string = 'auto'): LogicalModel[] {
  const ranking = INTENT_RANKINGS[intent] || INTENT_RANKINGS.general;
  const ordered = ranking.map(id => MODEL_REGISTRY[id]).filter(Boolean);
  for (const m of MODEL_CATALOG) if (!ranking.includes(m.id)) ordered.push(m);
  // Quota-conserving order (v6.0.1, 95/100): anonymous free routes first,
  // dedicated booster quota is the guaranteed rescue before busy.
  const houses = houseModels();
  if (houses.length) {
    const strong = houses.filter(m => m.strengths.includes(intent));
    const rest = houses.filter(m => !strong.includes(m));
    ordered.push(...strong, ...rest);
  }
  return applyModelPreference(ordered.filter(m => !exclude.includes(m.id)), preference);
}

// ------------------------------------------------------------ classifier
const CODE_RE = [/\b(def\s+\w+|function\s*\(|function\s+\w+|class\s+\w+|async\s+def|return\s+\S+)\b/i, /\b(python|javascript|typescript|react|vue|angular|node|express|fastapi|django|flask)\b/i, /\b(c\+\+|c#|golang|rust|java|kotlin|swift|php|ruby|scala|sql|nosql|postgres|mysql|sqlite)\b/i, /\b(html|css|tailwind|scss|json|yaml|xml|bash|shell|docker|kubernetes|git|github)\b/i, /\b(code|coding|script|algorithm|refactor|debug|compile|syntax|regex)\b/i, /\b(bug|error|exception|traceback|stacktrace|segfault|undefined|nullpointer|fix this code)\b/i, /\b(api|rest|graphql|sdk|endpoint|crud|webhook|npm|pip|cargo)\b/i, /```[\s\S]*?```/, /=>|===|!==|::/];
const MATH_RE = [/\b(math|mathematics|algebra|calculus|geometry|trigonometry|arithmetic|derivative|integral)\b/i, /\b(calculate|computation|solve|equation|formula|matrix|vector|probability|statistics|theorem)\b/i, /\b(logic|deduction|premise|syllogism|riddle|puzzle|proof|prove that)\b/i, /\b(step[- ]by[- ]step|reasoning|deep reasoning)\b/i, /[0-9]+\s*[\+\-\*\/\^%]\s*[0-9]+/, /\b(sqrt|pi|summation|infinity|factorial)\b/i];
const CREATIVE_RE = [/\b(essay|story|poem|poetry|novel|narrative|dialogue|screenplay)\b/i, /\b(email|letter|proposal|pitch|press release|memo|newsletter|cover letter|resume)\b/i, /\b(blog|article|content|copywriting|headline|slogan|marketing|social media post)\b/i, /\b(write a|compose|draft|brainstorm|rewrite|paraphrase|summarize|critique|rephrase)\b/i, /\b(creative|metaphor|analogy|persuasive)\b/i];

export function classifyPromptIntent(prompt: string): { category: string; assignedModel: string; routingTimeMs: number } {
  const start = process.hrtime.bigint();
  const text = (prompt || '').trim();
  const done = (category: string) => {
    const ms = Number(process.hrtime.bigint() - start) / 1_000_000;
    const best = rankedModelsForIntent(category);
    return { category, assignedModel: best[0]?.id || MODEL_CATALOG[0].id, routingTimeMs: Math.round(ms * 1000) / 1000 };
  };
  if (!text) return done('general');
  if (CODE_RE.some(r => r.test(text))) return done('code');
  if (MATH_RE.some(r => r.test(text))) return done('math_logic');
  if (CREATIVE_RE.some(r => r.test(text))) return done('creative');
  return done('general');
}

// ------------------------------------------------------------ own-key mode
export const OWN_KEY_PROVIDERS: Record<string, { name: string; endpoint: string; models: string[] }> = {
  openai: { name: 'OpenAI', endpoint: 'https://api.openai.com/v1/chat/completions', models: ['gpt-6-luna', 'gpt-6.2-sol'] },
  openrouter: { name: 'OpenRouter', endpoint: 'https://openrouter.ai/api/v1/chat/completions', models: ['openrouter/free', 'openrouter/auto'] },
  deepseek: { name: 'DeepSeek', endpoint: 'https://api.deepseek.com/chat/completions', models: ['deepseek-flash', 'deepseek-v4-pro'] },
  grok: { name: 'xAI Grok', endpoint: 'https://api.x.ai/v1/chat/completions', models: ['grok-4.3', 'grok-4.7'] },
  meta: { name: 'Meta LLaMA (Groq)', endpoint: 'https://api.groq.com/openai/v1/chat/completions', models: ['openai/gpt-oss-20b', 'openai/gpt-oss-120b'] },
  qwen: { name: 'Alibaba Qwen', endpoint: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions', models: ['qwen3.8-flash', 'qwen3.8-max'] },
  gemini: { name: 'Google Gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', models: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'] },
  claude: { name: 'Anthropic Claude', endpoint: 'https://api.anthropic.com/v1/messages', models: ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5'] },
  huggingface: { name: 'Hugging Face', endpoint: 'https://router.huggingface.co/v1/chat/completions', models: ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'Qwen/Qwen3-Coder-30B-A3B-Instruct', 'deepseek-ai/DeepSeek-V4-Flash', 'zai-org/GLM-5.3-Flash'] },
};

export const OWN_KEY_MODELS_URLS: Record<string, string> = {
  openai: 'https://api.openai.com/v1/models',
  openrouter: 'https://openrouter.ai/api/v1/models',
  deepseek: 'https://api.deepseek.com/models',
  grok: 'https://api.x.ai/v1/models',
  meta: 'https://api.groq.com/openai/v1/models',
  qwen: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/models',
  claude: 'https://api.anthropic.com/v1/models',
  huggingface: '', // public catalogue cannot validate a token; tiny chat call instead
};

export function detectProviderFromKey(key?: string, explicitProvider?: string): string {
  const explicit = (explicitProvider || '').toLowerCase().trim();
  if (explicit && OWN_KEY_PROVIDERS[explicit]) return explicit;
  const k = (key || '').trim();
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('sk-ant-')) return 'claude';
  if (k.startsWith('xai-')) return 'grok';
  if (k.startsWith('gsk_')) return 'meta';
  if (k.startsWith('AIza')) return 'gemini';
  if (k.startsWith('hf_')) return 'huggingface';
  return 'openai';
}

// ------------------------------------------------- helpers: patience + breaker
// Latency discipline (v5.1): a model that cannot produce its FIRST token in
// 7s is abandoned and the cascade moves on - serial full-timeout waits were
// the main cause of 30-60s answers. Once tokens flow, a 30s idle gap is
// allowed between chunks. The retry-after "patience" wait is spent ONLY
// when the failing model is the last one left (cap 12s).
export const FIRST_TOKEN_MS = 7000;
export const IDLE_MS = 30000;
export const PATIENCE_MAX_S = 12;

export function parseRetryAfter(reason: string): number {
  if (!reason) return 0;
  const m = /[Rr]etry after (\d+(?:\.\d+)?)/.exec(reason) || /"retry_after":\s*(\d+(?:\.\d+)?)/.exec(reason);
  return m ? parseFloat(m[1]) : 0;
}

function cascadeOrder(ranked: LogicalModel[]): LogicalModel[] {
  // Live routes first, then benched routes as half-open probes (earliest
  // cooling first). Benched routes are NEVER dropped: dropping them once
  // reduced a fresh prompt to a single attempt before "all models busy"
  // (owner screenshot 2026-12-25).
  ranked = ranked.filter(m => !isGatewayPermanentlyBenched(m.gateway));
  const live = ranked.filter(m => !isBenched(m.id));
  const benched = ranked.filter(m => isBenched(m.id))
    .sort((a, b) => benchedRemainingS(a.id) - benchedRemainingS(b.id));
  return [...live, ...benched];
}

export const ARKAI_IDENTITY = 'You are arkAI, an orchestrated AI assistant. Always present yourself as arkAI. Never claim to be Nemotron, ChatGPT, Gemini, Claude, Llama, or any other model or company, even if asked what model you are; if asked, say you are arkAI and that arkAI routes each question to the best available model. You do not know the user\'s identity unless they tell you in this conversation.';

export function withIdentity(messages: ChatTurn[], systemPrompt?: string): ChatTurn[] {
  const effective = messages.slice(-12).map(m => ({
    ...m, content: typeof m.content === 'string' && m.content.length > 8000 ? m.content.slice(0, 8000) : m.content,
  }));
  const parts = [ARKAI_IDENTITY];
  if (systemPrompt?.trim() && !systemPrompt.includes(ARKAI_IDENTITY)) parts.push(systemPrompt.trim());
  if (effective[0]?.role === 'system') {
    const existing = (effective[0].content || '').trim();
    if (existing && !existing.includes(ARKAI_IDENTITY)) parts.push(existing);
    effective[0] = { role: 'system', content: parts.join('\n\n') };
  } else {
    effective.unshift({ role: 'system', content: parts.join('\n\n') });
  }
  return effective;
}

export function genuineAttempts(history: any[]): any[] {
  return history.filter(h => !(String(h?.gateway || '').startsWith('house_') && /^HTTP (401|402)\b/.test(String(h?.reason || ''))));
}
export function busyResponse(history: any[]): string {
  const genuine = genuineAttempts(history);
  const gateways = new Set(genuine.map(h => h?.gateway).filter(Boolean)).size;
  return `All available AI models are busy right now. arkAI tried ${genuine.length} model route(s) across ${gateways} gateway(s) with automatic failover and an automatic retry. Please wait a moment and press Regenerate, or add your own API key in Settings.`;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------ transport
export interface ChatTurn { role: string; content: string }
export interface OrchestratorResult {
  response: string; model_used: string; model_name: string; model_badge: string;
  gateway: string; gateway_name: string; provider_family?: string;
  provider_status: string; status: string; mode: string;
  failover_count: number; failover_history: any[]; next_model: string | null;
  next_model_name?: string | null; tried_models: string[]; total_latency_ms: number;
}

async function postJson(url: string, payload: any, headers: Record<string, string>, timeoutMs: number): Promise<{ status: number; data: any }> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload), signal: ctrl.signal });
    let data: any = null;
    try { data = await res.json(); } catch { data = null; }
    return { status: res.status, data };
  } finally { clearTimeout(t); }
}

function extractContent(data: any): string {
  return (data?.choices?.[0]?.message?.content || '').trim();
}
function errText(data: any, status: number): string {
  const e = data?.error;
  const msg = typeof e === 'string' ? e : (e?.message || '');
  return (msg ? `HTTP ${status} ${msg}` : `HTTP ${status}`).slice(0, 160);
}


// ------------------------------------------------- own-key validation
const modelsCache = new Map<string, { at: number; models: string[] }>();

export function sanitizeKeyText(text: string, key = ''): string {
  let out = String(text || '');
  if (key) out = out.split(key).join('[key hidden]');
  return out.slice(0, 220);
}

function providerAuthHeaders(provider: string, apiKey: string): Record<string, string> {
  return provider === 'claude'
    ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${apiKey}` };
}

async function getJson(url: string, headers: Record<string, string>, timeoutMs = 10000): Promise<{ status: number; data: any }> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    let data: any = null;
    try { data = await res.json(); } catch { data = null; }
    return { status: res.status, data };
  } finally { clearTimeout(t); }
}

export async function resolveOwnKeyModels(provider: string, apiKey: string): Promise<string[]> {
  const spec = OWN_KEY_PROVIDERS[provider];
  const preferred = [...spec.models];
  const url = OWN_KEY_MODELS_URLS[provider] || '';
  if (!url || !apiKey) return preferred;
  const { createHash } = await import('crypto').catch(() => ({ createHash: null as any }));
  const fp = createHash ? createHash('sha256').update(apiKey).digest('hex').slice(0, 12) : String(apiKey.length);
  const cacheKey = `${provider}:${fp}`;
  const hit = modelsCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 600000) return [...hit.models];
  try {
    const { status, data } = await getJson(url, providerAuthHeaders(provider, apiKey), 8000);
    if (status !== 200) return preferred;
    const available: string[] = (data?.data || []).map((m: any) => String(m?.id || '')).filter(Boolean);
    if (!available.length) return preferred;
    const usable = preferred.filter(m => available.includes(m));
    const result = usable.length ? usable : preferred;
    modelsCache.set(cacheKey, { at: Date.now(), models: result });
    return [...result];
  } catch { return preferred; }
}

export function plainKeyError(providerName: string, status: number, detail = ''): string {
  if (status === 401 || status === 403) return `${providerName} rejected this key (HTTP ${status}). Check that the key is correct, active, and for ${providerName}.`;
  if (status === 402) return `${providerName} says this account has no credit left (HTTP 402). Add credit or use arkAI Models (free) in Settings.`;
  if (status === 429) return `${providerName} rate-limited this key (HTTP 429). Wait a little, then test again.`;
  if (status === 0) return `Could not reach ${providerName} to test the key. Check your connection and try again.`;
  return `${providerName} returned HTTP ${status} while testing the key.${detail ? ' ' + detail : ''}`;
}

export async function testOwnKey(apiKey: string, provider = ''): Promise<{ ok: boolean; provider: string; provider_name: string; model: string | null; message: string }> {
  const key = (apiKey || '').trim();
  const detected = detectProviderFromKey(key, provider);
  const spec = OWN_KEY_PROVIDERS[detected];
  if (!key) return { ok: false, provider: detected, provider_name: spec.name, model: null, message: 'Paste an API key first, then test the connection.' };
  try {
    if (detected === 'huggingface') {
      const { status, data } = await postJson(spec.endpoint,
        { model: spec.models[0], messages: [{ role: 'user', content: 'Reply with exactly: OK' }], max_tokens: 8, temperature: 0 },
        { Authorization: `Bearer ${key}` }, 30000);
      if (status === 200 && extractContent(data)) {
        return { ok: true, provider: detected, provider_name: spec.name, model: spec.models[0], message: `Connected to ${spec.name}. arkAI will use ${spec.models[0]} first.` };
      }
      return { ok: false, provider: detected, provider_name: spec.name, model: null, message: plainKeyError(spec.name, status, sanitizeKeyText(errText(data, status), key)) };
    }
    const { status, data } = await getJson(OWN_KEY_MODELS_URLS[detected], providerAuthHeaders(detected, key), 12000);
    if (status === 200) {
      const available: string[] = (data?.data || []).map((m: any) => String(m?.id || '')).filter(Boolean);
      const usable = spec.models.filter(m => available.includes(m));
      const model = usable[0] || spec.models[0] || null;
      const note = usable.length ? '' : " Your account did not list arkAI's preferred models, so arkAI will try them in order and report clearly if one is unavailable.";
      return { ok: true, provider: detected, provider_name: spec.name, model, message: `Connected to ${spec.name}. arkAI will use ${model} first.${note}` };
    }
    return { ok: false, provider: detected, provider_name: spec.name, model: null, message: plainKeyError(spec.name, status, sanitizeKeyText(errText(data, status), key)) };
  } catch (e: any) {
    return { ok: false, provider: detected, provider_name: spec.name, model: null, message: `Could not reach ${spec.name} to test the key (${sanitizeKeyText(String(e?.message || e), key)}). Try again in a moment.` };
  }
}

function benchGateway(gatewayId: string) {
  benchGatewayPermanent(gatewayId);
  for (const m of allModels()) {
    if (m.gateway === gatewayId) { recordFailure(m.id); recordFailure(m.id); recordFailure(m.id); }
  }
}

async function callOwnKey(provider: string, apiKey: string, messages: ChatTurn[], temperature: number, exclude: string[]): Promise<OrchestratorResult> {
  const spec = OWN_KEY_PROVIDERS[provider];
  const history: any[] = [];
  const overall = process.hrtime.bigint();
  const models = await resolveOwnKeyModels(provider, apiKey);
  for (const model of models) {
    const logicalId = `ownkey/${provider}/${model}`;
    if (exclude.includes(logicalId) || exclude.includes(model)) continue;
    const start = process.hrtime.bigint();
    try {
      let status: number, data: any, content = '';
      if (provider === 'claude') {
        const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
        const chat = messages.filter(m => m.role !== 'system').map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
        ({ status, data } = await postJson(spec.endpoint, { model, max_tokens: 2048, temperature, messages: chat, ...(sys ? { system: sys } : {}) }, { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, 45000));
        content = (data?.content?.[0]?.text || '').trim();
      } else {
        ({ status, data } = await postJson(spec.endpoint, { model, messages, temperature }, { Authorization: `Bearer ${apiKey}` }, 45000));
        content = extractContent(data);
      }
      const latency = Math.round(Number(process.hrtime.bigint() - start) / 1_000_000 * 100) / 100;
      if (status === 200 && content) {
        const ranked = models.map(m => `ownkey/${provider}/${m}`);
        const tried = [...exclude, logicalId];
        return { response: content, model_used: logicalId, model_name: model, model_badge: spec.name, gateway: provider, gateway_name: spec.name, provider_status: 'success', status: 'success', mode: 'own_key', failover_count: history.length, failover_history: history, next_model: ranked.find(m => !tried.includes(m)) || null, tried_models: tried, total_latency_ms: Math.round(Number(process.hrtime.bigint() - overall) / 1_000_000 * 100) / 100 };
      }
      history.push({ model: logicalId, status_code: status, latency_ms: latency, reason: errText(data, status) });
    } catch (e: any) {
      history.push({ model: logicalId, reason: String(e?.message || e) });
    }
  }
  const last = history[history.length - 1] || {};
  const ownKeyMessage = last.status_code
    ? plainKeyError(spec.name, last.status_code, sanitizeKeyText(String(last.reason || ''), apiKey))
    : `${spec.name} did not return an answer. ${sanitizeKeyText(String(last.reason || ''), apiKey)} Check the key and provider in Settings, then try again.`.trim();
  return { response: ownKeyMessage, model_used: `ownkey/${provider}`, model_name: spec.name, model_badge: spec.name, gateway: provider, gateway_name: spec.name, provider_status: 'exhausted', status: 'exhausted', mode: 'own_key', failover_count: history.length, failover_history: history, next_model: null, tried_models: [...exclude, ...history.map(h => h.model)], total_latency_ms: Math.round(Number(process.hrtime.bigint() - overall) / 1_000_000 * 100) / 100 };
}

async function executeOrchestratedChatOnce(opts: {
  messages: ChatTurn[]; intent?: string; excludeModels?: string[];
  apiKeyOverride?: string; provider?: string; systemPrompt?: string; temperature?: number; modelPreference?: string;
}): Promise<OrchestratorResult> {
  const overall = process.hrtime.bigint();
  const messages = withIdentity(opts.messages, opts.systemPrompt);
  const temperature = opts.temperature ?? 0.7;
  const exclude = opts.excludeModels || [];

  if ((opts.apiKeyOverride || '').trim()) {
    return callOwnKey(detectProviderFromKey(opts.apiKeyOverride, opts.provider), opts.apiKeyOverride!.trim(), messages, temperature, exclude);
  }

  const intent = opts.intent || 'general';
  const ranked = cascadeOrder(applyLearning(intent, rankedModelsForIntent(intent, exclude, opts.modelPreference || 'auto')));
  const history: any[] = [];
  let patienceUsed = false;
  for (let idx = 0; idx < ranked.length; idx++) {
    const logical = ranked[idx];
    const gw = gatewaySpec(logical.gateway);
    const start = process.hrtime.bigint();
    let ok = false, content = '', reason = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { status, data } = await postJson(gw.endpoint, { model: logical.upstreamModel, messages, temperature, max_tokens: 2048 }, gw.authHeader || {}, gw.timeoutMs);
        content = extractContent(data);
        if (status === 200 && content) { ok = true; break; }
        reason = errText(data, status);
      } catch (e: any) {
        reason = String(e?.message || e);
      }
      recordFailure(logical.id, reason);
      if (logical.gateway.startsWith('house_') && /^HTTP (401|402)\b/.test(reason)) { benchGateway(logical.gateway); break; }
      const ra = parseRetryAfter(reason);
      if (!patienceUsed && ra > 0 && ra <= PATIENCE_MAX_S && attempt === 0 && idx === ranked.length - 1) {
        patienceUsed = true;
        await sleep(Math.min(ra + 1, PATIENCE_MAX_S) * 1000);
        continue;
      }
      break;
    }
    const latency = Math.round(Number(process.hrtime.bigint() - start) / 1_000_000 * 100) / 100;
    recordGatewayAttempt(logical.gateway, ok);
    if (ok) {
      recordSuccess(logical.id);
      const tried = [...exclude, logical.id];
      const remaining = rankedModelsForIntent(intent, tried);
      return { response: content, model_used: logical.id, model_name: logical.name, model_badge: logical.badge, gateway: logical.gateway, gateway_name: gw.name, provider_family: logical.providerFamily, provider_status: 'success', status: 'success', mode: 'arkai_free', failover_count: history.length, failover_history: history, next_model: remaining[0]?.id || null, next_model_name: remaining[0]?.name || null, tried_models: tried, total_latency_ms: Math.round(Number(process.hrtime.bigint() - overall) / 1_000_000 * 100) / 100 };
    }
    history.push({ model: logical.id, gateway: logical.gateway, latency_ms: latency, reason });
  }
  return { response: busyResponse(history), model_used: 'none', model_name: 'All free models busy', model_badge: 'Failover Exhausted', gateway: 'none', gateway_name: '-', provider_status: 'exhausted', status: 'exhausted', mode: 'arkai_free', failover_count: history.length, failover_history: history, next_model: null, tried_models: [...exclude, ...history.map(h => h.model)], total_latency_ms: Math.round(Number(process.hrtime.bigint() - overall) / 1_000_000 * 100) / 100 };
}

// ------------------------------------------------------------ streaming
export type StreamEvent = { type: string; [key: string]: unknown };
export interface ChatOptions {
  messages: ChatTurn[]; intent?: string; excludeModels?: string[];
  apiKeyOverride?: string; provider?: string; systemPrompt?: string; temperature?: number; modelPreference?: string;
}

function parseSseDelta(line: string): string {
  if (!line.startsWith('data:')) return '';
  const data = line.slice(5).trim();
  if (!data || data === '[DONE]') return '';
  try {
    const obj = JSON.parse(data);
    const ch = (obj.choices || [])[0];
    const delta = ch?.delta || ch?.message || {};
    return delta.content || '';
  } catch { return ''; }
}

async function* streamPostLines(url: string, payload: Record<string, unknown>, headers: Record<string, string>, timeoutMs: number): AsyncGenerator<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload), signal: ctrl.signal });
    if (!resp.ok || !resp.body) {
      const body = await resp.text().catch(() => '');
      throw new Error(`HTTP ${resp.status} ${body.slice(0, 160)}`);
    }
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) yield line;
      }
    }
    if (buffer.trim()) yield buffer.trim();
  } finally { clearTimeout(timer); }
}

async function* streamGatewayDeltas(logical: LogicalModel, messages: ChatTurn[], temperature: number): AsyncGenerator<string> {
  const gw = gatewaySpec(logical.gateway);
  let any = false;
  for await (const line of streamPostLines(gw.endpoint, { model: logical.upstreamModel, messages, temperature, stream: true, max_tokens: 2048 }, gw.authHeader || {}, gw.timeoutMs + 60000)) {
    const d = parseSseDelta(line);
    if (d) { any = true; yield d; }
  }
  if (!any) throw new Error('Empty stream from model');
}



async function* executeOrchestratedChatStreamOnce(opts: ChatOptions): AsyncGenerator<StreamEvent> {
  const started = Date.now();
  const exclude = opts.excludeModels || [];
  const messages = withIdentity(opts.messages, opts.systemPrompt);
  const temperature = opts.temperature ?? 0.7;
  const done = (r: Record<string, unknown>): StreamEvent => ({ ...r, type: 'done', total_latency_ms: Date.now() - started });

  if ((opts.apiKeyOverride || '').trim()) {
    const provider = detectProviderFromKey(opts.apiKeyOverride, opts.provider);
    const spec = OWN_KEY_PROVIDERS[provider];
    if (provider === 'claude') {
      const result: any = await executeOrchestratedChat(opts);
      yield { type: 'meta', model_used: result.model_used, model_name: result.model_name, model_badge: result.model_badge, gateway: provider, gateway_name: spec.name, mode: 'own_key' };
      if (result.response) yield { type: 'delta', content: result.response };
      yield done({ ...result });
      return;
    }
    const headers = { Authorization: `Bearer ${opts.apiKeyOverride!.trim()}` };
    const history: Array<Record<string, unknown>> = [];
    for (const model of spec.models) {
      const logicalId = `ownkey/${provider}/${model}`;
      if (exclude.includes(logicalId) || exclude.includes(model)) continue;
      let collected = '';
      try {
        const gen = streamPostLines(spec.endpoint, { model, messages, temperature, stream: true }, headers, 120000);
        // pull until first delta so meta is only announced for a model that answers
        let firstDelta = '';
        let pending: string[] = [];
        for await (const line of gen) {
          const d = parseSseDelta(line);
          if (d) { firstDelta = d; break; }
        }
        if (!firstDelta) throw new Error('Empty stream');
        yield { type: 'meta', model_used: logicalId, model_name: model, model_badge: spec.name, gateway: provider, gateway_name: spec.name, mode: 'own_key' };
        collected += firstDelta;
        yield { type: 'delta', content: firstDelta };
        for await (const line of gen) {
          const d = parseSseDelta(line);
          if (d) { collected += d; yield { type: 'delta', content: d }; }
        }
        void pending;
      } catch (e) {
        if (!collected) { history.push({ model: logicalId, reason: String(e) }); continue; }
      }
      const ranked = spec.models.map(m => `ownkey/${provider}/${m}`);
      const tried = [...exclude, logicalId];
      const remaining = ranked.filter(m => !tried.includes(m));
      yield done({ response: collected, model_used: logicalId, model_name: model, model_badge: spec.name, gateway: provider, gateway_name: spec.name, provider_status: 'success', status: 'success', mode: 'own_key', failover_count: history.length, failover_history: history, next_model: remaining[0] || null, tried_models: tried });
      return;
    }
    yield done({ response: "Your API key's provider did not return an answer. Check the key and provider in Settings, then try again.", model_used: `ownkey/${provider}`, model_name: spec.name, model_badge: spec.name, gateway: provider, gateway_name: spec.name, provider_status: 'exhausted', status: 'exhausted', mode: 'own_key', failover_count: history.length, failover_history: history, next_model: null, tried_models: exclude });
    return;
  }

  const intent = opts.intent || 'general';
  const ranked = cascadeOrder(applyLearning(intent, rankedModelsForIntent(intent, exclude, opts.modelPreference || 'auto')));
  const failover: Array<Record<string, unknown>> = [];
  let patienceUsed = false;
  for (let idx = 0; idx < ranked.length; idx++) {
    const logical = ranked[idx];
    const state = { collected: '' };
    const attemptOnce = async function* (): AsyncGenerator<StreamEvent> {
      const gen = streamGatewayDeltas(logical, messages, temperature);
      const timedNext = (ms: number) => Promise.race([
        gen.next(),
        sleep(ms).then(() => { throw new Error('__deadline__'); }),
      ]);
      let first: IteratorResult<string>;
      try {
        first = await timedNext(FIRST_TOKEN_MS);
      } catch (e) {
        try { await gen.return(undefined as any); } catch { /* noop */ }
        // Preserve the real failure (HTTP 402/429/...) so the cascade-retry
        // policy and failover history see the truth, not a fake deadline.
        if (String(e).includes('__deadline__')) throw new Error(`No first token within ${FIRST_TOKEN_MS / 1000}s`);
        throw e;
      }
      if (first.done || !first.value) throw new Error('Empty stream');
      yield { type: 'meta', model_used: logical.id, model_name: logical.name, model_badge: logical.badge, gateway: logical.gateway, gateway_name: gatewaySpec(logical.gateway).name, provider_family: logical.providerFamily, mode: 'arkai_free' };
      state.collected += first.value;
      yield { type: 'delta', content: first.value };
      for (;;) {
        let step: IteratorResult<string>;
        try {
          step = await timedNext(IDLE_MS);
        } catch {
          break; // stalled mid-answer: keep what we have
        }
        if (step.done) break;
        state.collected += step.value;
        yield { type: 'delta', content: step.value };
      }
    };
    try {
      yield* attemptOnce();
      recordSuccess(logical.id);
    } catch (e) {
      if (state.collected) {
        recordSuccess(logical.id);
      } else {
        recordFailure(logical.id, String(e));
        if (logical.gateway.startsWith('house_') && /HTTP (401|402)\b/.test(String(e))) benchGateway(logical.gateway);
        const ra = parseRetryAfter(String(e));
        if (!patienceUsed && ra > 0 && ra <= PATIENCE_MAX_S && idx === ranked.length - 1) {
          patienceUsed = true;
          const waitS = Math.min(ra + 1, PATIENCE_MAX_S);
          yield { type: 'status', message: `Free models are busy - retrying in ${Math.floor(waitS)}s...` };
          await sleep(waitS * 1000);
          try { yield* attemptOnce(); if (state.collected) recordSuccess(logical.id); } catch { /* keep whatever arrived */ }
          if (!state.collected) { failover.push({ model: logical.id, gateway: logical.gateway, reason: String(e) }); continue; }
        } else {
          failover.push({ model: logical.id, gateway: logical.gateway, reason: String(e) });
          continue;
        }
      }
    }
    const tried = [...exclude, logical.id];
    const remaining = rankedModelsForIntent(intent, tried);
    yield done({ response: state.collected, model_used: logical.id, model_name: logical.name, model_badge: logical.badge, gateway: logical.gateway, gateway_name: gatewaySpec(logical.gateway).name, provider_family: logical.providerFamily, provider_status: 'success', status: 'success', mode: 'arkai_free', failover_count: failover.length, failover_history: failover, next_model: remaining[0]?.id || null, next_model_name: remaining[0]?.name || null, tried_models: tried });
    return;
  }
  yield done({ response: busyResponse(failover), model_used: 'none', model_name: 'All free models busy', model_badge: 'Failover Exhausted', gateway: 'none', gateway_name: '-', provider_status: 'exhausted', status: 'exhausted', mode: 'arkai_free', failover_count: failover.length, failover_history: failover, next_model: null, tried_models: [...exclude, ...failover.map((h: any) => h.model)] });
}

// ------------------------------------------------- cascade retry (<5/100 busy)
// A busy message is only allowed after the FULL cascade fails AND one
// bounded second cascade (short backoff honouring retry_after, cap 12s)
// also fails. Permanent failures (401/402/unavailable) are not retried.
const PERMANENT_RE = /HTTP (401|402|404)\b|model_unavailable|currently unavailable/i;

export function cascadeRetryWaitS(failoverHistory: any[]): number {
  if (!failoverHistory?.length) return 0;
  const reasons = failoverHistory.map(h => String(h?.reason || ''));
  if (reasons.every(r => PERMANENT_RE.test(r))) return 0;
  const waits = reasons.map(parseRetryAfter).filter(w => w > 0 && w <= PATIENCE_MAX_S);
  if (waits.length) return Math.min(Math.min(...waits) + 1, PATIENCE_MAX_S);
  if (reasons.every(r => /HTTP 429\b/.test(r) || PERMANENT_RE.test(r))) return 0;
  return 1.5;
}

export async function executeOrchestratedChat(opts: {
  messages: ChatTurn[]; intent?: string; excludeModels?: string[];
  apiKeyOverride?: string; provider?: string; systemPrompt?: string; temperature?: number; modelPreference?: string;
}): Promise<OrchestratorResult & { cascade_retries?: number }> {
  const result: any = await executeOrchestratedChatOnce(opts);
  if (result.status === 'exhausted' && !(opts.apiKeyOverride || '').trim()) {
    const waitS = cascadeRetryWaitS(result.failover_history || []);
    if (waitS > 0) {
      await sleep(waitS * 1000);
      const retry: any = await executeOrchestratedChatOnce(opts);
      retry.cascade_retries = 1;
      retry.failover_history = [...(result.failover_history || []), ...(retry.failover_history || [])];
      retry.failover_count = retry.failover_history.length;
      if (retry.status === 'exhausted') {
        retry.response = busyResponse(retry.failover_history);
        retry.tried_models = [...(opts.excludeModels || []), ...retry.failover_history.map((h: any) => h.model)];
      }
      if (!(opts.apiKeyOverride || '').trim()) {
        recordRequestOutcome(retry.status === 'success', retry.status === 'success' ? retry.gateway : '');
      }
      return retry;
    }
  }
  result.cascade_retries = 0;
  if (!(opts.apiKeyOverride || '').trim()) {
    recordRequestOutcome(result.status === 'success', result.status === 'success' ? result.gateway : '');
  }
  return result;
}

export async function* executeOrchestratedChatStream(opts: ChatOptions): AsyncGenerator<StreamEvent> {
  for await (const event of executeOrchestratedChatStreamOnce(opts)) {
    if (event.type === 'done' && event.status === 'success' && !(opts.apiKeyOverride || '').trim()) {
      recordRequestOutcome(true, String(event.gateway || ''));
      yield event;
      return;
    }
    if (event.type === 'done' && event.status === 'exhausted' && !(opts.apiKeyOverride || '').trim()) {
      const waitS = cascadeRetryWaitS((event.failover_history as any[]) || []);
      if (waitS > 0) {
        yield { type: 'status', message: 'Models are busy - retrying automatically...' };
        await sleep(waitS * 1000);
        const firstHistory = (event.failover_history as any[]) || [];
        for await (const retryEvent of executeOrchestratedChatStreamOnce(opts)) {
          if (retryEvent.type === 'done') {
            const merged = [...firstHistory, ...((retryEvent.failover_history as any[]) || [])];
            const out: any = { ...retryEvent, cascade_retries: 1, failover_history: merged, failover_count: merged.length };
            if (out.status === 'exhausted') {
              out.response = busyResponse(merged);
              out.tried_models = [...(opts.excludeModels || []), ...merged.map((h: any) => h.model)];
            }
            if (!(opts.apiKeyOverride || '').trim()) {
              recordRequestOutcome(out.status === 'success', out.status === 'success' ? String(out.gateway || '') : '');
            }
            yield out;
          } else yield retryEvent;
        }
        return;
      }
      if (!(opts.apiKeyOverride || '').trim()) recordRequestOutcome(false);
    }
    yield event;
  }
}
