import test from 'node:test';
import assert from 'node:assert/strict';
import { chat, models, preflight, cleanRequest } from '../relay/relay.js';

const messages = [{ role: 'user', content: 'hi' }];
const post = (body, headers = {}) => new Request('https://relay.test/api/chat/completions', { method: 'POST', body: JSON.stringify(body), headers });

test('only free models and known fields pass', () => {
  for (const model of ['openai/gpt-5', 'a/b:free:paid', 'a/b:free,x/y', null]) assert.throws(() => cleanRequest({ model, messages }));
  const out = cleanRequest({ model: 'a/b:free', messages, max_tokens: 1e9, models: ['x/paid'], plugins: [{}], reasoning: { effort: 'high' } });
  assert.deepEqual(out, { models: ['a/b:free', ...out.models.slice(1)], messages, max_tokens: 8192, stream: true, reasoning: { effort: 'high' } });
  assert.ok(out.models.length > 1 && out.models.every(id => id.endsWith(':free')));
  assert.equal(new Set(cleanRequest({ model: out.models[1], messages }).models).size, 2);
  assert.throws(() => cleanRequest({ model: 'a/b:free', messages: [{ role: 'user', content: [{}] }] }));
});

test('origins, missing key, upstream errors and rate limit', async t => {
  assert.equal(preflight(new Request('https://relay.test/', { headers: { origin: 'https://evil.test' } })).status, 403);
  assert.equal(preflight(new Request('https://relay.test/', { headers: { origin: 'app://burrow' } })).status, 204);
  delete process.env.OPENROUTER_API_KEY;
  assert.equal((await models(new Request('https://relay.test/'))).status, 503);
  process.env.OPENROUTER_API_KEY = 'placeholder';
  t.mock.method(console, 'error', () => {});
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('secret detail', { status: 401 }));
  const ok = { model: 'a/b:free', messages };
  const failed = await chat(post(ok, { 'x-real-ip': '1' }));
  assert.equal(failed.status, 502);
  assert.doesNotMatch(await failed.text(), /secret/);
  upstream.mock.mockImplementation(async () => new Response('data: [DONE]\n\n'));
  assert.equal(await (await chat(post(ok, { 'x-real-ip': '2' }))).text(), 'data: [DONE]\n\n');
  assert.equal(upstream.mock.calls.at(-1).arguments[1].headers.Authorization, 'Bearer placeholder');
  const codes = [];
  for (let i = 0; i < 16; i++) codes.push((await chat(post(ok, { 'x-real-ip': '3' }))).status);
  assert.deepEqual(codes.slice(-2), [200, 429]);
});

test('the model list has the shape the website expects, free models only', async t => {
  process.env.OPENROUTER_API_KEY = 'placeholder';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [
    { id: 'a/b:free', name: 'B', context_length: 1000, pricing: {} }, { id: 'a/paid', name: 'P' }, { id: '~a/latest:free', name: 'L' }] }));
  const res = await models(new Request('https://relay.test/'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { data: [{ id: 'a/b:free', name: 'B', context_length: 1000, vision: false }] });
});

test('a used-up key hands over to the next one', async t => {
  process.env.OPENROUTER_API_KEY = 'first, second';
  t.mock.method(console, 'error', () => {});
  const upstream = t.mock.method(globalThis, 'fetch', async (url, o) => o.headers.Authorization === 'Bearer first'
    ? new Response('{}', { status: 429 }) : new Response('data: [DONE]\n\n'));
  const res = await chat(post({ model: 'a/b:free', messages }, { 'x-real-ip': '9' }));
  assert.equal(res.status, 200);
  assert.deepEqual(upstream.mock.calls.map(c => c.arguments[1].headers.Authorization), ['Bearer first', 'Bearer second']);
});

test('the daily limit is named, so the app does not wait for it', async t => {
  process.env.OPENROUTER_API_KEY = 'placeholder';
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response('{"error":{"message":"Rate limit exceeded: free-models-per-day"}}', { status: 429 }));
  assert.match(await (await chat(post({ model: 'a/b:free', messages }, { 'x-real-ip': '10' }))).text(), /used up for today/);
});

test('the Groq key answers when OpenRouter cannot, and stays on the server', async t => {
  process.env.OPENROUTER_API_KEY = 'placeholder';
  process.env.GROQ_API_KEY = 'groq-placeholder';
  t.after(() => delete process.env.GROQ_API_KEY);
  t.mock.method(console, 'error', () => {});
  const upstream = t.mock.method(globalThis, 'fetch', async url => url.includes('groq')
    ? new Response('data: [DONE]\n\n') : new Response('{}', { status: 429 }));
  const res = await chat(post({ model: 'a/b:free', messages }, { 'x-real-ip': '20' }));
  assert.equal(res.status, 200);
  assert.doesNotMatch(await res.text(), /placeholder/);
  assert.equal(upstream.mock.calls.at(-1).arguments[1].headers.Authorization, 'Bearer groq-placeholder');
  const long = [{ role: 'user', content: 'x'.repeat(20_000) }];
  assert.equal((await chat(post({ model: 'a/b:free', messages: long }, { 'x-real-ip': '21' }))).status, 429);
});

test('the shared model is listed only with a Groq key, and goes straight to Groq', async t => {
  process.env.OPENROUTER_API_KEY = 'placeholder';
  const upstream = t.mock.method(globalThis, 'fetch', async url => url.endsWith('/models')
    ? Response.json({ data: [] }) : new Response('data: [DONE]\n\n'));
  const listed = async () => (await (await models(new Request('https://relay.test/'))).json()).data.map(m => m.id);
  assert.deepEqual(await listed(), []);
  process.env.GROQ_API_KEY = 'groq-placeholder';
  t.after(() => delete process.env.GROQ_API_KEY);
  assert.deepEqual(await listed(), ['burrow/shared:free']);
  assert.equal((await chat(post({ model: 'burrow/shared:free', messages }, { 'x-real-ip': '30' }))).status, 200);
  assert.match(upstream.mock.calls.at(-1).arguments[0], /groq/);
});
