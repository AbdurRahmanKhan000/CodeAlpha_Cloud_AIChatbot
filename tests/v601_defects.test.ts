/**
 * arkAI v6.0.1 defect regressions (owner screenshot 2026-12-25 23:03 PKT):
 * single-attempt "all models busy", kept-answer label mismatch, identity.
 */
import { executeOrchestratedChat, rankedModelsForIntent, withIdentity, ARKAI_IDENTITY, HOUSE_KEYS } from '../src/orchestrator.ts';
import { recordFailure, recordSuccess, isBenched, recordRequestOutcome, reliabilitySnapshot } from '../src/adaptive.ts';
import { restoreKeptAnswer, SYSTEM_PRESETS } from '../src/settings.ts';

type R = { name: string; passed: boolean; details?: string };

export async function runV601Tests(): Promise<R[]> {
  const results: R[] = [];
  const ranked = rankedModelsForIntent('general', [], 'auto');
  for (const m of ranked) recordSuccess(m.id);
  // Bench every route except the first (the screenshot state).
  for (const m of ranked.slice(1)) {
    recordFailure(m.id); recordFailure(m.id); recordFailure(m.id);
  }
  const attempts: string[] = [];
  const realFetch = globalThis.fetch;
  (globalThis as any).fetch = async (_url: string, init: any) => {
    attempts.push(JSON.parse(init.body).model);
    return { status: 429, json: async () => ({ error: { message: 'quota retry after 99999' } }) };
  };
  try {
    const result: any = await executeOrchestratedChat({
      messages: [{ role: 'user', content: 'hello there friend' }], intent: 'general',
    });
    results.push({
      name: 'v6.0.1: all-but-one benched still attempts every route before busy (never 1 attempt)',
      passed: result.status === 'exhausted' && attempts.length === ranked.length && attempts.length > 1
        && ranked.slice(1).every(m => isBenched(m.id) || attempts.includes(m.upstreamModel)),
      details: `attempts=${attempts.length} routes=${ranked.length} msg=${result.response}`,
    });
    results.push({
      name: 'v6.0.1: busy message tried-count is accurate',
      passed: result.response.includes(`tried ${attempts.length} model route(s)`)
        && result.failover_count === attempts.length
        && result.tried_models.length === attempts.length,
      details: result.response,
    });
  } finally {
    (globalThis as any).fetch = realFetch;
    for (const m of ranked) recordSuccess(m.id);
  }

  const prev = {
    content: 'My name is Nemotron (kept text)', modelUsed: 'llm7/nemotron-3-nano',
    modelName: 'Nemotron 3 Nano', modelBadge: 'Fast Reasoning', gatewayName: 'LLM7',
    source: 'ai', intent: 'general', triedModels: ['llm7/nemotron-3-nano'],
    nextModel: null, totalLatencyMs: 2000,
  };
  const kept = restoreKeptAnswer(prev, 'Other models are busy right now, so your previous answer was kept.');
  results.push({
    name: 'v6.0.1: kept answer restores the label of the model that produced the text',
    passed: kept.content === prev.content && kept.modelUsed === 'llm7/nemotron-3-nano'
      && kept.modelName === 'Nemotron 3 Nano' && kept.gatewayName === 'LLM7'
      && kept.isStreaming === false && kept.notice.includes('kept'),
  });

  const eff = withIdentity([{ role: 'user', content: 'who are you?' }], 'Be concise.');
  results.push({
    name: 'v6.0.1: identity instruction is first in every system prompt',
    passed: eff[0].role === 'system' && eff[0].content.startsWith(ARKAI_IDENTITY)
      && eff[0].content.includes('Never claim to be Nemotron')
      && eff[0].content.includes('Be concise.')
      && Object.values(SYSTEM_PRESETS).every(p => p.includes('arkAI') && p.includes('never claim')),
  });
  const oldGroq = HOUSE_KEYS.groq;
  HOUSE_KEYS.groq = 'test-key-not-real';
  try {
    const withHouse = rankedModelsForIntent('general', [], 'auto');
    const firstHouse = withHouse.findIndex(m => m.gateway.startsWith('house_'));
    results.push({
      name: 'v6.0.1: quota-conserving order - free routes first, booster rescue last',
      passed: firstHouse > 0 && withHouse[0].gateway === 'pollinations'
        && withHouse.slice(0, firstHouse).every(m => !m.gateway.startsWith('house_'))
        && !rankedModelsForIntent('general', [], 'fast')[0].gateway.startsWith('house_'),
      details: withHouse.map(m => m.id).join(' > '),
    });
  } finally { HOUSE_KEYS.groq = oldGroq; }

  const before = reliabilitySnapshot();
  recordRequestOutcome(true, 'pollinations');
  recordRequestOutcome(false);
  const after = reliabilitySnapshot();
  results.push({
    name: 'v6.0.1: reliability counters measure success rate vs 95% target',
    passed: after.requests === before.requests + 2 && after.successes === before.successes + 1
      && after.busy === before.busy + 1 && after.target_success_rate === 0.95
      && after.success_rate !== null,
  });
  return results;
}
