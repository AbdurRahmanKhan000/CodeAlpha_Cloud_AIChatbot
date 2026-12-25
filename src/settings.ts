/**
 * arkAI v6 Settings model + pure helpers (migration, import validation,
 * export formatting, provider detection). Kept framework-free so every
 * rule is unit-testable without a browser.
 */

export type ThemePreference = 'system' | 'light' | 'dark';
export type ModelPreference = 'auto' | 'fast' | 'reasoning' | 'coding' | 'creative';
export type ProviderId =
  | 'auto' | 'gemini' | 'openai' | 'claude' | 'grok' | 'deepseek'
  | 'meta' | 'qwen' | 'openrouter' | 'huggingface';

export interface UserSettings {
  mode: 'arkai' | 'ownkey';
  provider: ProviderId;
  apiKey: string;
  systemPromptPreset: 'concise' | 'developer' | 'support' | 'custom';
  customPrompt: string;
  temperature: number;
  responseDepth: 'detailed' | 'concise';
  allowServerKeyFallback: boolean;
  // v6 additions
  modelPreference: ModelPreference;
  enterToSend: boolean;
  autoScroll: boolean;
  themePreference: ThemePreference;
}

export const SYSTEM_PRESETS: Record<string, string> = {
  developer: 'You are arkAI, an ultra-capable, professional, and intelligent commercial AI assistant. Always present yourself as arkAI; never claim to be Nemotron, ChatGPT, Gemini, Claude, Llama, or any other model or company. Provide rich, thorough, and highly articulate answers. When generating code, always provide complete, production-grade files with clean styling, responsive layout, and step-by-step instructions. Never give truncated or overly brief responses.',
  concise: 'You are arkAI, an ultra-capable commercial AI assistant. Always present yourself as arkAI; never claim to be another model or company. Keep responses direct, structured, articulate, and to the point. Format code snippets with markdown syntax.',
  support: 'You are arkAI Enterprise Customer Support. Always present yourself as arkAI; never claim to be another model or company. Be courteous, empathetic, structured, and guide the user through operational troubleshooting.',
};

export const DEFAULT_SETTINGS: UserSettings = {
  mode: 'arkai',
  provider: 'auto',
  apiKey: '',
  systemPromptPreset: 'developer',
  customPrompt: SYSTEM_PRESETS.developer,
  temperature: 0.7,
  responseDepth: 'detailed',
  allowServerKeyFallback: true,
  modelPreference: 'auto',
  enterToSend: true,
  autoScroll: true,
  themePreference: 'dark',
};

export const STORAGE_KEYS = {
  sessions: 'arkai_sessions_v6',
  settings: 'arkai_settings_v6',
  theme: 'arkai_theme_v6',
  drafts: 'arkai_drafts_v6',
} as const;

export const LEGACY_STORAGE_KEYS = {
  sessions: 'arkai_sessions_v5',
  settings: 'arkai_settings_v5',
  theme: 'arkai_theme_v5',
} as const;

const PROVIDERS: ProviderId[] = ['auto', 'gemini', 'openai', 'claude', 'grok', 'deepseek', 'meta', 'qwen', 'openrouter', 'huggingface'];
const MODEL_PREFS: ModelPreference[] = ['auto', 'fast', 'reasoning', 'coding', 'creative'];

/** Merge any saved (v5 or v6) settings object over defaults, validating
 * every field so a corrupt/old value can never break the UI. The API key
 * and chats are preserved exactly as saved. */
export function migrateSettings(raw: unknown, legacyTheme?: string | null): UserSettings {
  const out: UserSettings = { ...DEFAULT_SETTINGS };
  if (legacyTheme === 'light' || legacyTheme === 'dark' || legacyTheme === 'system') {
    out.themePreference = legacyTheme;
  }
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  if (r.mode === 'arkai' || r.mode === 'ownkey') out.mode = r.mode;
  if (typeof r.provider === 'string' && PROVIDERS.includes(r.provider as ProviderId)) out.provider = r.provider as ProviderId;
  if (typeof r.apiKey === 'string') out.apiKey = r.apiKey;
  if (['concise', 'developer', 'support', 'custom'].includes(String(r.systemPromptPreset))) {
    out.systemPromptPreset = r.systemPromptPreset as UserSettings['systemPromptPreset'];
  }
  if (typeof r.customPrompt === 'string' && r.customPrompt.trim()) out.customPrompt = r.customPrompt;
  if (typeof r.temperature === 'number' && Number.isFinite(r.temperature)) {
    out.temperature = Math.min(1, Math.max(0, r.temperature));
  }
  if (r.responseDepth === 'detailed' || r.responseDepth === 'concise') out.responseDepth = r.responseDepth;
  if (typeof r.allowServerKeyFallback === 'boolean') out.allowServerKeyFallback = r.allowServerKeyFallback;
  if (typeof r.modelPreference === 'string' && MODEL_PREFS.includes(r.modelPreference as ModelPreference)) {
    out.modelPreference = r.modelPreference as ModelPreference;
  }
  if (typeof r.enterToSend === 'boolean') out.enterToSend = r.enterToSend;
  if (typeof r.autoScroll === 'boolean') out.autoScroll = r.autoScroll;
  if (r.themePreference === 'system' || r.themePreference === 'light' || r.themePreference === 'dark') {
    out.themePreference = r.themePreference;
  }
  return out;
}

export function resolveTheme(pref: ThemePreference, systemPrefersDark: boolean): 'dark' | 'light' {
  if (pref === 'system') return systemPrefersDark ? 'dark' : 'light';
  return pref;
}

/** Client-side provider guess from key shape (server re-detects too). */
export function detectProviderClient(key: string): ProviderId {
  const k = (key || '').trim();
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('sk-ant-')) return 'claude';
  if (k.startsWith('xai-')) return 'grok';
  if (k.startsWith('gsk_')) return 'meta';
  if (k.startsWith('AIza')) return 'gemini';
  if (k.startsWith('hf_')) return 'huggingface';
  if (k.startsWith('sk-')) return 'openai';
  return 'auto';
}

export const PROVIDER_OPTIONS: Array<{ id: ProviderId; label: string; hint: string }> = [
  { id: 'auto', label: 'Auto-detect from key (recommended)', hint: 'arkAI reads the key prefix' },
  { id: 'openai', label: 'OpenAI', hint: 'sk-…' },
  { id: 'claude', label: 'Anthropic Claude', hint: 'sk-ant-…' },
  { id: 'gemini', label: 'Google Gemini', hint: 'AIza…' },
  { id: 'grok', label: 'xAI Grok', hint: 'xai-…' },
  { id: 'deepseek', label: 'DeepSeek', hint: 'choose manually' },
  { id: 'meta', label: 'Groq (Llama models)', hint: 'gsk_…' },
  { id: 'qwen', label: 'Alibaba Qwen', hint: 'choose manually' },
  { id: 'openrouter', label: 'OpenRouter', hint: 'sk-or-…' },
  { id: 'huggingface', label: 'Hugging Face', hint: 'hf_… (needs Inference Providers credit)' },
];

export interface ImportedConversation {
  id: string;
  title: string;
  createdAt: number;
  messages: Array<Record<string, unknown> & { id: string; role: 'user' | 'assistant'; content: string; timestamp: string }>;
}

/** Validate an imported chats file. Accepts arkAI export shapes:
 * { conversations: [...] }, a bare array, or a single conversation.
 * Returns clean conversations or throws with a plain-words reason. */
export function validateImport(data: unknown): ImportedConversation[] {
  let list: unknown[] = [];
  if (Array.isArray(data)) list = data;
  else if (data && typeof data === 'object' && Array.isArray((data as any).conversations)) list = (data as any).conversations;
  else if (data && typeof data === 'object' && Array.isArray((data as any).messages)) list = [data];
  else throw new Error('This file is not an arkAI chats export. Export chats from Settings, then import that JSON file.');

  const out: ImportedConversation[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    if (!Array.isArray(c.messages)) continue;
    const messages = (c.messages as unknown[])
      .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object')
      .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .map((m, i) => ({
        ...m,
        id: typeof m.id === 'string' && m.id ? m.id : `imported-msg-${Date.now()}-${i}`,
        role: m.role as 'user' | 'assistant',
        content: String(m.content),
        timestamp: typeof m.timestamp === 'string' ? m.timestamp : '',
        isStreaming: false,
      }));
    if (!messages.length) continue;
    out.push({
      id: `conv_imported_${Date.now()}_${out.length}`,
      title: typeof c.title === 'string' && c.title.trim() ? c.title.slice(0, 120) : 'Imported conversation',
      createdAt: typeof c.createdAt === 'number' ? c.createdAt : Date.now(),
      messages,
    });
  }
  if (!out.length) throw new Error('No valid conversations were found in that file. Nothing was imported.');
  return out;
}

export function exportAllMarkdown(conversations: Array<{ title: string; messages: Array<{ role: string; content: string; timestamp?: string }> }>): string {
  const parts = [`# arkAI chats export`, `Exported on ${new Date().toLocaleString()}`, ''];
  for (const c of conversations) {
    parts.push(`## ${c.title}`, '');
    for (const m of c.messages) {
      parts.push(`### ${m.role === 'user' ? 'User' : 'arkAI'}${m.timestamp ? ` (${m.timestamp})` : ''}`, m.content, '', '---', '');
    }
  }
  return parts.join('\n');
}

/** Drafts are stored per conversation so switching chats or refreshing
 * never loses typed text. */
export function parseDrafts(raw: string | null): Record<string, string> {
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string' && v) out[k] = v;
    return out;
  } catch {
    return {};
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Snapshot of an answer kept when Regenerate finds every other model busy.
 * The restored label fields must be exactly the model that produced the
 * kept text — never the model that was merely attempted (owner screenshot
 * 2026-12-25: Nemotron text labelled GPT-OSS). */
export interface KeptAnswer {
  content: string; modelUsed?: string; modelName?: string; modelBadge?: string;
  gatewayName?: string; source?: string; intent?: string; triedModels?: string[];
  nextModel?: string | null; totalLatencyMs?: number;
}
export function restoreKeptAnswer<T extends KeptAnswer>(prev: T, notice: string): T & { isStreaming: boolean; notice: string } {
  return { ...prev, isStreaming: false, notice };
}
