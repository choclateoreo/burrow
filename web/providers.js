// Model backends: the shared cloud relay, WebLLM in the browser, a local Ollama server, or any OpenAI-compatible API.
import { CLOUD_URL } from './config.js';
import { abortable } from './workspace.js';
import { fitContext } from './core.js';
import { countUsage } from './usage.js';

const DEFAULTS = { ollamaUrl: 'http://localhost:11434', apiUrl: 'https://openrouter.ai/api/v1', apiKey: '' };

// `f16` builds are smaller but need the shader-f16 GPU feature; `f32` runs everywhere.
export const BROWSER_MODELS = [
  { name: 'SmolLM2-360M', note: 'smallest, simple chat only', size: 376e6, context: 4096, chatOnly: true },
  { name: 'Qwen2.5-Coder-0.5B', note: 'tiny', size: 945e6 },
  { name: 'Qwen2.5-Coder-1.5B', note: 'small', size: 1630e6 },
  { name: 'Qwen2.5-Coder-7B', note: 'best in browser, needs a strong GPU', size: 5107e6 },
].map(({ name, note, size, context = 8192, chatOnly = false }) => ({
  id: `${name}-Instruct-q4f16_1-MLC`,
  fallbackId: `${name}-Instruct-q4f32_1-MLC`,
  label: `${name} (${note})`,
  provider: 'browser',
  size, // GPU memory needed, in bytes
  context,
  chatOnly, // too small to follow the tool instructions: they turn its answers into nonsense
}));

const withDefaults = settings => {
  const s = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) if (settings?.[key]) s[key] = settings[key].trim();
  s.ollamaUrl = s.ollamaUrl.replace(/\/+$/, '');
  s.apiUrl = s.apiUrl.replace(/\/+$/, '');
  return s;
};
// The relay speaks the same protocol as an API, but must never be sent the visitor's own key.
const cloud = s => ({ ...s, apiUrl: CLOUD_URL, apiKey: '', relay: true });
const isOpenRouter = url => /^https:\/\/openrouter\.ai(\/|$)/.test(url);

// Free services told apart by how their keys start. A key is only ever sent to its own service.
// `context` is kept low where the free plan allows only a few thousand tokens a minute.
const SERVICES = [
  { name: 'OpenRouter', key: /^sk-or-/, url: 'https://openrouter.ai/api/v1' },
  { name: 'Groq', key: /^gsk_/, url: 'https://api.groq.com/openai/v1', context: 7500, pick: [/gpt-oss-120b/, /qwen/, /llama-3\.3-70b/] },
  { name: 'Gemini', key: /^(AIza|AQ\.)/, url: 'https://generativelanguage.googleapis.com/v1beta/openai', pick: [/gemini-[\d.]+-flash$/, /flash/] },
  { name: 'Cerebras', key: /^csk-/, url: 'https://api.cerebras.ai/v1', context: 7500, pick: [/gpt-oss-120b/, /qwen/] },
  { name: 'Hugging Face', key: /^hf_/, url: 'https://router.huggingface.co/v1', pick: [/Qwen.*Coder/i, /gpt-oss-120b/] },
];
// Models that can look at pictures, for lists that do not say.
const SEES = /gemini|gemma-?[34]|qwen-?3\.[5-9]|llava|pixtral|llama-?4|vision|moondream|minicpm-v|[-_]vl\b|omni/i;
const PICTURES = 4; // the newest ones; older ones are left out to keep requests small

// Our messages hold pictures in `images`. `shape` writes a message the way one service wants it.
function withPictures(messages, sees, shape) {
  let room = sees ? PICTURES : 0;
  return messages.toReversed().map(({ images = [], ...m }) => {
    const sent = images.slice(0, room);
    room -= sent.length;
    // Without this, agents look for the picture among the files.
    if (sent.length) return shape({ ...m, content: `${m.content}\n[${sent.length} attached: look at the picture in this message directly; it is not a file in the workspace]` }, sent);
    return images.length ? { ...m, content: `${m.content}\n[picture not shown to this model]` } : m;
  }).reverse();
}
const openaiShape = ({ role, content }, images) => ({ role, content: [{ type: 'text', text: content },
  ...images.map(url => ({ type: 'image_url', image_url: { url } }))] });
const ollamaShape = (m, images) => ({ ...m, images: images.map(url => url.slice(url.indexOf(',') + 1)) });

const NOT_CHAT = /whisper|embed|tts|guard|image|audio|orpheus|imagen|veo|live|transcri|rerank|moderation/i;

// The services there are keys for, each with its own settings. A custom API address gets every key, as before.
export function services(settings) {
  const s = withDefaults(settings);
  const keys = s.apiKey.split(/[\s,]+/).filter(Boolean);
  if (!isOpenRouter(s.apiUrl)) return [{ name: '', s }];
  return SERVICES.map(service => ({ ...service, s: { ...s, apiUrl: service.url,
    apiKey: keys.filter(k => service.key.test(k)).join(',') } }))
    .filter(service => service.s.apiKey);
}

async function listService(service) {
  const models = await listApi(service.s);
  return models.filter(m => !NOT_CHAT.test(m.id)).map(m => ({ ...m, id: m.id.replace(/^models\//, ''),
    label: service.name ? `${service.name}: ${m.label.replace(/^models\//, '')}` : m.label,
    service: service.name, contextTokens: service.context ?? m.contextTokens }));
}

// One model from each other service, to move to when the chosen one reaches its limit.
export function backupsFor(models, chosen) {
  const by = new Map();
  for (const m of models) {
    if (m.provider !== 'api' || (chosen.provider === 'api' && m.service === chosen.service)) continue;
    by.set(m.service, [...(by.get(m.service) ?? []), m]);
  }
  return [...by].map(([name, list]) => {
    for (const want of SERVICES.find(x => x.name === name)?.pick ?? []) {
      const found = list.filter(m => want.test(m.id)).sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }))[0];
      if (found) return found;
    }
    return list[0];
  });
}

// Resolves even when a server is down. The returned array carries
// `errors: {cloud?, ollama?, api?, key?}` so the interface can explain what is missing.
export async function listModels(settings, { ollama: wantOllama = true } = {}) {
  const s = withDefaults(settings);
  const errors = {};
  const attempt = (name, promise) => promise.catch(e => { errors[name] = e.message; return []; });
  const [shared, ollama, api] = await Promise.all([
    CLOUD_URL ? attempt('cloud', listApi(cloud(s), 'cloud')) : [],
    wantOllama ? attempt('ollama', listOllama(s)) : [],
    // Without a key OpenRouter is unusable, so services() leaves it out.
    Promise.all(services(s).map(service => attempt('api', listService(service)))).then(lists => lists.flat()),
  ]);
  if (isOpenRouter(s.apiUrl) && s.apiKey.split(/[\s,]+/).some(k => k && !SERVICES.some(x => x.key.test(k)))) {
    errors.key = 'One of your API keys is not from a known service, so it was not sent anywhere. For another service, set its API address in Settings.';
  }
  const browser = BROWSER_MODELS.map(({ fallbackId, ...model }) => model);
  return Object.assign([...shared, ...browser, ...ollama, ...api], { errors });
}

async function listOllama(s) {
  const res = await ollamaFetch(s, '/api/tags', { signal: AbortSignal.timeout(5000) });
  const { models = [] } = await res.json();
  return Promise.all(models.map(async m => {
    const can = m.capabilities ?? await ollamaFetch(s, '/api/show', postJson({ model: m.name }, AbortSignal.timeout(5000)))
      .then(r => r.json()).then(show => show.capabilities).catch(() => null);
    return { id: m.name, label: m.name, provider: 'ollama', size: m.size, vision: can ? can.includes('vision') : SEES.test(m.name) };
  }));
}

async function listApi(s, provider = 'api') {
  const res = await apiFetch(s, '/models', { signal: AbortSignal.timeout(15000) });
  let { data = [] } = await res.json();
  if (isOpenRouter(s.apiUrl)) data = data.filter(m => m.id.endsWith(':free'));
  // The first one becomes the default, so models tested with the tool format go on top, fastest first, then coding models.
  const rank = ({ id }) => {
    const tried = ['muse-ember', 'nemotron-3-ultra', 'flint'].findIndex(name => id.includes(name));
    return tried >= 0 ? tried : /cod(e|er|ing)/i.test(id) ? 10 : 20;
  };
  // Models built only to emit tool calls cannot hold a conversation or finish a task.
  data = data.filter(m => !/toolcall/i.test(m.id));
  data.sort((a, b) => rank(a) - rank(b));
  return data.map(m => ({ id: m.id, label: m.name || m.id, provider, contextTokens: m.context_length,
    vision: m.vision ?? m.architecture?.input_modalities?.includes('image') ?? SEES.test(m.id) }));
}

export async function createLLM(model, settings, onProgress = () => {}, signal) {
  const s = withDefaults(settings);
  if (model.provider === 'browser') return browserLLM(model, onProgress);
  if (model.provider === 'ollama') return ollamaLLM(model, s, signal);
  if (model.provider === 'api') return apiLLM(model, services(s).find(x => x.name === (model.service ?? ''))?.s ?? { ...s, apiKey: '' });
  if (model.provider === 'cloud') return apiLLM(model, cloud(s));
  throw new Error(`Unknown model provider: ${model.provider}`);
}

// ---- Streaming helpers ----

// Yields complete lines; one line, or one UTF-8 character, may arrive split across chunks.
export async function* readLines(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) if (line.trim()) yield line.trim();
      if (done) break;
    }
    if (buffer.trim()) yield buffer.trim();
  } finally {
    reader.cancel().catch(() => {});
  }
}

const isAbort = e => e?.name === 'AbortError';

async function errorDetail(res) {
  const text = await res.text().catch(() => '');
  try {
    const { error } = JSON.parse(text);
    return error?.message || error || text;
  } catch {
    return text.slice(0, 300);
  }
}

// ---- Ollama ----

export function ollamaHelp(url, origin = globalThis.location?.origin) {
  let help = `Cannot reach Ollama at ${url}. Install it from ollama.com and make sure it is running.`;
  // Ollama already accepts localhost and desktop-app origins; any other page must be allowed by name.
  if (origin?.startsWith('http') && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    help += ` Because this page is hosted at ${origin}, also set the environment variable OLLAMA_ORIGINS=${origin}, `
      + 'restart Ollama, and allow local network access if the browser asks.';
  }
  return help;
}

async function ollamaFetch(s, path, options) {
  let res;
  try {
    res = await fetch(s.ollamaUrl + path, options);
  } catch (e) {
    if (isAbort(e)) throw e;
    throw new Error(ollamaHelp(s.ollamaUrl));
  }
  if (res.ok) return res;
  if (res.status === 403) throw new Error(`Ollama refused this page. ${ollamaHelp(s.ollamaUrl)}`);
  throw new Error(`Ollama error ${res.status}: ${await errorDetail(res)}`);
}

const postJson = (body, signal) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
});

async function ollamaLLM(model, s, loadSignal) {
  const show = await (await ollamaFetch(s, '/api/show', postJson({ model: model.id }, loadSignal))).json();
  const key = Object.keys(show.model_info ?? {}).find(k => k.endsWith('.context_length'));
  // Memory use grows with num_ctx, so do not ask for a model's full 128k+ window.
  const contextTokens = Math.min(show.model_info?.[key] ?? 8192, 16384);
  const canThink = show.capabilities?.includes('thinking');
  return {
    contextTokens,
    async stream({ messages, maxTokens, effort, signal, onDelta, onFinish }) {
      const body = {
        model: model.id, messages: withPictures(messages, show.capabilities?.includes('vision'), ollamaShape), stream: true, options: { num_ctx: contextTokens, num_predict: maxTokens },
      };
      if (canThink) body.think = effort === 'high' || effort === 'max'; // thinking spends the same token budget
      const res = await ollamaFetch(s, '/api/chat', postJson(body, signal));
      let text = '', used;
      try {
        for await (const line of readLines(res.body)) {
          const chunk = JSON.parse(line);
          if (chunk.error) throw new Error(`Ollama: ${chunk.error}`);
          const delta = chunk.message?.content;
          if (delta) { text += delta; onDelta?.(delta); }
          if (chunk.done) {
            if (chunk.eval_count) used = { input: chunk.prompt_eval_count ?? 0, output: chunk.eval_count };
            onFinish?.(chunk.done_reason);
            return text;
          }
        }
        throw new Error('Ollama closed the connection before the reply was finished.');
      } finally {
        if (used || text) countUsage('Ollama', messages, text, used);
      }
    },
  };
}

// ---- OpenAI-compatible API ----

async function apiFetch(s, path, options = {}) {
  // Several keys may be given, separated by commas; the next one is used when one is refused or used up.
  const keys = (s.apiKey ?? '').split(/[\s,]+/).filter(Boolean);
  let res;
  try {
    for (const key of keys.length ? keys : ['']) {
      res = await fetch(s.apiUrl + path, { ...options, headers: { ...options.headers, ...(key ? { Authorization: `Bearer ${key}` } : {}) } });
      if (![401, 402, 429].includes(res.status)) break;
    }
  } catch (e) {
    if (isAbort(e)) throw e;
    throw new Error(`Cannot reach ${s.apiUrl}. Check the address and your connection; the server must also allow requests from web pages (CORS).`);
  }
  if (res.ok) return res;
  if (res.status === 401) throw new Error('The API rejected the key. Check it in settings.');
  if (res.status === 429) {
    throw Object.assign(new Error(`Rate limit: ${await errorDetail(res) || 'wait a little or choose another model'}`), { rateLimited: true });
  }
  throw new Error(`API error ${res.status}: ${await errorDetail(res)}`);
}

// Seconds to wait after each "too many requests". Long jobs pass the per-minute cap easily.
const WAITS = [20, 30, 45, 60];

// `spare` holds {id, s} entries. `target` is the one in use, and is changed when another takes over.
async function patientFetch(target, body, spare, signal, onNotice) {
  const waits = [...(target.s.waits ?? WAITS)];
  const name = x => (x.s.name ? `${x.s.name} ` : '') + x.id.replace(/:free$/, '');
  for (;;) {
    const { s } = target;
    if (s.relay || isOpenRouter(s.apiUrl)) body.reasoning = { effort: target.effort }; else delete body.reasoning;
    const fitted = target.context ? fitContext(body.messages, target.context - Math.min(body.max_tokens, target.context / 3)) : body.messages;
    const max_tokens = target.context ? Math.min(body.max_tokens, Math.floor(target.context / 3)) : body.max_tokens;
    try { return await apiFetch(s, '/chat/completions', postJson({ ...body, model: target.id, messages: withPictures(fitted, target.sees, openaiShape), max_tokens }, signal)); } catch (e) {
      if (!e.rateLimited && !(spare.length && /API error (402|413)|rejected the key/.test(e.message))) throw e;
      // The relay's own limits cover all its models, so only another service helps there.
      const shared = /too many requests|used up for today/i.test(e.message);
      const next = spare.findIndex(x => !shared || x.s.apiUrl !== s.apiUrl);
      if (next >= 0) {
        const [other] = spare.splice(next, 1);
        onNotice?.(`${name(target)} is too busy. Switching to ${name(other)}.`);
        Object.assign(target, other);
        continue;
      }
      if (!e.rateLimited || /used up for today/i.test(e.message) || !waits.length) throw e;
      const seconds = waits.shift();
      onNotice?.(`Too many requests for the free service. Waiting ${seconds} seconds, then carrying on.`);
      await abortable(new Promise(done => setTimeout(done, seconds * 1000)), signal);
    }
  }
}

// Strongest free coders first. shortcut: a fixed order, update it as free models come and go.
const RANK = ['meta/muse-ember', 'nvidia/nemotron-3-ultra', 'z-ai/glm', 'google/gemma-4-31b', 'nvidia/nemotron-3.5-super', 'google/gemma-4-26b'];
const rank = m => (RANK.findIndex(name => m.id.startsWith(name)) + 1) || RANK.length + 1;

// The cloud models to move to, best first, when one is too busy. Each must hold as long a conversation.
export function nextBest(models, chosen) {
  const needed = Math.min(chosen.contextTokens || 32768, 100000);
  return models.filter(m => m.provider === 'cloud' && m.id !== chosen.id && (m.contextTokens || 0) >= needed)
    .sort((a, b) => rank(a) - rank(b)).slice(0, 3).map(m => m.id);
}

function apiLLM(model, s) {
  if (!s.apiKey && isOpenRouter(s.apiUrl)) throw new Error('Add your OpenRouter API key in settings first.');
  let standIn = ''; // the model answering in place of the chosen one, if any
  // Moves on when a model is too busy, and stays there for this job.
  const target = { id: model.id, s, sees: model.vision };
  const usable = services(model.settings);
  const spare = [
    ...(model.others ?? []).map(id => ({ id, s, sees: model.visionIds?.includes(id) })),
    ...(model.backups ?? []).map(m => {
      const service = usable.find(x => x.name === m.service);
      return service && { id: m.id, s: { ...service.s, name: service.name }, context: service.context, sees: m.vision };
    }).filter(Boolean),
  ].filter(x => x.id !== model.id || x.s.apiUrl !== s.apiUrl);
  return {
    // The relay refuses bodies over 400,000 characters (MAX_BODY), so stay well under that at 3 characters per token.
    contextTokens: Math.min(model.contextTokens || 32768, model.provider === 'cloud' ? 100000 : Infinity),
    // Some models (gpt-oss) answer with their own kind of tool call, which the service rejects. Ask again, saying how.
    async stream(options) {
      let { messages } = options, shown = false;
      for (let tries = 0; ; tries++) {
        try {
          return await once({ ...options, messages, onDelta: t => { shown = true; options.onDelta?.(t); } });
        } catch (e) {
          if (shown || tries >= 2 || !/called a tool|tool_use_failed|Tool choice is none|could not be parsed|Parsing failed/i.test(e.message)) throw e;
          const last = messages.at(-1);
          messages = [...messages.slice(0, -1), { ...last, content: `${last?.content}\n\n${PLAIN_TEXT}` }];
        }
      }
    },
  };
  async function once({ messages, maxTokens, effort, signal, onDelta, onFinish, onNotice }) {
      const body = { messages, stream: true, max_tokens: maxTokens };
      target.effort = effort === 'max' ? 'high' : effort;
      // With a picture to look at, move only to models that can see it.
      const able = messages.some(m => m.images) ? spare.filter(x => x.sees) : spare;
      const res = await patientFetch(target, body, able, signal, onNotice);
      const current = target.id;
      let text = '', finish, used;
      let service = SERVICES.find(x => target.s.apiUrl.startsWith(x.url))?.name ?? (target.s.relay ? 'OpenRouter' : 'Other API');
      try {
        for await (const line of readLines(res.body)) {
          if (!line.startsWith('data:')) continue; // SSE comments are keep-alives
          const data = line.slice(5).trim();
          if (data === '[DONE]') { finish ??= 'stop'; break; }
          const chunk = JSON.parse(data);
          if (chunk.error) throw new Error(`API: ${chunk.error.message || chunk.error}`);
          if (chunk.x_groq) service = 'Groq'; // the relay may answer with either
          const count = chunk.usage ?? chunk.x_groq?.usage;
          if (count) used = { input: count.prompt_tokens ?? 0, output: count.completion_tokens ?? 0 };
          if (target.s.relay && chunk.model && !current.startsWith('burrow/')) { // burrow/ names are ours, not a model's
            // Names may gain a date, as in google/gemma-4-31b-it-20260402:free.
            const now = chunk.model.startsWith(current.replace(/:free$/, '')) ? '' : chunk.model.replace(/:free$/, '');
            if (now && now !== standIn) onNotice?.(`${current === model.id ? model.label : current.replace(/:free$/, '')} is busy right now, so ${now} is answering instead.`);
            standIn = now;
          }
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) { text += delta; onDelta?.(delta); }
          finish = chunk.choices?.[0]?.finish_reason || finish;
        }
      } finally {
        if (used || text) countUsage(service, messages, text, used);
      }
      if (!finish) throw new Error('The API closed the connection before the reply was finished.');
      onFinish?.(finish);
      return text;
  }
}

const PLAIN_TEXT = '(Do not use function calling. Reply in ordinary text; write any tool block as plain text.)';

// ---- WebLLM ----

let browserContext = 8192; // halved for the rest of the visit once the GPU gives out
const contextOf = model => Math.min(model.context, browserContext);
let loaded = null; // { id, engine }: only one model fits in GPU memory at a time
let loading = null; // { id, promise }: a load in progress, shared by everyone who asks for that model

async function loadBrowserModel(model, onProgress) {
  while (loading && loading.id !== model.id) await loading.promise.catch(() => {});
  if (loading) return loading.promise;
  if (loaded?.id === model.id) return loaded.engine;
  loading = { id: model.id, promise: startBrowserModel(model, onProgress).finally(() => { loading = null; }) };
  return loading.promise;
}

async function startBrowserModel(model, onProgress) {
  const adapter = await globalThis.navigator?.gpu?.requestAdapter();
  if (!adapter) {
    throw new Error('This browser has no WebGPU support. Use a recent Chrome, Edge or Safari, or pick an Ollama or API model.');
  }
  const entry = BROWSER_MODELS.find(m => m.id === model.id);
  const id = entry && !adapter.features.has('shader-f16') ? entry.fallbackId : model.id;
  if (loaded) {
    const old = loaded.engine;
    loaded = null;
    await old.unload();
  }
  const { CreateMLCEngine } = await import('./vendor/web-llm.js');
  const engine = await CreateMLCEngine(id, { initProgressCallback: p => onProgress(p.text) },
    { context_window_size: contextOf(model) }).catch(e => {
    if (!/failed to fetch|networkerror|load failed/i.test(String(e?.message ?? e))) throw e;
    throw new Error('Could not download this model. This network may block huggingface.co or raw.githubusercontent.com. '
      + 'Try another network, or choose a cloud model.', { cause: e });
  });
  loaded = { id: model.id, engine };
  return engine;
}

// The engine generates one reply at a time and swapping models unloads it, so chats take turns.
let turn = Promise.resolve();
export function inTurn(job, signal) {
  const run = turn.then(() => { signal?.throwIfAborted(); return job(); });
  turn = run.catch(() => {});
  return abortable(run, signal);
}

// A weak GPU drops the model when memory runs out, and every later call on that engine fails.
export const gpuFailed = e => /GPU(Buffer|Device|Queue|Adapter)|device (was|is) lost|disposed|out of memory/i.test(String(e));

// Frees the dead engine, then tries once more with half the memory for the conversation.
async function survivingGpu(job, onProgress) {
  for (;;) {
    try { return await job(); } catch (e) {
      if (!gpuFailed(e)) throw e;
      const dead = loaded?.engine;
      loaded = null;
      // Unloading a lost device can itself fail or never finish.
      await Promise.race([dead?.unload().catch(() => {}), new Promise(done => setTimeout(done, 3000))]);
      if (browserContext <= 4096 || e.started) {
        throw new Error('The graphics chip stopped running this model, most likely because it ran out of memory. '
          + 'Close other tabs and try again, or choose a cloud model.', { cause: e });
      }
      browserContext = 4096;
      onProgress('The graphics chip ran out of memory. Trying again with less');
    }
  }
}

async function browserLLM(model, onProgress) {
  await inTurn(() => survivingGpu(() => loadBrowserModel(model, onProgress), onProgress));
  return {
    get contextTokens() { return contextOf(model); },
    chatOnly: model.chatOnly,
    stream: options => inTurn(() => survivingGpu(() => generate(options), onProgress), options.signal),
  };

  async function generate({ messages, maxTokens, signal, onDelta, onFinish }) {
    signal?.throwIfAborted();
    const engine = await loadBrowserModel(model, onProgress); // reloads after a switch or a lost GPU device
    const interrupt = () => engine.interruptGenerate();
    signal?.addEventListener('abort', interrupt);
    let text = '', finish;
    try {
      const chunks = await engine.chat.completions.create({ messages: withPictures(messages, false), stream: true, max_tokens: maxTokens,
        ...(model.chatOnly ? { temperature: 0.2, top_p: 0.9 } : {}) }); // the settings SmolLM2 recommends; it rambles at the default
      for await (const chunk of chunks) {
        const delta = chunk.choices[0]?.delta?.content;
        if (delta) { text += delta; onDelta?.(delta); }
        finish = chunk.choices[0]?.finish_reason || finish;
      }
    } catch (e) {
      if (text && gpuFailed(e)) throw Object.assign(new Error(String(e)), { started: true }); // a retry would repeat the text already shown
      throw e;
    } finally {
      signal?.removeEventListener('abort', interrupt);
      if (text) countUsage('In this browser', messages, text);
    }
    signal?.throwIfAborted();
    onFinish?.(finish);
    return text;
  }
}
