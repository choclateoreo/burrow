// Lets visitors use free OpenRouter models without seeing the owner's key.
// The key lives only in the server's OPENROUTER_API_KEY variable.
const UPSTREAM = 'https://openrouter.ai/api/v1';
const FREE = /^[\w.-]+\/[\w.-]+:free$/;
// Free models are often full. OpenRouter tries these, in order, when the chosen one cannot answer.
// shortcut: a fixed list, update it when either model leaves the free tier.
const BACKUPS = ['meta/muse-ember-1.1:free', 'nvidia/nemotron-3-ultra-550b-a55b:free'];
// The owner's Groq key, if set, answers when OpenRouter cannot. Its free plan holds only a little text a minute.
const GROQ = { url: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-120b', maxChars: 15_000, maxTokens: 2000 };
// Listed in the model menu when there is a Groq key. context_length keeps the app's requests under maxChars.
const SHARED = { id: 'burrow/shared:free', name: 'Burrow (shared, nothing to set up)', context_length: 6000 };
const MAX_BODY = 400_000;
const MAX_TOKENS = 8192;
const PER_MINUTE = 15;

const allowedOrigins = () => ['app://burrow', 'https://choclateoreo.github.io', 'https://burrow-f3x.pages.dev', ...(process.env.ALLOWED_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean)];

// Returns the origin to allow, or null. Same-site requests may carry no Origin header.
export function checkOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin || origin === new URL(request.url).origin) return origin ?? '';
  return allowedOrigins().includes(origin) ? origin : null;
}

export function reply(status, body, origin, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin',
      ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}), ...headers,
    },
  });
}

export const fail = (status, message, origin) => reply(status, JSON.stringify({ error: { message } }), origin);

// shortcut: counts per server instance, move to a shared store if one visitor keeps using up the daily quota.
const visits = new Map();
export function tooMany(ip, now = Date.now()) {
  if (visits.size > 5000) visits.clear();
  const recent = (visits.get(ip) ?? []).filter(t => now - t < 60_000);
  recent.push(now);
  visits.set(ip, recent);
  return recent.length > PER_MINUTE;
}

const MAX_SENT = 3_500_000; // with pictures; the text alone still has to fit MAX_BODY
const PICTURE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const isPart = p => (p?.type === 'text' && typeof p.text === 'string') || (p?.type === 'image_url' && typeof p.image_url?.url === 'string' && PICTURE.test(p.image_url.url));
const isText = m => m && ['system', 'user', 'assistant'].includes(m.role)
  && (typeof m.content === 'string' || (m.role === 'user' && Array.isArray(m.content) && m.content.length > 0 && m.content.every(isPart)));
const cleanPart = p => p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: p.image_url.url } };
const hasPicture = messages => messages.some(m => Array.isArray(m.content));
const textSize = messages => messages.flatMap(m => m.content).reduce((n, c) => n + (typeof c === 'string' ? c : c.text ?? '').length, 0);

// Only known fields are passed on, so nobody can use the key for paid models or extras.
export function cleanRequest(input) {
  if (typeof input?.model !== 'string' || !FREE.test(input.model)) throw new Error('Only free models are available here.');
  if (!Array.isArray(input.messages) || !input.messages.length || !input.messages.every(isText)) throw new Error('Messages are missing or malformed.');
  const wanted = Number.isInteger(input.max_tokens) && input.max_tokens > 0 ? input.max_tokens : 2048;
  const effort = input.reasoning?.effort;
  return {
    // The backups may not see pictures.
    models: hasPicture(input.messages) ? [input.model] : [input.model, ...BACKUPS.filter(id => id !== input.model)],
    messages: input.messages.map(({ role, content }) => ({ role, content: typeof content === 'string' ? content : content.map(cleanPart) })),
    max_tokens: Math.min(wanted, MAX_TOKENS),
    stream: true,
    ...(['low', 'medium', 'high'].includes(effort) ? { reasoning: { effort } } : {}),
  };
}

// Returns a good Groq reply, or null to keep the OpenRouter answer.
async function askGroq({ messages, max_tokens }, signal) {
  const key = process.env.GROQ_API_KEY;
  if (!key || hasPicture(messages) || textSize(messages) > GROQ.maxChars) return null;
  const res = await fetch(GROQ.url, {
    method: 'POST', signal, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: GROQ.model, messages, max_tokens: Math.min(max_tokens, GROQ.maxTokens), stream: true, reasoning_effort: 'low' }),
  }).catch(() => null);
  if (res && !res.ok) console.error('Groq', res.status, (await res.text()).slice(0, 300));
  return res?.ok ? res : null;
}

export function preflight(request) {
  const origin = checkOrigin(request);
  if (origin === null) return fail(403, 'This site may not use this relay.');
  return new Response(null, { status: 204, headers: {
    'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST', Vary: 'Origin',
    'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400',
  } });
}

export async function models(request) {
  const origin = checkOrigin(request);
  if (origin === null) return fail(403, 'This site may not use this relay.');
  if (!process.env.OPENROUTER_API_KEY) return fail(503, 'The cloud models are not set up yet.', origin);
  const res = await fetch(`${UPSTREAM}/models`).catch(() => null);
  if (!res?.ok) return fail(502, 'The model service did not answer.', origin);
  const { data } = await res.json();
  const free = data.filter(m => FREE.test(m.id) && m.architecture?.output_modalities?.includes('text') !== false)
    .map(m => ({ id: m.id, name: m.name, context_length: m.context_length,
      vision: !!m.architecture?.input_modalities?.includes('image') }));
  if (process.env.GROQ_API_KEY) free.push(SHARED);
  return reply(200, JSON.stringify({ data: free }), origin, { 'Cache-Control': 'public, s-maxage=600' });
}

export async function chat(request) {
  const origin = checkOrigin(request);
  if (origin === null) return fail(403, 'This site may not use this relay.');
  // Several keys may be given, separated by commas; the next one is used when one is refused or used up.
  const keys = (process.env.OPENROUTER_API_KEY ?? '').split(/[\s,]+/).filter(Boolean);
  if (!keys.length) return fail(503, 'The cloud models are not set up yet.', origin);
  if (tooMany(request.headers.get('x-real-ip') ?? 'unknown')) return fail(429, 'Too many requests. Wait a minute.', origin);
  let body;
  try {
    const text = await request.text();
    if (text.length > MAX_SENT) return fail(413, 'The conversation is too long. Use /compact.', origin);
    body = cleanRequest(JSON.parse(text));
    if (textSize(body.messages) > MAX_BODY) return fail(413, 'The conversation is too long. Use /compact.', origin);
  } catch (e) {
    return fail(400, e instanceof SyntaxError ? 'Not valid JSON.' : e.message, origin);
  }
  if (body.models[0] === SHARED.id) {
    const shared = await askGroq(body, request.signal);
    return shared ? reply(200, shared.body, origin, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      : fail(429, 'The shared Burrow model is busy, full for today, or this chat is too long for it. Choose another model.', origin);
  }
  let res;
  try {
    for (const key of keys) {
      res = await fetch(`${UPSTREAM}/chat/completions`, {
        method: 'POST', body: JSON.stringify(body), signal: request.signal,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'Burrow' },
      });
      if (![401, 402, 429].includes(res.status)) break;
    }
  } catch {
    return fail(502, 'The model service did not answer.', origin);
  }
  if (!res.ok) res = await askGroq(body, request.signal) ?? res;
  if (res.status === 429) {
    const why = await res.text();
    console.error('OpenRouter 429', why.slice(0, 300));
    if (/per-day/i.test(why)) return fail(429, 'The shared free limit is used up for today. Add your own API key in Settings, or choose a model in this browser.', origin);
    return fail(429, 'This free model is busy. Try another model.', origin);
  }
  if (!res.ok) {
    console.error('OpenRouter', res.status, (await res.text()).slice(0, 300)); // may mention the account: log, do not forward
    return fail(502, 'The model service refused the request. Try another model.', origin);
  }
  return reply(200, res.body, origin, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
}
