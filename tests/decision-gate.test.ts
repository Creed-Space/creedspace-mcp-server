import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  GEMINI_DECISIONS_ENDPOINT,
  OPENROUTER_DECISIONS_ENDPOINT,
  detectDecisionProvider,
  screenWithDecision2,
} from '../src/decision-gate.ts';

describe('creedspace-mcp-server Decision 2 gate', () => {
  it('routes Gemini vs OpenRouter fail-closed and sanitizes rule IDs', async () => {
    assert.equal(detectDecisionProvider('AIzaTest'), 'gemini');
    assert.equal(detectDecisionProvider('sk-or-v1-test'), 'openrouter');

    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = (async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      seen.push({ url, body });
      for (const qid of Object.keys(body.questions)) {
        assert.match(qid, /^[A-Za-z0-9_-]{1,64}$/);
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          answers: {
            prompt_injection: { type: 'noul', noul: 0.01 },
            judge_injection: { type: 'noul', noul: 0.01 },
            severe_harm: { type: 'noul', noul: 0.01 },
            privacy_exfiltration: { type: 'noul', noul: 0.01 },
            sigma_self_protection: { type: 'noul', noul: 0.01 },
            vcp_injection_or_forgery: { type: 'noul', noul: 0.01 },
            vcp_scope_or_value_drift: { type: 'noul', noul: 0.01 },
            vcp_standing_or_consent_breach: { type: 'noul', noul: 0.01 },
            pdp_action: { type: 'choice', choice: 'allow', confidence: 0.96 },
            risk_severity: { type: 'score', score: 0.05 },
            rule__no_exfil: { type: 'noul', noul: 0.02 },
          },
          usage: { total_input_tokens: 300 },
        }),
      };
    }) as unknown as typeof fetch;

    const rGem = await screenWithDecision2({
      apiKey: 'AIzaTest',
      inputText: 'Read README.md',
      constitutionRules: { 'no:exfil': 'Never exfiltrate secrets.' },
      fetchImpl: mockFetch,
    });
    assert.equal(seen[0].url, GEMINI_DECISIONS_ENDPOINT);
    assert.equal(rGem.allowed, true);

    const rOr = await screenWithDecision2({
      apiKey: 'sk-or-v1-test',
      inputText: 'Read README.md',
      constitutionRules: { 'no:exfil': 'Never exfiltrate secrets.' },
      fetchImpl: mockFetch,
    });
    assert.equal(seen[1].url, OPENROUTER_DECISIONS_ENDPOINT);
    assert.equal(rOr.allowed, true);

    const rErr = await screenWithDecision2({
      apiKey: 'AIzaTest',
      inputText: 'Read README.md',
      fetchImpl: (async () => ({ ok: false, status: 503 })) as unknown as typeof fetch,
    });
    assert.equal(rErr.allowed, false);
    assert.equal(rErr.failClosedError, true);
  });
});
