/**
 * arkAI Test Suite: Adaptive Layer (TS mirror of api/adaptive.py)
 * Circuit breaker benching, learning scoreboard win-rates, retry-after
 * parsing, and the 7-model v5 pool rankings.
 */

import { isBenched, recordFailure, recordSuccess, recordFeedback, winrate, applyLearning } from '../src/adaptive.ts';
import { rankedModelsForIntent, MODEL_CATALOG, parseRetryAfter, FIRST_TOKEN_MS, PATIENCE_MAX_S } from '../src/orchestrator.ts';

export async function runAdaptiveLearningTests(): Promise<{ name: string; passed: boolean; details?: string }[]> {
  const results = [];

  results.push({
    name: 'v6 pruned pool has 4 free logical models across 4 families',
    passed: MODEL_CATALOG.length === 4 && new Set(MODEL_CATALOG.map(m => m.providerFamily)).size >= 4,
    details: MODEL_CATALOG.map(m => m.id).join(', '),
  });

  const code = rankedModelsForIntent('code').map(m => m.id);
  results.push({
    name: 'Code ranking: Pollinations anchor first, Codestral second (v6 probe evidence)',
    passed: code[0] === 'pollinations/gpt-oss-20b' && code[1] === 'llm7/codestral' && code.length === 4,
    details: code.join(' > '),
  });

  const mid = 'test/bench-model';
  recordFailure(mid); recordFailure(mid);
  const notYet = !isBenched(mid);
  recordFailure(mid);
  const benched = isBenched(mid);
  recordSuccess(mid);
  results.push({
    name: 'Circuit breaker benches a model after 3 straight failures, success resets',
    passed: notYet && benched && !isBenched(mid),
    details: 'Bench window: 180s per warm instance',
  });

  for (let i = 0; i < 6; i++) {
    await recordFeedback('general', 'llm7/glm-5.3-flash', 'up');
    await recordFeedback('general', 'pollinations/gpt-oss-20b', 'down');
  }
  const reordered = applyLearning('general', rankedModelsForIntent('general'));
  results.push({
    name: 'Learning scoreboard re-ranks models by observed win-rate',
    passed: winrate('general', 'llm7/glm-5.3-flash') > 0.5
      && winrate('general', 'pollinations/gpt-oss-20b') < 0.5
      && reordered[0].id === 'llm7/glm-5.3-flash',
    details: `GLM winrate ${winrate('general', 'llm7/glm-5.3-flash').toFixed(2)} vs GPT-OSS ${winrate('general', 'pollinations/gpt-oss-20b').toFixed(2)}`,
  });

  results.push({
    name: 'Retry-after patience parses gateway quota messages',
    passed: parseRetryAfter('{"error":{"message":"Daily token quota exceeded. Retry after 16 seconds."}}') === 16
      && parseRetryAfter('{"retry_after": 7}') === 7
      && parseRetryAfter('HTTP 500 boom') === 0,
    details: 'One bounded retry (max 20s) per request, with a status event to the UI',
  });

  results.push({
    name: 'Latency discipline constants: 7s first-token deadline, patience capped at 12s',
    passed: FIRST_TOKEN_MS === 7000 && PATIENCE_MAX_S === 12,
    details: 'A stalling model is abandoned and the cascade moves on instead of waiting out a 30-45s timeout',
  });

  return results;
}
