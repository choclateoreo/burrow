import test from 'node:test';
import assert from 'node:assert/strict';
import { sync } from '../relay/sync.js';
import { saveAccount, loadAccount } from '../web/sync.js';

test('keys are stored unreadable and come back only with the right password', async t => {
  process.env.KV_REST_API_URL = 'https://redis.test';
  process.env.KV_REST_API_TOKEN = 'placeholder';
  const store = new Map();
  let visitor = 0;
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    if (url !== 'https://redis.test') return sync(new Request(url, { ...o, headers: { ...o.headers, 'x-real-ip': String(++visitor) } }));
    const [op, key, value, flag] = JSON.parse(o.body);
    let result = store.get(key) ?? null;
    if (op === 'SET') { result = flag === 'NX' && store.has(key) ? null : 'OK'; if (result) store.set(key, value); }
    if (op === 'INCR') { result = Number(store.get(key) ?? 0) + 1; store.set(key, result); }
    return Response.json({ result });
  });
  const settings = { apiKey: 'gsk_secret' };
  await saveAccount('noah', 'long enough password', settings);
  assert.doesNotMatch(JSON.stringify([...store]), /gsk_secret|long enough/);
  assert.deepEqual(await loadAccount('noah', 'long enough password'), settings);
  await assert.rejects(loadAccount('noah', 'not the password!'), /Wrong name or password/);
  await assert.rejects(saveAccount('noah', 'someone else here', settings), /name is taken/);
  assert.deepEqual(await loadAccount('noah', 'long enough password'), settings);
  await assert.rejects(saveAccount('noah', 'short', settings), /at least 10/);
  for (let i = 0; i < 8; i++) await assert.rejects(loadAccount('noah', 'not the password!'));
  await assert.rejects(loadAccount('noah', 'long enough password'), /an hour/);
});
