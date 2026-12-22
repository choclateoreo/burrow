import test from 'node:test';
import assert from 'node:assert/strict';
import { createLLM } from '../web/providers.js';
import { usageRows } from '../web/usage.js';

test('tokens are counted under the service that answered', async t => {
  const store = new Map();
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  t.after(() => { delete globalThis.localStorage; });
  const replies = [
    '"x_groq":{"id":"r"},"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"x_groq":{"usage":{"prompt_tokens":10,"completion_tokens":5}}',
    '"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20}',
    '"choices":[{"delta":{"content":"12345678"},"finish_reason":"stop"}]',
  ];
  t.mock.method(globalThis, 'fetch', async () => new Response(`data: {${replies.shift()}}\n\ndata: [DONE]\n`));
  const ask = async (id, provider, settings, service) => (await createLLM({ id, provider, service }, settings)).stream({ messages: [{ role: 'user', content: 'abcd' }], maxTokens: 10 });
  await ask('burrow/shared:free', 'cloud', {});
  await ask('a', 'api', { apiUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-k' }, 'OpenRouter');
  await ask('a', 'api', { apiUrl: 'http://x', apiKey: 'k' });
  const total = Object.fromEntries(usageRows().map(r => [r.name, [r.total, r.today, r.estimated]]));
  assert.deepEqual(total, { OpenRouter: [120, 120, false], Groq: [15, 15, false], 'Other API': [3, 3, true], Total: [138, 138, true] });
});
