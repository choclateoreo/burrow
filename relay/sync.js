// Accounts that carry a visitor's keys between devices. The keys are encrypted in the browser
// (web/sync.js), so this only ever stores unreadable text and a hash of the password proof.
import { checkOrigin, reply, fail, tooMany } from './relay.js';

const NAME = /^[a-z0-9_-]{3,32}$/;
const MAX_DATA = 4000;
const PER_HOUR = 10; // wrong passwords per name; also slows guessing across server instances

const config = () => ({
  url: process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN,
});

async function redis(...command) {
  const { url, token } = config();
  const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(command) });
  if (!res.ok) throw new Error(`Redis ${res.status}`);
  return (await res.json()).result;
}

const hash = async text => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex');

export async function sync(request) {
  const origin = checkOrigin(request);
  if (origin === null) return fail(403, 'This site may not use this relay.');
  if (!config().url || !config().token) return fail(503, 'Accounts are not set up yet.', origin);
  if (tooMany(`sync:${request.headers.get('x-real-ip') ?? 'unknown'}`)) return fail(429, 'Too many tries. Wait a minute.', origin);
  let input;
  try {
    const text = await request.text();
    input = text.length <= MAX_DATA + 500 ? JSON.parse(text) : null;
  } catch { input = null; }
  const { action, name, proof, data } = input ?? {};
  const saving = action === 'save';
  if (!(saving || action === 'load') || typeof name !== 'string' || !NAME.test(name) || typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof)
    || (saving && (typeof data !== 'string' || !data || data.length > MAX_DATA))) return fail(400, 'That request is not valid.', origin);
  try {
    const misses = `miss:${name}`;
    if (Number(await redis('GET', misses)) >= PER_HOUR) return fail(429, 'Too many wrong passwords for this name. Try again in an hour.', origin);
    const hashed = await hash(proof);
    const record = JSON.stringify({ proof: hashed, data });
    // NX: a new name is created only if nobody else has it.
    if (saving && await redis('SET', `user:${name}`, record, 'NX')) return reply(200, '{}', origin);
    const stored = JSON.parse(await redis('GET', `user:${name}`) ?? 'null');
    if (stored?.proof !== hashed) {
      if (await redis('INCR', misses) === 1) await redis('EXPIRE', misses, 3600);
      return fail(401, saving ? 'That name is taken, or the password is wrong.' : 'Wrong name or password.', origin);
    }
    if (saving) await redis('SET', `user:${name}`, record);
    return reply(200, JSON.stringify(saving ? {} : { data: stored.data }), origin);
  } catch (e) {
    console.error('sync', e.message);
    return fail(502, 'The account service did not answer.', origin);
  }
}
