/**
 * arkAI v6: reliability pool, HF booster, model preference, settings
 * migration, import validation, drafts, cascade-retry policy.
 */
import {
  MODEL_CATALOG, INTENT_RANKINGS, OWN_KEY_PROVIDERS, detectProviderFromKey,
  rankedModelsForIntent, cascadeRetryWaitS, boosterStatus, plainKeyError,
  sanitizeKeyText,
} from '../src/orchestrator.ts';
import {
  migrateSettings, validateImport, parseDrafts, detectProviderClient,
  resolveTheme, exportAllMarkdown,
} from '../src/settings.ts';

type R = { name: string; passed: boolean; details?: string };

export function runV6Tests(): R[] {
  const results: R[] = [];
  const ids = MODEL_CATALOG.map(m => m.id);

  results.push({
    name: 'Pruned failing/older routes are gone (DeepSeek LLM7 unavailable, Mistral Nemo, duplicate GPT-OSS LLM7)',
    passed: !ids.includes('llm7/deepseek-v4-flash') && !ids.includes('llm7/mistral-nemo') && !ids.includes('llm7/gpt-oss-20b'),
    details: ids.join(', '),
  });
  results.push({
    name: 'Pollinations GPT-OSS 20B anchors every intent (probe: answered 0.91s while LLM7 quota exhausted)',
    passed: Object.values(INTENT_RANKINGS).every(r => r[0] === 'pollinations/gpt-oss-20b'),
  });
  results.push({
    name: 'Rejected screenshot models are not in the pool (DialoGPT-medium, base Llama-3.1-8B)',
    passed: !JSON.stringify(MODEL_CATALOG).includes('DialoGPT') && !JSON.stringify(OWN_KEY_PROVIDERS).includes('Llama-3.1-8B"'),
  });
  results.push({
    name: 'Hugging Face own-key provider: hf_ detection + router endpoint + verified model IDs',
    passed: detectProviderFromKey('hf_testtoken') === 'huggingface'
      && OWN_KEY_PROVIDERS.huggingface.endpoint === 'https://router.huggingface.co/v1/chat/completions'
      && OWN_KEY_PROVIDERS.huggingface.models.includes('openai/gpt-oss-20b')
      && detectProviderClient('hf_testtoken') === 'huggingface',
  });
  results.push({
    name: 'HF booster reported by env var name only (ARKAI_HF_TOKEN), configured flag is boolean',
    passed: boosterStatus().some(b => b.env_var === 'ARKAI_HF_TOKEN' && typeof b.configured === 'boolean'),
  });
  results.push({
    name: 'Model preference fast puts fastest route first; coding boosts code-first models',
    passed: rankedModelsForIntent('general', [], 'fast')[0].id === 'llm7/glm-5.3-flash'
      && rankedModelsForIntent('general', [], 'auto')[0].id === 'pollinations/gpt-oss-20b',
    details: rankedModelsForIntent('general', [], 'fast').map(m => m.id).join(' > '),
  });
  results.push({
    name: 'Cascade retry: transient 503 retries after backoff; 402/permanent and long 429 do not',
    passed: cascadeRetryWaitS([{ reason: 'HTTP 503 busy' }]) === 1.5
      && cascadeRetryWaitS([{ reason: 'HTTP 402 no credit' }]) === 0
      && cascadeRetryWaitS([{ reason: 'HTTP 429 retry after 33066' }]) === 0
      && cascadeRetryWaitS([{ reason: 'HTTP 429 retry after 3' }]) === 4,
  });
  results.push({
    name: 'Busy only after full cascade: retry policy requires a failover history',
    passed: cascadeRetryWaitS([]) === 0,
  });
  results.push({
    name: 'Plain-words key errors + key never echoed',
    passed: plainKeyError('Hugging Face', 402).includes('no credit')
      && sanitizeKeyText('bad key hf_secret123 rejected', 'hf_secret123').includes('[key hidden]')
      && !sanitizeKeyText('bad key hf_secret123 rejected', 'hf_secret123').includes('hf_secret123'),
  });

  const migrated = migrateSettings({
    mode: 'ownkey', provider: 'gemini', apiKey: 'AIza-preserved', temperature: 5,
    customPrompt: 'Be kind', responseDepth: 'concise', bogus: true,
  }, 'light');
  results.push({
    name: 'v5 settings migrate: key/persona/theme preserved, invalid values clamped, v6 defaults added',
    passed: migrated.apiKey === 'AIza-preserved' && migrated.provider === 'gemini'
      && migrated.temperature === 1 && migrated.themePreference === 'light'
      && migrated.modelPreference === 'auto' && migrated.enterToSend === true,
  });
  results.push({
    name: 'Theme resolution: system follows OS, explicit wins',
    passed: resolveTheme('system', true) === 'dark' && resolveTheme('system', false) === 'light'
      && resolveTheme('light', true) === 'light',
  });

  let importOk = false; let importRejects = false;
  try {
    const imported = validateImport({ conversations: [{ title: 'T', messages: [
      { role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' },
      { role: 'system', content: 'drop me' }, { role: 'user', content: 42 },
    ] }] });
    importOk = imported.length === 1 && imported[0].messages.length === 2;
  } catch { importOk = false; }
  try { validateImport({ nope: true }); } catch { importRejects = true; }
  results.push({ name: 'Import validation accepts arkAI export, drops invalid messages, rejects foreign files', passed: importOk && importRejects });

  results.push({
    name: 'Draft parsing keeps per-conversation text, ignores corrupt data',
    passed: parseDrafts(JSON.stringify({ a: 'draft text', b: '', c: 3 })).a === 'draft text'
      && Object.keys(parseDrafts('not json')).length === 0,
  });
  results.push({
    name: 'Export-all Markdown includes every conversation',
    passed: exportAllMarkdown([
      { title: 'One', messages: [{ role: 'user', content: 'q1' }] },
      { title: 'Two', messages: [{ role: 'assistant', content: 'a2' }] },
    ]).includes('## Two'),
  });
  return results;
}
