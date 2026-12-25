import React, { useState, useEffect, useRef } from 'react';
import {
  MessageSquare,
  Plus,
  ArrowUp,
  Copy,
  Check,
  PanelLeftClose,
  PanelLeft,
  Sun,
  Moon,
  Trash2,
  ThumbsUp,
  ThumbsDown,
  Sparkles,
  Zap,
  Download,
  Settings as SettingsIcon,
  X,
  Edit2,
  ArrowLeft,
  Key,
  Cpu,
  Sliders,
  HelpCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  RefreshCw,
  FileText,
  FileType,
  Bot,
  ChevronDown,
  Square,
  ArrowDown,
  MoreHorizontal,
  AlertTriangle,
  Monitor,
  Palette,
  ShieldCheck,
  Info,
  User,
  Upload,
  WifiOff,
  Keyboard
} from 'lucide-react';
import { downloadAnswerPdf, downloadAnswerDocx } from './export.ts';
import MarkdownMessage from './Markdown.tsx';
import {
  UserSettings, SYSTEM_PRESETS, STORAGE_KEYS, LEGACY_STORAGE_KEYS, restoreKeptAnswer,
  migrateSettings, resolveTheme, detectProviderClient, PROVIDER_OPTIONS,
  validateImport, exportAllMarkdown, parseDrafts, formatBytes,
  ThemePreference, ModelPreference,
} from './settings.ts';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  source?: 'pattern' | 'local_pattern' | 'ai' | 'google-gemini' | 'diagnostic' | 'error';
  intent?: string;
  confidence?: number;
  latencyMicros?: number;
  latencyMs?: number;
  followUpSuggestions?: string[];
  timestamp: string;
  // Orchestration metadata (shown at the end of every AI reply)
  prompt?: string;
  modelUsed?: string;
  modelName?: string;
  modelBadge?: string;
  gatewayName?: string;
  routingTimeMs?: number;
  totalLatencyMs?: number;
  triedModels?: string[];
  nextModel?: string | null;
  isStreaming?: boolean;
  notice?: string;
}

interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  messages: ChatMessage[];
}


const STORAGE_KEY_SESSIONS = STORAGE_KEYS.sessions;
const STORAGE_KEY_SETTINGS = STORAGE_KEYS.settings;
const STORAGE_KEY_THEME = STORAGE_KEYS.theme;

function loadMigratedSettings(): UserSettings {
  try {
    const v6 = localStorage.getItem(STORAGE_KEYS.settings);
    if (v6) return migrateSettings(JSON.parse(v6), localStorage.getItem(STORAGE_KEYS.theme));
    const v5 = localStorage.getItem(LEGACY_STORAGE_KEYS.settings);
    // v5 -> v6 migration: chats, key, persona and theme are preserved.
    return migrateSettings(v5 ? JSON.parse(v5) : null, localStorage.getItem(LEGACY_STORAGE_KEYS.theme));
  } catch {
    return migrateSettings(null, null);
  }
}

function loadMigratedSessions(): Conversation[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.sessions) || localStorage.getItem(LEGACY_STORAGE_KEYS.sessions);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.map((c: any) => ({
        ...c,
        messages: Array.isArray(c.messages)
          ? c.messages.map((m: any) => ({ ...m, isStreaming: false }))
          : [],
      }));
    }
  } catch { /* fall through to fresh state */ }
  return null;
}

export default function App() {
  // Navigation View: 'chat' or 'settings'
  const [currentView, setCurrentView] = useState<'chat' | 'settings'>('chat');
  const [showKeyPassword, setShowKeyPassword] = useState(false);

  // Settings state (migrated from v5 without losing chats or keys)
  const [settings, setSettings] = useState<UserSettings>(loadMigratedSettings);
  const [systemDark, setSystemDark] = useState<boolean>(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const theme: 'dark' | 'light' = resolveTheme(settings.themePreference, systemDark);
  const setThemePreference = (pref: ThemePreference) =>
    setSettings(st => ({ ...st, themePreference: pref }));

  // Sidebar & Modal states
  const [sidebarOpen, setSidebarOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 768);


  // Conversations state (LocalStorage backed, v5 migrated)
  const [conversations, setConversations] = useState<Conversation[]>(() => {
    const migrated = loadMigratedSessions();
    if (migrated) return migrated;
    return [{ id: `conv_${Date.now()}`, title: 'New conversation', createdAt: Date.now(), messages: [] }];
  });

  const [activeConvId, setActiveConvId] = useState<string>(() => conversations[0]?.id || `conv_${Date.now()}`);
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [editedTitle, setEditedTitle] = useState('');

  // Chat inputs & interaction states
  const [inputQuery, setInputQuery] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedbackState, setFeedbackState] = useState<Record<string, 'up' | 'down'>>({});
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [downloadMenuId, setDownloadMenuId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [statusText] = useState('Fast API Online');
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [convMenuId, setConvMenuId] = useState<string | null>(null);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [settingsSection, setSettingsSection] = useState<'general' | 'models' | 'personalization' | 'appearance' | 'data' | 'about'>('general');
  const [isOnline, setIsOnline] = useState<boolean>(() => typeof navigator === 'undefined' ? true : navigator.onLine);
  const [toast, setToast] = useState<string | null>(null);
  const [testKeyState, setTestKeyState] = useState<{ busy: boolean; ok?: boolean; message?: string }>({ busy: false });
  const [statusInfo, setStatusInfo] = useState<any>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const draftsRef = useRef<Record<string, string>>(parseDrafts(localStorage.getItem(STORAGE_KEYS.drafts)));
  const importInputRef = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4200);
  };
  const abortRef = useRef<AbortController | null>(null);
  const stickRef = useRef(true);
  const scrollRef = useRef<HTMLDivElement>(null);

  const currentConv = conversations.find(c => c.id === activeConvId) || conversations[0];
  const messages = currentConv?.messages || [];

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Follow the operating-system theme when preference is "system"
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  // Offline / online awareness (banner + recovery toast)
  useEffect(() => {
    const goOnline = () => { setIsOnline(true); showToast('Back online. arkAI can answer again.'); };
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => { window.removeEventListener('online', goOnline); window.removeEventListener('offline', goOffline); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync theme to root class and localStorage
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_THEME, settings.themePreference);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      document.documentElement.setAttribute('data-theme', 'light');
    }
  }, [theme]);

  // Persist sessions to LocalStorage
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_SESSIONS, JSON.stringify(conversations));
  }, [conversations]);

  // Persist settings
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
  }, [settings]);

  // Auto-scroll message feed (only while the user is following the bottom)
  useEffect(() => {
    if (settings.autoScroll && stickRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [messages, isSending, settings.autoScroll]);

  const handleThreadScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
    stickRef.current = nearBottom;
    setShowScrollBtn(!nearBottom);
  };

  const scrollToBottom = () => {
    stickRef.current = true;
    setShowScrollBtn(false);
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  // Auto-resize textarea
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 160)}px`;
    }
  }, [inputQuery]);

  // Restore the saved draft whenever the active conversation changes
  useEffect(() => {
    setInputQuery(draftsRef.current[activeConvId] || '');
  }, [activeConvId]);

  const saveDraft = (convId: string, text: string) => {
    if (text) draftsRef.current[convId] = text;
    else delete draftsRef.current[convId];
    try { localStorage.setItem(STORAGE_KEYS.drafts, JSON.stringify(draftsRef.current)); } catch { /* storage full: draft stays in memory */ }
  };

  // Keyboard shortcuts: Ctrl/Cmd+K new chat, Ctrl/Cmd+, settings
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === 'k') { e.preventDefault(); startNewChat(); }
      if (e.key === ',') { e.preventDefault(); if (window.innerWidth < 768) setSidebarOpen(false); setCurrentView(v => v === 'settings' ? 'chat' : 'settings'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startNewChat = () => {
    setCurrentView('chat');
    const newId = `conv_${Date.now()}`;
    const newConv: Conversation = {
      id: newId,
      title: 'New conversation',
      createdAt: Date.now(),
      messages: []
    };
    setConversations(prev => [newConv, ...prev]);
    setActiveConvId(newId);
    if (textareaRef.current) {
      textareaRef.current.focus();
    }
  };

  const handleRenameChat = (convId: string, currentTitle: string) => {
    setEditingTitleId(convId);
    setEditedTitle(currentTitle);
  };

  const saveRenamedChat = (convId: string) => {
    const trimmed = editedTitle.trim();
    if (trimmed) {
      setConversations(prev =>
        prev.map(c => (c.id === convId ? { ...c, title: trimmed } : c))
      );
    }
    setEditingTitleId(null);
  };

  const handleDeleteChat = (convId: string, e?: React.MouseEvent) => {
    // Ask first: deletion is confirmed in a dialog, never instant.
    if (e) e.stopPropagation();
    setConvMenuId(null);
    setPendingDeleteId(convId);
  };

  const performDeleteChat = (convId: string) => {
    setPendingDeleteId(null);
    setConversations(prev => {
      const filtered = prev.filter(c => c.id !== convId);
      if (filtered.length === 0) {
        const freshId = `conv_${Date.now()}`;
        setActiveConvId(freshId);
        return [{ id: freshId, title: 'New conversation', createdAt: Date.now(), messages: [] }];
      }
      if (activeConvId === convId) {
        setActiveConvId(filtered[0].id);
      }
      return filtered;
    });
  };

  const handleDownloadChat = (format: 'json' | 'txt') => {
    if (!currentConv || currentConv.messages.length === 0) {
      alert('Current conversation is empty.');
      return;
    }

    let fileContent = '';
    let fileName = `arkAI_${currentConv.title.replace(/[^a-zA-Z0-9_-]/g, '_')}_${Date.now()}`;
    let mimeType = 'text/plain';

    if (format === 'json') {
      fileContent = JSON.stringify(currentConv, null, 2);
      fileName += '.json';
      mimeType = 'application/json';
    } else {
      fileContent = `# ${currentConv.title}\nExported on ${new Date().toLocaleString()}\n\n`;
      currentConv.messages.forEach(m => {
        fileContent += `### ${m.role === 'user' ? 'User' : 'arkAI'} (${m.timestamp})\n${m.content}\n\n---\n\n`;
      });
      fileName += '.md';
    }

    const blob = new Blob([fileContent], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Patch one message inside one conversation
  const patchMessage = (convId: string, msgId: string, patch: Partial<ChatMessage> | ((m: ChatMessage) => Partial<ChatMessage>)) => {
    setConversations(prev => prev.map(c => c.id === convId ? {
      ...c,
      messages: c.messages.map(m => m.id === msgId ? { ...m, ...(typeof patch === 'function' ? (patch as any)(m) : patch) } : m)
    } : c));
  };

  // Stream an SSE chat/regenerate response into a placeholder message.
  // Resolves with the final 'done' event payload.
  const streamIntoMessage = async (convId: string, msgId: string, url: string, body: Record<string, unknown>): Promise<any> => {
    const controller = new AbortController();
    abortRef.current = controller;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, stream: true }),
      signal: controller.signal,
    });
    if (!res.ok || !res.body) throw new Error(`HTTP error ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let doneData: any = null;
    const handleEvent = (raw: string) => {
      const line = raw.trim();
      if (!line.startsWith('data:')) return;
      try {
        const ev = JSON.parse(line.slice(5));
        if (ev.type === 'delta' && ev.content) {
          patchMessage(convId, msgId, (m) => ({ content: m.content + ev.content }));
        } else if (ev.type === 'status' && ev.message) {
          patchMessage(convId, msgId, { notice: String(ev.message) });
        } else if (ev.type === 'meta') {
          patchMessage(convId, msgId, {
            modelUsed: ev.model_used, modelName: ev.model_name, modelBadge: ev.model_badge,
            gatewayName: ev.gateway_name, source: ev.source || 'ai',
          });
        } else if (ev.type === 'done') {
          doneData = ev;
        }
      } catch { /* partial line, wait for more */ }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        handleEvent(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 2);
      }
    }
    if (buffer.trim()) handleEvent(buffer);
    return doneData;
  };

  const stopStreaming = () => {
    abortRef.current?.abort();
  };

  const finalizeStreamedMessage = (convId: string, msgId: string, data: any, fallbackPrompt: string) => {
    patchMessage(convId, msgId, (m) => ({
      content: data?.response || m.content,
      isStreaming: false,
      notice: undefined,
      source: data?.source || 'ai',
      intent: data?.prompt_type ?? data?.intent ?? m.intent,
      confidence: data?.confidence ?? m.confidence,
      latencyMs: data?.latency_ms ?? data?.total_latency_ms,
      latencyMicros: data?.latency_micros,
      followUpSuggestions: data?.follow_up_suggestions,
      // Label must match the text: take it from the done payload only when
      // that payload carries the response; otherwise the meta label that
      // accompanied the streamed deltas stays.
      modelUsed: data?.response ? (data?.model_used || m.modelUsed) : m.modelUsed,
      modelName: data?.response ? (data?.model_name || m.modelName) : m.modelName,
      modelBadge: data?.response ? (data?.model_badge || m.modelBadge) : m.modelBadge,
      gatewayName: data?.response ? (data?.gateway_name || m.gatewayName) : m.gatewayName,
      routingTimeMs: data?.routing_time_ms,
      totalLatencyMs: data?.total_latency_ms,
      triedModels: data?.tried_models || m.triedModels,
      nextModel: data?.next_model ?? null,
      prompt: m.prompt || fallbackPrompt,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    }));
  };

  const handleSendMessage = async (textToSend?: string) => {
    const query = (textToSend || inputQuery).trim();
    if (!query || isSending) return;
    if (!isOnline) {
      showToast('You are offline. Your draft is saved - send it when the connection returns.');
      return;
    }

    setInputQuery('');
    saveDraft(activeConvId, '');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    stickRef.current = true;

    const convId = activeConvId;
    const userMessage: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: query,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    const assistantId = `assistant-${Date.now()}`;
    const placeholder: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      isStreaming: true,
      prompt: query,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    setConversations(prev =>
      prev.map(c => {
        if (c.id === convId) {
          const newTitle = c.messages.length === 0 ? (query.slice(0, 32) + (query.length > 32 ? '...' : '')) : c.title;
          return { ...c, title: newTitle, messages: [...c.messages, userMessage, placeholder] };
        }
        return c;
      })
    );

    setIsSending(true);
    setStreamingId(assistantId);
    try {
      const data = await streamIntoMessage(convId, assistantId, '/api/chat', {
        message: query,
        session_id: convId,
        provider: settings.mode === 'ownkey' && settings.provider !== 'auto' ? settings.provider : undefined,
        system_prompt: settings.customPrompt,
        api_key_override: settings.mode === 'ownkey' ? (settings.apiKey || undefined) : undefined,
        temperature: settings.temperature,
        model_preference: settings.modelPreference,
        history: messages.slice(-6).map(m => ({
          role: m.role === 'user' ? 'user' : 'model',
          content: m.content
        }))
      });
      finalizeStreamedMessage(convId, assistantId, data, query);
    } catch (err: any) {
      const aborted = err?.name === 'AbortError';
      patchMessage(convId, assistantId, (m) => ({
        isStreaming: false,
        content: m.content
          ? (aborted ? m.content : m.content)
          : aborted
            ? '_Generation stopped._'
            : `I could not reach the AI models just now (${err.message || 'connection error'}). Your question is saved below - press Retry, or check your connection and try again.`,
        source: aborted ? m.source : 'error',
        notice: aborted ? undefined : 'Retry is available under this message. Your prompt was not lost.',
      }));
    } finally {
      setIsSending(false);
      setStreamingId(null);
      abortRef.current = null;
    }
  };

  // Retry a failed answer in place (prompt preserved, no duplicate user msg)
  const handleRetryFailed = async (msg: ChatMessage) => {
    const query = (msg.prompt || '').trim();
    if (!query || streamingId) return;
    if (!isOnline) { showToast('You are offline. Retry when the connection returns.'); return; }
    setStreamingId(msg.id);
    setIsSending(true);
    patchMessage(activeConvId, msg.id, { content: '', isStreaming: true, notice: undefined, source: 'ai' });
    try {
      const data = await streamIntoMessage(activeConvId, msg.id, '/api/chat', {
        message: query,
        provider: settings.mode === 'ownkey' && settings.provider !== 'auto' ? settings.provider : undefined,
        system_prompt: settings.customPrompt,
        api_key_override: settings.mode === 'ownkey' ? (settings.apiKey || undefined) : undefined,
        temperature: settings.temperature,
        model_preference: settings.modelPreference,
        history: messages.filter(m => m.id !== msg.id).slice(-6).map(m => ({
          role: m.role === 'user' ? 'user' : 'model', content: m.content,
        })),
      });
      finalizeStreamedMessage(activeConvId, msg.id, data, query);
    } catch (err: any) {
      patchMessage(activeConvId, msg.id, {
        isStreaming: false, source: 'error',
        content: `Still could not reach the AI models (${err.message || 'connection error'}). Your question is saved - press Retry again in a moment.`,
        notice: 'Retry is available under this message. Your prompt was not lost.',
      });
    } finally {
      setIsSending(false);
      setStreamingId(null);
      abortRef.current = null;
    }
  };

  // Anonymous aggregate learning: only (intent, model, event) counters are
  // sent - never prompts or answers. The server uses them to re-rank models.
  const sendFeedback = (msg: ChatMessage, event: 'up' | 'down' | 'regen') => {
    if (!msg.modelUsed || msg.modelUsed === 'none' || msg.modelUsed === 'arkai/local-pattern-engine') return;
    fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model_used: msg.modelUsed, event, intent: msg.intent }),
    }).catch(() => { /* learning is best-effort */ });
  };

  // Regenerate: same prompt, answered by the NEXT best model (never a repeat)
  const handleRegenerate = async (msg: ChatMessage) => {
    const query = (msg.prompt || '').trim();
    if (!query || regeneratingId || streamingId) return;
    // Snapshot the current answer: if every other model is busy, the user
    // keeps this answer instead of losing it to a "busy" message.
    const prev = {
      content: msg.content, modelUsed: msg.modelUsed, modelName: msg.modelName,
      modelBadge: msg.modelBadge, gatewayName: msg.gatewayName, source: msg.source,
      intent: msg.intent, triedModels: msg.triedModels, nextModel: msg.nextModel,
      totalLatencyMs: msg.totalLatencyMs,
    };
    sendFeedback(msg, 'regen');
    setRegeneratingId(msg.id);
    setStreamingId(msg.id);
    stickRef.current = true;
    patchMessage(activeConvId, msg.id, { content: '', isStreaming: true, notice: undefined });
    try {
      const data = await streamIntoMessage(activeConvId, msg.id, '/api/regenerate', {
        message: query,
        current_model: msg.modelUsed,
        tried_models: msg.triedModels || (msg.modelUsed ? [msg.modelUsed] : []),
        provider: settings.mode === 'ownkey' && settings.provider !== 'auto' ? settings.provider : undefined,
        system_prompt: settings.customPrompt,
        api_key_override: settings.mode === 'ownkey' ? (settings.apiKey || undefined) : undefined,
        temperature: settings.temperature,
        model_preference: settings.modelPreference,
        history: messages.slice(-6).map(m => ({
          role: m.role === 'user' ? 'user' : 'model',
          content: m.content
        }))
      });
      if (!data || data.status === 'exhausted') {
        patchMessage(activeConvId, msg.id, restoreKeptAnswer(prev,
          'Other models are busy right now, so your previous answer was kept. Try Regenerate again in a moment.'));
      } else {
        finalizeStreamedMessage(activeConvId, msg.id, data, query);
      }
    } catch (err: any) {
      const aborted = err?.name === 'AbortError';
      patchMessage(activeConvId, msg.id, (m) => (m.content
        ? { isStreaming: false, content: m.content }
        : {
            ...prev, isStreaming: false,
            notice: aborted ? undefined : 'Regenerate could not reach another model, so your previous answer was kept.',
          }));
    } finally {
      setRegeneratingId(null);
      setStreamingId(null);
      abortRef.current = null;
    }
  };

  // Download a single AI reply as branded PDF or Word
  const handleDownloadAnswer = async (msg: ChatMessage, format: 'pdf' | 'docx') => {
    setDownloadingId(msg.id);
    setDownloadMenuId(null);
    try {
      const meta = {
        question: msg.prompt || 'arkAI response',
        answer: msg.content,
        modelName: msg.modelName || msg.modelUsed || 'arkAI Orchestrated Model',
        modelId: msg.modelUsed,
        gatewayName: msg.gatewayName,
        generatedAt: new Date(),
      };
      if (format === 'pdf') await downloadAnswerPdf(meta); else await downloadAnswerDocx(meta);
    } catch (err) {
      console.warn('Download failed', err);
    } finally {
      setDownloadingId(null);
    }
  };

  const copyText = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const clearAllData = () => setShowClearConfirm(true);

  const performClearAll = () => {
    setShowClearConfirm(false);
    for (const k of [...Object.values(STORAGE_KEYS), ...Object.values(LEGACY_STORAGE_KEYS)]) {
      localStorage.removeItem(k);
    }
    draftsRef.current = {};
    const freshId = `conv_${Date.now()}`;
    setConversations([{ id: freshId, title: 'New conversation', createdAt: Date.now(), messages: [] }]);
    setActiveConvId(freshId);
    setSettings(migrateSettings(null, null));
    setInputQuery('');
    setCurrentView('chat');
    showToast('All conversations, settings and drafts were cleared from this browser.');
  };

  const downloadTextFile = (content: string, fileName: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleExportAll = (format: 'json' | 'md') => {
    if (format === 'json') {
      downloadTextFile(JSON.stringify({ app: 'arkAI', version: '6.0.1', exportedAt: new Date().toISOString(), conversations }, null, 2),
        `arkAI_all_chats_${Date.now()}.json`, 'application/json');
    } else {
      downloadTextFile(exportAllMarkdown(conversations), `arkAI_all_chats_${Date.now()}.md`, 'text/markdown');
    }
    showToast('All chats exported. Keep the file somewhere safe - it contains your conversations.');
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const imported = validateImport(JSON.parse(text));
      setConversations(prev => [...imported, ...prev]);
      setActiveConvId(imported[0].id);
      setCurrentView('chat');
      showToast(`Imported ${imported.length} conversation${imported.length === 1 ? '' : 's'}.`);
    } catch (err: any) {
      showToast(err?.message || 'That file could not be imported. Nothing was changed.');
    }
  };

  const handleTestKey = async () => {
    if (!settings.apiKey.trim()) {
      setTestKeyState({ busy: false, ok: false, message: 'Paste an API key first, then test the connection.' });
      return;
    }
    setTestKeyState({ busy: true });
    try {
      const res = await fetch('/api/test-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: settings.apiKey.trim(),
          provider: settings.provider === 'auto' ? undefined : settings.provider,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(`Server returned ${res.status}`);
      setTestKeyState({ busy: false, ok: Boolean(data.ok), message: String(data.message || '') });
    } catch (err: any) {
      setTestKeyState({ busy: false, ok: false, message: `Could not test the key (${err.message || 'connection error'}). Check your connection and try again.` });
    }
  };

  const loadStatus = async () => {
    setStatusError(null);
    try {
      const res = await fetch('/api/status');
      if (!res.ok) throw new Error(`Server returned ${res.status}`);
      setStatusInfo(await res.json());
    } catch (err: any) {
      setStatusError(`Model status could not be loaded (${err.message || 'connection error'}). Chat still works - try Refresh.`);
    }
  };

  useEffect(() => {
    if (currentView === 'settings' && settingsSection === 'about' && !statusInfo) loadStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentView, settingsSection]);

  const storageUsageBytes = (() => {
    try {
      let total = 0;
      for (const k of [...Object.values(STORAGE_KEYS), ...Object.values(LEGACY_STORAGE_KEYS)]) {
        const v = localStorage.getItem(k);
        if (v) total += (k.length + v.length) * 2;
      }
      return total;
    } catch { return 0; }
  })();

  return (
    <div className={`flex h-screen w-screen overflow-hidden ${theme === 'dark' ? 'bg-[#09090b] text-zinc-100' : 'bg-[#ffffff] text-zinc-900'} font-sans antialiased`}>
      {/* Mobile backdrop */}
      {sidebarOpen && (
        <div
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-20 md:hidden"
        />
      )}

      {/* ============================================================== */}
      {/* LEFT SIDEBAR (Multi-Chat System with LocalStorage)             */}
      {/* ============================================================== */}
      <aside
        className={`fixed md:relative top-0 bottom-0 left-0 h-full z-30 flex flex-col flex-shrink-0 overflow-hidden transition-all duration-200 ease-in-out ${
          sidebarOpen ? 'w-64 opacity-100 border-r' : 'w-0 opacity-0 pointer-events-none border-r-0'
        } ${
          theme === 'dark' ? 'bg-[#0e0e11] border-zinc-800/80' : 'bg-[#f9f9fb] border-zinc-200'
        }`}
      >
        <div className="w-64 flex flex-col h-full flex-shrink-0">
          <div className="p-3.5 flex items-center justify-between border-b border-transparent">
            {/* Logo & Brand Wordmark */}
            <div className="flex items-center gap-2.5 px-1.5">
              <div className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-700/80 flex items-center justify-center">
                <svg width="18" height="18" viewBox="0 0 64 64" fill="none">
                  <path d="M 32 10 L 10 54 L 21 54 L 32 32 L 43 54 L 54 54 Z" fill="#FFFFFF" fillRule="evenodd" />
                  <circle cx="32" cy="46" r="3.5" fill="#FFFFFF" />
                </svg>
              </div>
              <span className="font-semibold text-sm tracking-tight">arkAI</span>
            </div>

            <button
              onClick={() => setSidebarOpen(false)}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60 transition-colors"
              title="Close sidebar"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          </div>

          {/* New Chat Button */}
          <div className="px-3 py-2">
            <button
              onClick={startNewChat}
              className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl border text-xs font-medium transition-all ${
                theme === 'dark'
                  ? 'bg-zinc-900/90 border-zinc-800 hover:bg-zinc-800 text-zinc-200 shadow-sm'
                  : 'bg-white border-zinc-200 hover:bg-zinc-100 text-zinc-800 shadow-sm'
              }`}
            >
              <span className="flex items-center gap-2">
                <Plus className="w-4 h-4" />
                <span>New chat</span>
              </span>
              <span className="text-[10px] font-mono text-zinc-400">Ctrl K</span>
            </button>
          </div>

          {/* Conversation History List with Rename & Delete */}
          <div className="flex-1 overflow-y-auto px-2 py-2 space-y-1">
            <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-400 uppercase tracking-wider">
              Conversations
            </div>

            {conversations.map(conv => {
              const isActive = conv.id === activeConvId;
              const isEditing = editingTitleId === conv.id;

              return (
                <div
                  key={conv.id}
                  onClick={() => {
                    setActiveConvId(conv.id);
                    setCurrentView('chat');
                  }}
                  className={`group relative w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                    isActive && currentView === 'chat'
                      ? theme === 'dark'
                        ? 'bg-zinc-800/80 text-zinc-100'
                        : 'bg-zinc-200/70 text-zinc-900'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/40'
                  }`}
                >
                  <div className="flex items-center gap-2.5 truncate flex-1 mr-2">
                    <MessageSquare className="w-3.5 h-3.5 flex-shrink-0 opacity-70" />
                    {isEditing ? (
                      <input
                        type="text"
                        value={editedTitle}
                        onChange={e => setEditedTitle(e.target.value)}
                        onBlur={() => saveRenamedChat(conv.id)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') saveRenamedChat(conv.id);
                          if (e.key === 'Escape') setEditingTitleId(null);
                        }}
                        autoFocus
                        onClick={e => e.stopPropagation()}
                        className="bg-zinc-900 text-zinc-100 px-1 py-0.5 rounded outline-none border border-zinc-700 w-full text-xs"
                      />
                    ) : (
                      <span className="truncate">{conv.title}</span>
                    )}
                  </div>

                  {!isEditing && (
                    <div className="relative">
                      <button
                        onClick={e => {
                          e.stopPropagation();
                          setConvMenuId(convMenuId === conv.id ? null : conv.id);
                        }}
                        className={`p-1 rounded text-zinc-400 hover:text-zinc-200 ${convMenuId === conv.id ? 'flex' : 'hidden group-hover:flex'}`}
                        title="Conversation options"
                      >
                        <MoreHorizontal className="w-3.5 h-3.5" />
                      </button>
                      {convMenuId === conv.id && (
                        <div
                          onClick={e => e.stopPropagation()}
                          className={`absolute right-0 top-6 z-40 w-40 rounded-xl border shadow-xl p-1 ${theme === 'dark' ? 'bg-zinc-900 border-zinc-700' : 'bg-white border-zinc-200'}`}
                        >
                          <button
                            onClick={() => { setConvMenuId(null); handleRenameChat(conv.id, conv.title); }}
                            className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs ${theme === 'dark' ? 'hover:bg-zinc-800 text-zinc-200' : 'hover:bg-zinc-100 text-zinc-800'}`}
                          >
                            <Edit2 className="w-3.5 h-3.5" /> Rename
                          </button>
                          <button
                            onClick={e => handleDeleteChat(conv.id, e)}
                            className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs text-rose-500 ${theme === 'dark' ? 'hover:bg-zinc-800' : 'hover:bg-rose-50'}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Delete chat
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Bottom Actions Footer */}
          <div className={`p-3 border-t space-y-2 ${theme === 'dark' ? 'border-zinc-800/80 bg-[#0e0e11]' : 'border-zinc-200 bg-[#f9f9fb]'}`}>
            <button
              onClick={() => { if (window.innerWidth < 768) setSidebarOpen(false); setCurrentView('settings'); }}
              className={`w-full flex items-center justify-between text-xs p-2 rounded-lg transition-colors ${
                currentView === 'settings'
                  ? 'bg-zinc-800 text-white font-medium shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60'
              }`}
            >
              <div className="flex items-center gap-2">
                <SettingsIcon className="w-4 h-4" />
                <span>Settings & Engine</span>
              </div>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-700/60 text-zinc-300 uppercase font-mono">{settings.mode === 'ownkey' ? settings.provider : 'arkAI Free'}</span>
            </button>

            <div className="flex items-center justify-between pt-1">
              <button
                onClick={() => setThemePreference(settings.themePreference === 'dark' ? 'light' : settings.themePreference === 'light' ? 'system' : 'dark')}
                className="flex items-center gap-2 text-xs text-zinc-400 hover:text-zinc-200 p-1.5 rounded-lg hover:bg-zinc-800/60 transition-colors"
                aria-label={`Theme: ${settings.themePreference}. Activate to change.`}
              >
                {settings.themePreference === 'system' ? <Monitor className="w-4 h-4" /> : theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                <span>{settings.themePreference === 'system' ? 'System theme' : theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* ============================================================== */}
      {/* MAIN CHAT WORKSPACE                       */}
      {/* ============================================================== */}
      <main className="flex-1 flex flex-col h-full overflow-hidden relative">
        {/* Top Header */}
        <header className={`h-14 border-b flex items-center justify-between px-4 z-10 flex-shrink-0 ${
          theme === 'dark' ? 'bg-[#09090b]/80 border-zinc-800/60' : 'bg-white/80 border-zinc-200'
        } backdrop-blur-md`}>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSidebarOpen(s => !s)}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/60 transition-colors"
              title={sidebarOpen ? "Close sidebar" : "Open sidebar"}
            >
              <PanelLeft className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-2">
              <span className="font-semibold text-sm tracking-tight text-zinc-100">arkAI</span>
            </div>

            {/* Dynamic Status Indicator */}
            <div className={`hidden sm:flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] ${
              theme === 'dark' ? 'bg-zinc-900 border-zinc-800 text-zinc-400' : 'bg-zinc-100 border-zinc-200 text-zinc-600'
            }`}>
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
              <span>{statusText}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Download Chat Action */}
            <div className="relative group">
              <button
                className={`text-xs font-medium px-2.5 py-1.5 rounded-lg border transition-all flex items-center gap-1.5 ${
                  theme === 'dark'
                    ? 'bg-zinc-900 border-zinc-800 hover:bg-zinc-800 text-zinc-300'
                    : 'bg-white border-zinc-200 hover:bg-zinc-50 text-zinc-700'
                }`}
                title="Download conversation"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Export</span>
              </button>

              <div className={`absolute right-0 mt-1 w-36 rounded-lg border shadow-lg py-1 hidden group-hover:block z-50 ${
                theme === 'dark' ? 'bg-zinc-900 border-zinc-800 text-zinc-300' : 'bg-white border-zinc-200 text-zinc-700'
              }`}>
                <button
                  onClick={() => handleDownloadChat('json')}
                  className="w-full text-left px-3 py-1.5 text-xs hover:bg-zinc-800/50"
                >
                  Download JSON
                </button>
                <button
                  onClick={() => handleDownloadChat('txt')}
                  className="w-full text-left px-3 py-1.5 text-xs hover:bg-zinc-800/50"
                >
                  Download Markdown
                </button>
              </div>
            </div>

            <button
              onClick={() => setCurrentView(v => v === 'settings' ? 'chat' : 'settings')}
              className={`px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 transition-colors ${
                currentView === 'settings'
                  ? 'border-indigo-500/60 bg-indigo-500/20 text-indigo-200'
                  : theme === 'dark'
                  ? 'border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-300'
                  : 'border-zinc-200 bg-white hover:bg-zinc-100 text-zinc-700'
              }`}
              title="Settings Page"
            >
              <SettingsIcon className="w-3.5 h-3.5" />
              <span>{currentView === 'settings' ? 'Back to Chat' : 'Settings'}</span>
            </button>

            <button
              onClick={startNewChat}
              className={`text-xs font-medium px-3 py-1.5 rounded-lg border transition-all flex items-center gap-1.5 ${
                theme === 'dark'
                  ? 'bg-zinc-900 border-zinc-800 hover:bg-zinc-800 text-zinc-300'
                  : 'bg-white border-zinc-200 hover:bg-zinc-50 text-zinc-700'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">New chat</span>
            </button>
          </div>
        </header>

        {!isOnline && (
          <div className="flex items-center gap-2 px-4 py-2 text-xs font-medium bg-amber-500/15 text-amber-600 dark:text-amber-400 border-b border-amber-500/30" role="alert">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>You are offline. Drafts and chats are saved in this browser; sending resumes when the connection returns.</span>
          </div>
        )}
        {toast && (
          <div className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-[99998] max-w-md w-[calc(100%-2rem)] px-4 py-3 rounded-xl border shadow-2xl text-xs leading-relaxed ${theme === 'dark' ? 'bg-zinc-900 border-zinc-700 text-zinc-100' : 'bg-white border-zinc-300 text-zinc-900'}`} role="status" aria-live="polite">
            {toast}
          </div>
        )}

        {currentView === 'settings' ? (
          /* ============================================================== */
          /* SETTINGS (ChatGPT/Gemini-style sectioned, full-screen)         */
          /* ============================================================== */
          <div className="flex-1 overflow-y-auto">
            <div className="max-w-5xl mx-auto w-full px-4 md:px-8 py-6">
              <div className={`flex items-center justify-between border-b pb-4 mb-5 ${theme === 'dark' ? 'border-zinc-800/80' : 'border-zinc-200'}`}>
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    onClick={() => setCurrentView('chat')}
                    className={`px-3 py-1.5 rounded-lg border transition-colors flex items-center gap-1.5 text-xs font-medium shrink-0 ${theme === 'dark' ? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:text-white hover:bg-zinc-800' : 'border-zinc-200 bg-white text-zinc-700 hover:text-zinc-950 hover:bg-zinc-100 shadow-xs'}`}
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Back to Chat</span>
                  </button>
                  <div className="min-w-0">
                    <h1 className={`text-xl font-bold tracking-tight flex items-center gap-2 ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>
                      <Sliders className="w-5 h-5 text-indigo-500" />
                      <span>Settings</span>
                    </h1>
                    <p className={`text-xs truncate ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`}>
                      Changes save automatically in this browser.
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setCurrentView('chat')}
                  className={`p-2 rounded-lg border transition-colors shrink-0 ${theme === 'dark' ? 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-white hover:bg-zinc-800' : 'border-zinc-200 bg-white text-zinc-500 hover:text-zinc-950 hover:bg-zinc-100'}`}
                  title="Close settings (back to chat)"
                  aria-label="Close settings"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-col md:flex-row gap-5 items-start">
                {/* Section navigation: left rail on desktop, top tabs on mobile */}
                <nav aria-label="Settings sections" className="w-full md:w-52 shrink-0 flex md:flex-col gap-1 overflow-x-auto md:overflow-visible pb-1 md:pb-0 md:sticky md:top-0">
                  {([
                    ['general', 'General', Sliders],
                    ['models', 'Models & API Keys', Cpu],
                    ['personalization', 'Personalization', User],
                    ['appearance', 'Appearance', Palette],
                    ['data', 'Data & Privacy', ShieldCheck],
                    ['about', 'About', Info],
                  ] as const).map(([id, label, Icon]) => (
                    <button
                      key={id}
                      onClick={() => setSettingsSection(id)}
                      aria-current={settingsSection === id ? 'page' : undefined}
                      className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${
                        settingsSection === id
                          ? 'bg-indigo-500/15 text-indigo-500 border border-indigo-500/30'
                          : theme === 'dark'
                          ? 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/60 border border-transparent'
                          : 'text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 border border-transparent'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{label}</span>
                    </button>
                  ))}
                </nav>

                <div className="flex-1 min-w-0 w-full space-y-5">
                  {settingsSection === 'general' && (
                    <section className={`p-5 rounded-2xl border ${theme === 'dark' ? 'bg-[#121215] border-zinc-800/80' : 'bg-white border-zinc-200 shadow-xs'}`} aria-label="General settings">
                      <h2 className={`text-sm font-semibold mb-1 ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>General</h2>
                      <p className={`text-xs mb-4 ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`}>How arkAI chooses models and behaves while you chat.</p>

                      <label className={`block text-xs font-semibold mb-1.5 ${theme === 'dark' ? 'text-zinc-300' : 'text-zinc-700'}`}>Model preference</label>
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-1" role="radiogroup" aria-label="Model preference">
                        {([
                          ['auto', 'Auto', 'Best per question'],
                          ['fast', 'Fast', 'Quickest first'],
                          ['reasoning', 'Reasoning', 'Deep thinking'],
                          ['coding', 'Coding', 'Code first'],
                          ['creative', 'Creative', 'Writing first'],
                        ] as Array<[ModelPreference, string, string]>).map(([id, label, hint]) => (
                          <button
                            key={id}
                            role="radio"
                            aria-checked={settings.modelPreference === id}
                            onClick={() => setSettings(st => ({ ...st, modelPreference: id }))}
                            className={`text-left p-3 rounded-xl border transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${settings.modelPreference === id ? 'border-indigo-500 bg-indigo-500/10' : theme === 'dark' ? 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700' : 'border-zinc-200 bg-zinc-50 hover:border-zinc-300'}`}
                          >
                            <span className={`block text-xs font-semibold ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>{label}</span>
                            <span className={`block text-[10px] mt-0.5 ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>{hint}</span>
                          </button>
                        ))}
                      </div>
                      <p className={`text-[11px] mb-5 ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>Preference re-ranks the model cascade; automatic failover always stays on.</p>

                      <label className={`block text-xs font-semibold mb-1.5 ${theme === 'dark' ? 'text-zinc-300' : 'text-zinc-700'}`}>Response depth</label>
                      <select
                        value={settings.responseDepth}
                        onChange={e => {
                          const depth = e.target.value as 'detailed' | 'concise';
                          setSettings(st => ({ ...st, responseDepth: depth, systemPromptPreset: depth === 'detailed' ? 'developer' : 'concise', customPrompt: depth === 'detailed' ? SYSTEM_PRESETS.developer : SYSTEM_PRESETS.concise }));
                        }}
                        className={`w-full sm:w-1/2 rounded-lg px-3 py-2 text-xs outline-none border mb-5 ${theme === 'dark' ? 'bg-zinc-900 border-zinc-800 text-zinc-100 focus:border-indigo-500' : 'bg-zinc-50 border-zinc-300 text-zinc-900 focus:border-indigo-600'}`}
                      >
                        <option value="detailed">Comprehensive & detailed</option>
                        <option value="concise">Concise & structured</option>
                      </select>

                      {([
                        ['enterToSend', 'Enter to send', 'On: Enter sends, Shift+Enter adds a new line. Off: Enter adds a new line, use the send button.'],
                        ['autoScroll', 'Auto-scroll while answering', 'Follow the answer as it streams. Scrolling up always pauses following.'],
                      ] as const).map(([field, label, hint]) => (
                        <div key={field} className={`flex items-center justify-between gap-4 py-3 border-t ${theme === 'dark' ? 'border-zinc-800/60' : 'border-zinc-200'}`}>
                          <div>
                            <div className={`text-xs font-semibold ${theme === 'dark' ? 'text-zinc-200' : 'text-zinc-800'}`}>{label}</div>
                            <div className={`text-[11px] mt-0.5 ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>{hint}</div>
                          </div>
                          <button
                            role="switch"
                            aria-checked={settings[field]}
                            aria-label={label}
                            onClick={() => setSettings(st => ({ ...st, [field]: !st[field] }))}
                            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${settings[field] ? 'bg-indigo-500' : theme === 'dark' ? 'bg-zinc-700' : 'bg-zinc-300'}`}
                          >
                            <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${settings[field] ? 'left-[22px]' : 'left-0.5'}`} />
                          </button>
                        </div>
                      ))}

                      <div className={`flex items-start gap-2 pt-4 border-t text-xs ${theme === 'dark' ? 'border-zinc-800/60 text-zinc-400' : 'border-zinc-200 text-zinc-600'}`}>
                        <Keyboard className="w-4 h-4 shrink-0 mt-0.5 text-indigo-500" />
                        <span>Shortcuts: <strong>Ctrl/Cmd + K</strong> new chat · <strong>Ctrl/Cmd + ,</strong> open or close Settings.</span>
                      </div>
                    </section>
                  )}

                  {settingsSection === 'models' && (
                    <section className={`p-5 rounded-2xl border ${theme === 'dark' ? 'bg-[#121215] border-zinc-800/80' : 'bg-white border-zinc-200 shadow-xs'}`} aria-label="Models and API keys">
                      <div className="flex items-center justify-between mb-2">
                        <h2 className={`text-sm font-semibold ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>Models & API Keys</h2>
                        <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-500 border border-indigo-500/20 font-semibold">
                          {settings.mode === 'ownkey' ? 'Your API key' : 'Free · No key needed'}
                        </span>
                      </div>
                      <p className={`text-xs mb-4 leading-relaxed ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`}>
                        By default arkAI orchestrates free models for you. Or use only your own provider account with your own key.
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
                        <button
                          onClick={() => setSettings(st => ({ ...st, mode: 'arkai' }))}
                          aria-pressed={settings.mode === 'arkai'}
                          className={`text-left p-4 rounded-xl border transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${settings.mode === 'arkai' ? 'border-indigo-500 bg-indigo-500/10' : theme === 'dark' ? 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700' : 'border-zinc-200 bg-zinc-50 hover:border-zinc-300'}`}
                        >
                          <div className="flex items-center gap-2 mb-1">
                            <Sparkles className="w-4 h-4 text-indigo-500" />
                            <span className={`text-xs font-semibold ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>arkAI Models (recommended)</span>
                            {settings.mode === 'arkai' && <CheckCircle2 className="w-4 h-4 text-emerald-500 ml-auto" />}
                          </div>
                          <p className={`text-[11px] leading-relaxed ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`}>
                            Free orchestrated models with automatic failover and a second automatic retry cascade, so “all models busy” stays rare.
                          </p>
                        </button>
                        <button
                          onClick={() => setSettings(st => ({ ...st, mode: 'ownkey' }))}
                          aria-pressed={settings.mode === 'ownkey'}
                          className={`text-left p-4 rounded-xl border transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${settings.mode === 'ownkey' ? 'border-indigo-500 bg-indigo-500/10' : theme === 'dark' ? 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700' : 'border-zinc-200 bg-zinc-50 hover:border-zinc-300'}`}
                        >
                          <div className="flex items-center gap-2 mb-1">
                            <Key className="w-4 h-4 text-indigo-500" />
                            <span className={`text-xs font-semibold ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>Use my own API key</span>
                            {settings.mode === 'ownkey' && <CheckCircle2 className="w-4 h-4 text-emerald-500 ml-auto" />}
                          </div>
                          <p className={`text-[11px] leading-relaxed ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`}>
                            Only that provider's models are used — nothing else. Includes Hugging Face tokens (hf_…).
                          </p>
                        </button>
                      </div>

                      {settings.mode === 'ownkey' && (
                        <div className="space-y-3">
                          <div className="relative">
                            <input
                              type={showKeyPassword ? 'text' : 'password'}
                              placeholder="Paste your API key (sk-…, AIza…, xai-…, sk-ant-…, gsk_…, hf_…)"
                              value={settings.apiKey}
                              onChange={e => { setSettings(st => ({ ...st, apiKey: e.target.value })); setTestKeyState({ busy: false }); }}
                              aria-label="Your API key"
                              autoComplete="off"
                              className={`w-full rounded-lg pl-3 pr-10 py-2.5 text-xs font-mono outline-none border transition-colors ${theme === 'dark' ? 'bg-zinc-900 border-zinc-800 text-zinc-100 focus:border-indigo-500' : 'bg-zinc-50 border-zinc-300 text-zinc-900 focus:border-indigo-600'}`}
                            />
                            <button type="button" onClick={() => setShowKeyPassword(p => !p)} aria-label={showKeyPassword ? 'Hide API key' : 'Show API key'} className="absolute right-3 top-2.5 text-zinc-400 hover:text-zinc-200">
                              {showKeyPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                          </div>
                          {settings.apiKey.trim() && settings.provider === 'auto' && detectProviderClient(settings.apiKey) !== 'auto' && (
                            <p className="text-[11px] text-emerald-500">Detected provider: {PROVIDER_OPTIONS.find(o => o.id === detectProviderClient(settings.apiKey))?.label}</p>
                          )}
                          <div>
                            <label className={`block text-xs font-semibold mb-1.5 ${theme === 'dark' ? 'text-zinc-300' : 'text-zinc-700'}`}>Provider</label>
                            <select
                              value={settings.provider}
                              onChange={e => { setSettings(st => ({ ...st, provider: e.target.value as any })); setTestKeyState({ busy: false }); }}
                              aria-label="API key provider"
                              className={`w-full rounded-lg px-3 py-2 text-xs outline-none border ${theme === 'dark' ? 'bg-zinc-900 border-zinc-800 text-zinc-100 focus:border-indigo-500' : 'bg-zinc-50 border-zinc-300 text-zinc-900 focus:border-indigo-600'}`}
                            >
                              {PROVIDER_OPTIONS.map(o => (
                                <option key={o.id} value={o.id}>{o.label} — {o.hint}</option>
                              ))}
                            </select>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              onClick={handleTestKey}
                              disabled={testKeyState.busy}
                              className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                            >
                              {testKeyState.busy ? 'Testing connection…' : 'Test connection'}
                            </button>
                            {settings.apiKey && (
                              <button
                                onClick={() => { setSettings(st => ({ ...st, apiKey: '' })); setTestKeyState({ busy: false }); showToast('API key removed from this browser.'); }}
                                className={`px-3.5 py-2 rounded-lg border text-xs font-medium text-rose-500 transition-colors ${theme === 'dark' ? 'border-rose-900/60 hover:bg-rose-950/40' : 'border-rose-200 hover:bg-rose-50'}`}
                              >
                                Remove key
                              </button>
                            )}
                          </div>
                          {testKeyState.message && (
                            <div className={`flex items-start gap-2 text-xs leading-relaxed px-3 py-2.5 rounded-lg border ${testKeyState.ok ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'}`} role="status">
                              {testKeyState.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
                              <span>{testKeyState.message}</span>
                            </div>
                          )}
                          <p className={`text-[11px] leading-relaxed ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>
                            Your key is stored only in this browser and sent only to that provider when you chat or test it. It is never saved on arkAI's server. Hugging Face hosted models need Inference Providers credit on your HF account.
                          </p>
                        </div>
                      )}
                    </section>
                  )}

                  {settingsSection === 'personalization' && (
                    <section className={`p-5 rounded-2xl border ${theme === 'dark' ? 'bg-[#121215] border-zinc-800/80' : 'bg-white border-zinc-200 shadow-xs'}`} aria-label="Personalization">
                      <h2 className={`text-sm font-semibold mb-1 ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>Personalization</h2>
                      <p className={`text-xs mb-4 ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`}>Tell arkAI how to answer. Applied to every new message.</p>
                      <label className={`block text-xs font-semibold mb-1.5 ${theme === 'dark' ? 'text-zinc-300' : 'text-zinc-700'}`}>Persona preset</label>
                      <div className="grid grid-cols-3 gap-2 mb-4">
                        {(['developer', 'concise', 'support'] as const).map(preset => (
                          <button
                            key={preset}
                            type="button"
                            aria-pressed={settings.systemPromptPreset === preset}
                            onClick={() => setSettings(s => ({ ...s, systemPromptPreset: preset, customPrompt: SYSTEM_PRESETS[preset] }))}
                            className={`py-2 px-3 rounded-lg border text-xs font-medium capitalize transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${settings.systemPromptPreset === preset ? 'border-indigo-500 bg-indigo-500/10 text-indigo-500 font-semibold' : theme === 'dark' ? 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200' : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100'}`}
                          >
                            {preset === 'developer' ? 'Developer (thorough)' : preset}
                          </button>
                        ))}
                      </div>
                      <label className={`block text-xs font-semibold mb-1.5 ${theme === 'dark' ? 'text-zinc-300' : 'text-zinc-700'}`}>Custom instructions</label>
                      <textarea
                        rows={5}
                        value={settings.customPrompt}
                        onChange={e => setSettings(s => ({ ...s, customPrompt: e.target.value, systemPromptPreset: 'custom' }))}
                        aria-label="Custom instructions"
                        className={`w-full rounded-lg p-3 text-xs outline-none focus:border-indigo-500 resize-none leading-relaxed border mb-4 ${theme === 'dark' ? 'bg-zinc-900 border-zinc-800 text-zinc-200' : 'bg-zinc-50 border-zinc-300 text-zinc-900'}`}
                      />
                      <div className={`flex items-center justify-between text-xs mb-1 ${theme === 'dark' ? 'text-zinc-300' : 'text-zinc-700'}`}>
                        <span className="font-semibold">Creativity (temperature)</span>
                        <span className="font-mono text-zinc-400">{settings.temperature.toFixed(2)}</span>
                      </div>
                      <input
                        type="range" min="0" max="1" step="0.05"
                        value={settings.temperature}
                        onChange={e => setSettings(s => ({ ...s, temperature: parseFloat(e.target.value) }))}
                        aria-label="Creativity temperature"
                        className="w-full accent-indigo-500"
                      />
                      <div className="flex justify-between text-[10px] text-zinc-500">
                        <span>Precise (0.0)</span><span>Balanced (0.7)</span><span>Creative (1.0)</span>
                      </div>
                    </section>
                  )}

                  {settingsSection === 'appearance' && (
                    <section className={`p-5 rounded-2xl border ${theme === 'dark' ? 'bg-[#121215] border-zinc-800/80' : 'bg-white border-zinc-200 shadow-xs'}`} aria-label="Appearance">
                      <h2 className={`text-sm font-semibold mb-1 ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>Appearance</h2>
                      <p className={`text-xs mb-4 ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`}>Theme applies instantly and is remembered in this browser.</p>
                      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Theme">
                        {([
                          ['system', 'System', Monitor],
                          ['light', 'Light', Sun],
                          ['dark', 'Dark', Moon],
                        ] as Array<[ThemePreference, string, any]>).map(([id, label, Icon]) => (
                          <button
                            key={id}
                            role="radio"
                            aria-checked={settings.themePreference === id}
                            onClick={() => setThemePreference(id)}
                            className={`flex flex-col items-center gap-2 py-4 rounded-xl border text-xs font-medium transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${settings.themePreference === id ? 'border-indigo-500 bg-indigo-500/10 text-indigo-500' : theme === 'dark' ? 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200' : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100'}`}
                          >
                            <Icon className="w-5 h-5" />
                            <span>{label}</span>
                          </button>
                        ))}
                      </div>
                      <p className={`text-[11px] mt-4 leading-relaxed ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>
                        arkAI also respects your device's reduced-motion setting for animations.
                      </p>
                    </section>
                  )}

                  {settingsSection === 'data' && (
                    <section className={`p-5 rounded-2xl border ${theme === 'dark' ? 'bg-[#121215] border-zinc-800/80' : 'bg-white border-zinc-200 shadow-xs'}`} aria-label="Data and privacy">
                      <h2 className={`text-sm font-semibold mb-1 ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>Data & Privacy</h2>
                      <p className={`text-xs mb-4 leading-relaxed ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`}>
                        Chats, drafts and settings live only in this browser ({formatBytes(storageUsageBytes)} used). The server keeps only anonymous model score counters — never your questions or answers.
                      </p>
                      <div className="flex flex-wrap items-center gap-2 mb-4">
                        <button onClick={() => handleExportAll('json')} className={`px-3 py-2 rounded-lg border text-xs transition-colors ${theme === 'dark' ? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800' : 'border-zinc-200 bg-zinc-100 text-zinc-800 hover:bg-zinc-200'}`}>
                          Export all chats (JSON)
                        </button>
                        <button onClick={() => handleExportAll('md')} className={`px-3 py-2 rounded-lg border text-xs transition-colors ${theme === 'dark' ? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800' : 'border-zinc-200 bg-zinc-100 text-zinc-800 hover:bg-zinc-200'}`}>
                          Export all chats (Markdown)
                        </button>
                        <button onClick={() => importInputRef.current?.click()} className={`flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs transition-colors ${theme === 'dark' ? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800' : 'border-zinc-200 bg-zinc-100 text-zinc-800 hover:bg-zinc-200'}`}>
                          <Upload className="w-3.5 h-3.5" /> Import chats (JSON)
                        </button>
                        <input
                          ref={importInputRef}
                          type="file"
                          accept="application/json,.json"
                          className="hidden"
                          aria-label="Import chats JSON file"
                          onChange={e => {
                            const f = e.target.files?.[0];
                            if (f) handleImportFile(f);
                            e.target.value = '';
                          }}
                        />
                      </div>
                      <div className={`pt-4 border-t ${theme === 'dark' ? 'border-zinc-800/60' : 'border-zinc-200'}`}>
                        <button onClick={clearAllData} className="px-3 py-2 rounded-lg border border-rose-900/60 bg-rose-950/20 text-xs text-rose-500 hover:bg-rose-950/40 font-medium">
                          Clear all conversations & data
                        </button>
                        <p className={`text-[11px] mt-2 ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>Asks for confirmation first. Export before clearing if you want a backup.</p>
                      </div>
                    </section>
                  )}

                  {settingsSection === 'about' && (
                    <section className={`p-5 rounded-2xl border ${theme === 'dark' ? 'bg-[#121215] border-zinc-800/80' : 'bg-white border-zinc-200 shadow-xs'}`} aria-label="About arkAI">
                      <div className="flex items-center justify-between mb-1">
                        <h2 className={`text-sm font-semibold ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>About arkAI</h2>
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-500 border border-indigo-500/20 font-semibold">v6.0.1</span>
                      </div>
                      <p className={`text-xs mb-4 leading-relaxed ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`}>
                        arkAI classifies each question locally in under 2ms, routes it to the best available model, fails over automatically across independent gateways, retries the full cascade once before ever saying “busy”, and labels every answer with the model that produced it. Regenerate always tries a different model and keeps your previous answer if others are busy.
                      </p>
                      <div className="flex items-center justify-between mb-2">
                        <h3 className={`text-xs font-semibold ${theme === 'dark' ? 'text-zinc-200' : 'text-zinc-800'}`}>Live model pool</h3>
                        <button onClick={loadStatus} className={`flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border transition-colors ${theme === 'dark' ? 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800' : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100'}`}>
                          <RefreshCw className="w-3.5 h-3.5" /> Refresh
                        </button>
                      </div>
                      {statusError && (
                        <div className="flex items-start gap-2 text-xs px-3 py-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 mb-3" role="alert">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /><span>{statusError}</span>
                        </div>
                      )}
                      {!statusInfo && !statusError && (
                        <p className={`text-xs ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>Loading model status…</p>
                      )}
                      {statusInfo && (
                        <>
                          {statusInfo.reliability && (
                            <p className={`text-xs mb-3 ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`} role="status">
                              Reliability (this server instance): {statusInfo.reliability.successes}/{statusInfo.reliability.requests} requests answered
                              {statusInfo.reliability.success_rate != null ? ` (${Math.round(statusInfo.reliability.success_rate * 100)}% success, target 95%)` : ''}
                              {statusInfo.reliability.busy ? ` · ${statusInfo.reliability.busy} busy` : ''}
                            </p>
                          )}
                          <ul className="space-y-1.5 mb-4">
                            {(statusInfo.models || []).map((m: any) => (
                              <li key={m.id} className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border text-xs ${theme === 'dark' ? 'border-zinc-800 bg-zinc-900/60' : 'border-zinc-200 bg-zinc-50'}`}>
                                <span className={`w-2 h-2 rounded-full shrink-0 ${m.benched ? 'bg-amber-500' : 'bg-emerald-500'}`} aria-hidden="true" />
                                <span className={`font-medium truncate ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>{m.name}</span>
                                <span className={`truncate ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>via {m.gateway_name}</span>
                                <span className="ml-auto flex items-center gap-1.5 shrink-0">
                                  <span className={`text-[10px] px-1.5 py-0.5 rounded border ${m.kind === 'booster' ? 'border-indigo-500/30 text-indigo-500 bg-indigo-500/10' : 'border-emerald-500/30 text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'}`}>{m.kind === 'booster' ? 'Booster' : 'Free'}</span>
                                  {m.benched && <span className="text-[10px] px-1.5 py-0.5 rounded border border-amber-500/30 text-amber-600 dark:text-amber-400 bg-amber-500/10">Cooling down</span>}
                                </span>
                              </li>
                            ))}
                          </ul>
                          <h3 className={`text-xs font-semibold mb-2 ${theme === 'dark' ? 'text-zinc-200' : 'text-zinc-800'}`}>Optional owner boosters</h3>
                          <ul className="space-y-1.5">
                            {(statusInfo.boosters || []).map((b: any) => (
                              <li key={b.gateway} className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border text-xs ${theme === 'dark' ? 'border-zinc-800 bg-zinc-900/60' : 'border-zinc-200 bg-zinc-50'}`}>
                                <span className={`w-2 h-2 rounded-full shrink-0 ${b.configured ? 'bg-emerald-500' : 'bg-zinc-400'}`} aria-hidden="true" />
                                <span className={theme === 'dark' ? 'text-zinc-200' : 'text-zinc-800'}>{b.name}</span>
                                <code className={`font-mono text-[10px] ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>{b.env_var}</code>
                                <span className={`ml-auto text-[11px] font-medium ${b.configured ? 'text-emerald-500' : theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>{b.configured ? 'Configured' : 'Not configured'}</span>
                              </li>
                            ))}
                          </ul>
                          <p className={`text-[11px] mt-3 leading-relaxed ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>
                            Boosters are set by the site owner as server environment variables. arkAI works fully without them; each configured booster adds an independent route, making “all models busy” rarer.
                          </p>
                        </>
                      )}
                    </section>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* ============================================================== */
          /* REGULAR CHAT MESSAGE WORKSPACE                                 */
          /* ============================================================== */
          <>
            {/* Message Feed Container */}
            <div ref={scrollRef} onScroll={handleThreadScroll} className="flex-1 overflow-y-auto px-4 md:px-6 relative">
          {messages.length === 0 ? (
            /* Empty Hero State */
            <div className="max-w-2xl mx-auto h-full flex flex-col items-center justify-center text-center py-12">
              <div className={`w-14 h-14 rounded-2xl flex items-center justify-center shadow-md mb-6 border ${
                theme === 'dark' ? 'bg-zinc-900 border-zinc-700/80' : 'bg-zinc-100 border-zinc-300'
              }`}>
                <svg width="32" height="32" viewBox="0 0 64 64" fill="none">
                  <path d="M 32 10 L 10 54 L 21 54 L 32 32 L 43 54 L 54 54 Z" fill={theme === 'dark' ? '#FFFFFF' : '#18181b'} fillRule="evenodd" />
                  <circle cx="32" cy="46" r="3.5" fill={theme === 'dark' ? '#FFFFFF' : '#18181b'} />
                </svg>
              </div>

              <h1 className={`text-2xl md:text-3xl font-bold tracking-tight mb-3 ${theme === 'dark' ? 'text-zinc-100' : 'text-zinc-900'}`}>
                What can I help you with today?
              </h1>

              <div className="flex items-center gap-3 mb-5" aria-hidden="true">
                <span className={`h-px w-10 bg-gradient-to-r from-transparent ${theme === 'dark' ? 'to-indigo-400/70' : 'to-indigo-500/60'}`} />
                <Sparkles className="w-4 h-4 text-indigo-500" />
                <span className={`h-px w-10 bg-gradient-to-l from-transparent ${theme === 'dark' ? 'to-indigo-400/70' : 'to-indigo-500/60'}`} />
              </div>

              <p className={`text-[15px] leading-relaxed max-w-lg mb-4 ${theme === 'dark' ? 'text-zinc-300' : 'text-zinc-700'}`}>
                Welcome to <strong className="font-semibold text-indigo-500">arkAI</strong> — where many AI minds think as one.
                Ask anything at all: a tough equation, a tricky bug, a poem, a plan.
                The best model for your question is already listening, chosen in under two milliseconds.
              </p>
              <p className={`text-sm italic max-w-md ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>
                No API key. No lock-in. Just answers — beautifully delivered.
              </p>
            </div>
          ) : (
            /* Active Message Thread */
            <div className="max-w-3xl mx-auto py-6 space-y-6">
              {messages.map(msg => (
                <div key={msg.id} className="space-y-3">
                  {msg.role === 'user' ? (
                    <div className="flex justify-end">
                      <div className={`max-w-[85%] sm:max-w-[75%] px-4 py-2.5 rounded-2xl rounded-tr-sm text-[15px] leading-relaxed shadow-sm ${
                        theme === 'dark' ? 'bg-zinc-800 text-zinc-100' : 'bg-zinc-100 border border-zinc-200/80 text-zinc-900'
                      }`}>
                        {msg.content}
                      </div>
                    </div>
                  ) : (
                    <div className="flex gap-3.5 sm:gap-4 items-start group">
                      <div className={`w-7 h-7 rounded-lg border flex items-center justify-center flex-shrink-0 mt-0.5 shadow-2xs ${
                        theme === 'dark' ? 'bg-zinc-900 border-zinc-700' : 'bg-zinc-100 border-zinc-300 text-zinc-800'
                      }`}>
                        <svg width="15" height="15" viewBox="0 0 64 64" fill="none">
                          <path d="M 32 10 L 10 54 L 21 54 L 32 32 L 43 54 L 54 54 Z" fill={theme === 'dark' ? '#FFFFFF' : '#18181b'} fillRule="evenodd" />
                          <circle cx="32" cy="46" r="3" fill={theme === 'dark' ? '#FFFFFF' : '#18181b'} />
                        </svg>
                      </div>

                      <div className="flex-1 overflow-hidden space-y-3">
                        {msg.isStreaming && !msg.content ? (
                          <div className="flex items-center gap-1.5 py-2" aria-label="arkAI is thinking">
                            <span className="w-2 h-2 rounded-full bg-indigo-500 animate-bounce"></span>
                            <span className="w-2 h-2 rounded-full bg-indigo-500 animate-bounce [animation-delay:150ms]"></span>
                            <span className="w-2 h-2 rounded-full bg-indigo-500 animate-bounce [animation-delay:300ms]"></span>
                          </div>
                        ) : (
                          <MarkdownMessage content={msg.content} theme={theme} streaming={!!msg.isStreaming} />
                        )}

                        {msg.followUpSuggestions && msg.followUpSuggestions.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {msg.followUpSuggestions.map((sug, sIdx) => (
                              <button
                                key={sIdx}
                                onClick={() => handleSendMessage(sug)}
                                className={`text-xs px-3 py-1.5 rounded-full border transition-all text-left ${
                                  theme === 'dark'
                                    ? 'bg-zinc-900/60 hover:bg-zinc-800 border-zinc-800 text-zinc-300'
                                    : 'bg-zinc-50 hover:bg-zinc-100 border-zinc-200 text-zinc-800 font-medium shadow-2xs'
                                }`}
                              >
                                {sug}
                              </button>
                            ))}
                          </div>
                        )}

                        {msg.notice && (
                          <div className="flex items-center gap-1.5 text-[11px] text-amber-500">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>{msg.notice}</span>
                          </div>
                        )}

                        {(msg.modelName || msg.modelUsed) && (
                          <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono border-t pt-2 ${theme === 'dark' ? 'border-zinc-800/70 text-zinc-400' : 'border-zinc-200 text-zinc-600'}`}>
                            <Bot className="w-3.5 h-3.5 text-indigo-500" />
                            <span>Model used: <strong className={theme === 'dark' ? 'text-zinc-200' : 'text-zinc-900'}>{msg.modelName || msg.modelUsed}</strong></span>
                            {msg.gatewayName && <span>via {msg.gatewayName}</span>}
                            {msg.modelBadge && <span className="px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-500 border border-indigo-500/20">{msg.modelBadge}</span>}
                            {typeof msg.totalLatencyMs === 'number' && <span>{(msg.totalLatencyMs / 1000).toFixed(1)}s</span>}
                          </div>
                        )}

                        <div className="flex items-center gap-3 text-xs pt-1 flex-wrap opacity-100 lg:opacity-0 lg:group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-150">
                          <button
                            onClick={() => copyText(msg.content, msg.id)}
                            className={`p-1 rounded transition-colors ${
                              theme === 'dark' ? 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/40' : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100'
                            }`}
                            title="Copy response"
                          >
                            {copiedId === msg.id ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                          </button>

                          {msg.source === 'error' && msg.prompt && (
                            <button
                              onClick={() => handleRetryFailed(msg)}
                              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-indigo-500/50 text-indigo-500 font-medium hover:bg-indigo-500/10 transition-all"
                              title="Retry this question"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span>Retry</span>
                            </button>
                          )}
                          <button
                            onClick={() => { if (feedbackState[msg.id] !== 'up') { setFeedbackState(prev => ({ ...prev, [msg.id]: 'up' })); sendFeedback(msg, 'up'); } }}
                            className={`p-1 rounded transition-colors ${
                              feedbackState[msg.id] === 'up'
                                ? 'text-emerald-500'
                                : theme === 'dark'
                                ? 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/40'
                                : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100'
                            }`}
                            title="Good response"
                          >
                            <ThumbsUp className="w-3.5 h-3.5" />
                          </button>

                          <button
                            onClick={() => { if (feedbackState[msg.id] !== 'down') { setFeedbackState(prev => ({ ...prev, [msg.id]: 'down' })); sendFeedback(msg, 'down'); } }}
                            className={`p-1 rounded transition-colors ${
                              feedbackState[msg.id] === 'down'
                                ? 'text-rose-500'
                                : theme === 'dark'
                                ? 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/40'
                                : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100'
                            }`}
                            title="Bad response"
                          >
                            <ThumbsDown className="w-3.5 h-3.5" />
                          </button>

                          <button
                            onClick={() => handleRegenerate(msg)}
                            disabled={regeneratingId === msg.id || !msg.prompt}
                            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-medium transition-all disabled:opacity-50 ${
                              theme === 'dark' ? 'border-zinc-700 text-zinc-200 hover:bg-zinc-800' : 'border-zinc-300 text-zinc-800 hover:bg-zinc-100'
                            }`}
                            title="Regenerate with a different AI model"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${regeneratingId === msg.id ? 'animate-spin' : ''}`} />
                            <span>{regeneratingId === msg.id ? 'Regenerating…' : 'Regenerate'}</span>
                          </button>

                          <div className="relative">
                            <button
                              onClick={() => setDownloadMenuId(downloadMenuId === msg.id ? null : msg.id)}
                              disabled={downloadingId === msg.id}
                              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-medium transition-all disabled:opacity-50 ${
                                theme === 'dark' ? 'border-zinc-700 text-zinc-200 hover:bg-zinc-800' : 'border-zinc-300 text-zinc-800 hover:bg-zinc-100'
                              }`}
                              title="Download this answer"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>{downloadingId === msg.id ? 'Preparing…' : 'Download'}</span>
                              <ChevronDown className="w-3 h-3" />
                            </button>
                            {downloadMenuId === msg.id && (
                              <div className={`absolute left-0 bottom-9 z-20 w-52 rounded-xl border shadow-xl p-1.5 ${theme === 'dark' ? 'bg-zinc-900 border-zinc-700' : 'bg-white border-zinc-200'}`}>
                                <button onClick={() => handleDownloadAnswer(msg, 'pdf')} className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left ${theme === 'dark' ? 'hover:bg-zinc-800 text-zinc-200' : 'hover:bg-zinc-100 text-zinc-800'}`}>
                                  <FileText className="w-4 h-4 text-rose-500" />
                                  <span><span className="block font-medium">Download as PDF</span><span className={`block text-[10px] ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>Branded, logo on every page</span></span>
                                </button>
                                <button onClick={() => handleDownloadAnswer(msg, 'docx')} className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-left ${theme === 'dark' ? 'hover:bg-zinc-800 text-zinc-200' : 'hover:bg-zinc-100 text-zinc-800'}`}>
                                  <FileType className="w-4 h-4 text-blue-500" />
                                  <span><span className="block font-medium">Download as Word</span><span className={`block text-[10px] ${theme === 'dark' ? 'text-zinc-500' : 'text-zinc-500'}`}>Editable .docx with header logo</span></span>
                                </button>
                              </div>
                            )}
                          </div>

                          {msg.latencyMicros ? (
                            <span className={`font-mono text-[11px] flex items-center gap-1 border px-1.5 py-0.5 rounded ${
                              theme === 'dark' ? 'border-zinc-800 text-zinc-400' : 'border-zinc-300 bg-zinc-50 text-zinc-700 font-medium'
                            }`}>
                              <Zap className="w-3 h-3 text-amber-500" />
                              <span>{msg.latencyMicros}μs (Instant)</span>
                            </span>
                          ) : msg.latencyMs ? (
                            <span className={`font-mono text-[11px] flex items-center gap-1 border px-1.5 py-0.5 rounded ${
                              theme === 'dark' ? 'border-zinc-800 text-zinc-400' : 'border-zinc-300 bg-zinc-50 text-zinc-700 font-medium'
                            }`}>
                              <Sparkles className="w-3 h-3 text-indigo-500" />
                              <span>{msg.latencyMs}ms</span>
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {isSending && !streamingId && (
                <div className="flex gap-3.5 sm:gap-4 items-center">
                  <div className={`w-7 h-7 rounded-lg border flex items-center justify-center flex-shrink-0 ${
                    theme === 'dark' ? 'bg-zinc-900 border-zinc-700' : 'bg-zinc-100 border-zinc-300'
                  }`}>
                    <svg width="15" height="15" viewBox="0 0 64 64" fill="none">
                      <path d="M 32 10 L 10 54 L 21 54 L 32 32 L 43 54 L 54 54 Z" fill={theme === 'dark' ? '#FFFFFF' : '#18181b'} fillRule="evenodd" />
                    </svg>
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-zinc-400 font-mono">
                    <span className={`w-1.5 h-1.5 rounded-full ${theme === 'dark' ? 'bg-zinc-400' : 'bg-zinc-600'} animate-pulse`}></span>
                    <span className={`w-1.5 h-1.5 rounded-full ${theme === 'dark' ? 'bg-zinc-400' : 'bg-zinc-600'} animate-pulse delay-150`}></span>
                    <span className={`w-1.5 h-1.5 rounded-full ${theme === 'dark' ? 'bg-zinc-400' : 'bg-zinc-600'} animate-pulse delay-300`}></span>
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        {/* Scroll to bottom (appears when the user scrolls up) */}
        {currentView === 'chat' && showScrollBtn && (
          <button
            onClick={scrollToBottom}
            className={`absolute bottom-32 left-1/2 -translate-x-1/2 z-20 w-8 h-8 rounded-full border shadow-lg flex items-center justify-center transition-all ${theme === 'dark' ? 'bg-zinc-900 border-zinc-700 text-zinc-300 hover:bg-zinc-800' : 'bg-white border-zinc-300 text-zinc-600 hover:bg-zinc-50'}`}
            title="Scroll to bottom"
          >
            <ArrowDown className="w-4 h-4" />
          </button>
        )}

        {/* Persistent Floating Input Bar */}
        <div className="w-full max-w-3xl mx-auto px-4 pb-4 pt-2">
          <form
            onSubmit={e => {
              e.preventDefault();
              handleSendMessage();
            }}
            className={`rounded-2xl border p-2 flex items-end gap-2 shadow-lg transition-all ${
              theme === 'dark'
                ? 'bg-[#141417] border-zinc-800 focus-within:border-indigo-500/60 focus-within:ring-2 focus-within:ring-indigo-500/20'
                : 'bg-white border-zinc-300 focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-500/15'
            }`}
          >
            <textarea
              ref={textareaRef}
              rows={1}
              value={inputQuery}
              onChange={e => { setInputQuery(e.target.value); saveDraft(activeConvId, e.target.value); }}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && settings.enterToSend) {
                  e.preventDefault();
                  handleSendMessage();
                }
              }}
              aria-label="Message arkAI"
              placeholder="Ask arkAI anything..."
              className={`flex-1 resize-none bg-transparent text-[15px] outline-none px-3 py-1.5 max-h-36 ${
                theme === 'dark' ? 'text-zinc-100 placeholder:text-zinc-500' : 'text-zinc-900 placeholder:text-zinc-400'
              }`}
            />

            {streamingId ? (
              <button
                type="button"
                onClick={stopStreaming}
                className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 transition-all ${theme === 'dark' ? 'bg-zinc-100 text-black hover:bg-white' : 'bg-zinc-900 text-white hover:bg-zinc-700'}`}
                title="Stop generating"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
            <button
              type="submit"
              disabled={!inputQuery.trim() || isSending}
              className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 transition-all ${
                inputQuery.trim() && !isSending
                  ? theme === 'dark'
                    ? 'bg-white text-black hover:bg-zinc-200'
                    : 'bg-black text-white hover:bg-zinc-800'
                  : 'bg-zinc-800 text-zinc-500 cursor-not-allowed'
              }`}
              title="Send message"
            >
              <ArrowUp className="w-4 h-4 stroke-[2.5]" />
            </button>
            )}
          </form>

              <p className="text-[11px] text-zinc-400 text-center mt-2">
                arkAI routes every question to the best free model and shows which model answered. Verify important details.
              </p>
            </div>
          </>
        )}
      </main>

      {/* ============================================================== */}
      {/* CONFIRMATION DIALOGS (delete chat / clear all)                  */}
      {/* ============================================================== */}
      {pendingDeleteId && (
        <div className="fixed inset-0 z-[99999] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setPendingDeleteId(null)}>
          <div
            onClick={e => e.stopPropagation()}
            className={`w-full max-w-sm rounded-2xl border p-5 shadow-2xl ${theme === 'dark' ? 'bg-[#121215] border-zinc-800 text-zinc-100' : 'bg-white border-zinc-200 text-zinc-900'}`}
            role="alertdialog" aria-modal="true" aria-label="Delete chat confirmation"
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-full bg-rose-500/10 border border-rose-500/20 flex items-center justify-center flex-shrink-0">
                <AlertTriangle className="w-4.5 h-4.5 text-rose-500" />
              </div>
              <div>
                <h3 className="font-semibold text-sm">Are you sure you want to delete this chat?</h3>
                <p className={`text-xs mt-1 leading-relaxed ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`}>
                  "{conversations.find(c => c.id === pendingDeleteId)?.title || 'This conversation'}" will be permanently deleted. This action cannot be undone.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button
                onClick={() => setPendingDeleteId(null)}
                className={`px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${theme === 'dark' ? 'border-zinc-700 text-zinc-200 hover:bg-zinc-800' : 'border-zinc-300 text-zinc-700 hover:bg-zinc-100'}`}
              >
                Cancel
              </button>
              <button
                onClick={() => performDeleteChat(pendingDeleteId)}
                className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition-colors"
              >
                Delete chat
              </button>
            </div>
          </div>
        </div>
      )}

      {showClearConfirm && (
        <div className="fixed inset-0 z-[99999] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setShowClearConfirm(false)}>
          <div
            onClick={e => e.stopPropagation()}
            className={`w-full max-w-sm rounded-2xl border p-5 shadow-2xl ${theme === 'dark' ? 'bg-[#121215] border-zinc-800 text-zinc-100' : 'bg-white border-zinc-200 text-zinc-900'}`}
            role="alertdialog" aria-modal="true" aria-label="Clear all data confirmation"
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-full bg-rose-500/10 border border-rose-500/20 flex items-center justify-center flex-shrink-0">
                <AlertTriangle className="w-4.5 h-4.5 text-rose-500" />
              </div>
              <div>
                <h3 className="font-semibold text-sm">Clear all conversations and reset settings?</h3>
                <p className={`text-xs mt-1 leading-relaxed ${theme === 'dark' ? 'text-zinc-400' : 'text-zinc-600'}`}>
                  Every chat and your saved settings will be removed from this browser. This action cannot be undone.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button
                onClick={() => setShowClearConfirm(false)}
                className={`px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${theme === 'dark' ? 'border-zinc-700 text-zinc-200 hover:bg-zinc-800' : 'border-zinc-300 text-zinc-700 hover:bg-zinc-100'}`}
              >
                Cancel
              </button>
              <button
                onClick={performClearAll}
                className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition-colors"
              >
                Clear everything
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
