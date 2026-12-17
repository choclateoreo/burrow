// Runs the agent for any number of chats at once. Nothing here touches the page: it updates the chat's
// data and reports each change, and the interface draws only the chat on screen.
import { runAgent, compact } from './core.js';
import { runWorkflow } from './workflow.js';
import { runPanel } from './persist.js';
import { openLinks } from './tools.js';
import { normalizePath } from './workspace.js';
import { titleFrom } from './sessions.js';

export function createRunner({ getFs, makeLLM, getSkills, save, notify }) {
  const live = new Map(); // session id -> the run in progress

  const emit = (session, type, data) => notify(session, { type, ...data });
  function add(session, entry) {
    session.log.push(entry);
    emit(session, 'add', { entry });
    return entry;
  }
  const notice = (session, text, bad = false) => add(session, { kind: 'notice', text, bad });
  function setStatus(session, status) {
    const run = live.get(session.id);
    if (!run) return;
    run.status = status;
    emit(session, 'status');
  }
  async function store(session) {
    try { await save(session); } catch { notice(session, 'This chat could not be saved. The browser storage may be full.', true); }
  }

  // Remembers what files held before, for /undo and for the Changes tab.
  function recording(session, fs) {
    const change = async (path, after, action) => {
      path = normalizePath(path); // ./a and a are the same file
      const before = await fs.read(path).catch(() => null);
      await action();
      if (!session.original.has(path)) session.original.set(path, before);
      session.undo.set(path, { before: session.undo.has(path) ? session.undo.get(path).before : before, after });
    };
    return { ...fs, // methods that use `this` keep working because they are called on fs
      list: () => fs.list(), read: path => fs.read(path),
      write: (path, text) => change(path, text, () => fs.write(path, text)),
      remove: path => change(path, null, () => fs.remove(path)) };
  }

  function handler(session, run) {
    const open = new Map();
    return e => {
      if (e.type === 'delta') { run.raw += e.text; run.chars += e.text.length; emit(session, 'stream'); }
      else if (e.type === 'message') {
        run.raw = '';
        emit(session, 'stream');
        if (e.text) add(session, { kind: 'text', text: e.text, agent: e.agent });
      } else if (e.type === 'notice') notice(session, e.text);
      else if (e.type === 'tool') {
        const entry = add(session, { kind: 'tool', name: e.name, args: e.args, agent: e.agent, state: 'running' });
        open.set(e.id, entry);
        setStatus(session, 'Working');
      } else if (e.type === 'result') {
        const entry = open.get(e.id);
        Object.assign(entry, { state: e.ok ? 'ok' : 'failed', output: e.text });
        emit(session, 'change', { entry });
        setStatus(session, 'Waiting for the model');
        store(session);
      } else if (e.type === 'plan') { session.plan = e.steps; emit(session, 'progress'); }
      else if (e.type === 'todo' && !e.agent) { session.todo = e.items; emit(session, 'progress'); }
    };
  }

  // The tool being asked about is the newest one still running: tools in one chat run one at a time.
  function confirm(session, run, { before, after }) {
    if (run.controller.signal.aborted) return Promise.resolve(false);
    const entry = session.log.findLast(e => e.state === 'running');
    setStatus(session, 'Waiting for your approval');
    Object.assign(entry, { state: 'asking', before, after });
    return new Promise(resolve => {
      run.answer = allow => {
        run.answer = null;
        setStatus(session, 'Working');
        entry.state = 'running';
        delete entry.before;
        delete entry.after;
        emit(session, 'change', { entry });
        emit(session, 'approval');
        resolve(allow);
      };
      emit(session, 'change', { entry });
      emit(session, 'approval');
    });
  }

  // Runs one job. Whatever happens, the chat ends up usable again.
  async function start(session, job) {
    if (live.has(session.id)) return false;
    const run = { controller: new AbortController(), status: 'Starting', raw: '', chars: 0, started: Date.now(), answer: null };
    live.set(session.id, run);
    session.failed = false;
    emit(session, 'start');
    const { signal } = run.controller;
    let ok = false;
    try {
      const llm = await makeLLM(session, signal, status => setStatus(session, status));
      setStatus(session, 'Waiting for the model');
      await job(llm, signal, handler(session, run), run);
      session.context = Math.min(1, session.messages.reduce((n, m) => n + m.content.length, 0) / 3 / llm.contextTokens);
      ok = true;
    } catch (e) {
      if (signal.aborted) notice(session, 'Stopped.');
      else { notice(session, e.message || String(e), true); session.failed = true; }
    } finally {
      live.delete(session.id);
      for (const entry of session.log) {
        if (entry.state === 'running' || entry.state === 'asking') { entry.state = 'stopped'; emit(session, 'change', { entry }); }
      }
      session.updated = Date.now();
      emit(session, 'end', { ok, stopped: signal.aborted });
      await store(session);
    }
    return ok;
  }

  const send = (session, { prompt, shown, workflow, persist, images = [] }) => start(session, async (llm, signal, onEvent, run) => {
    session.title ||= titleFrom(shown);
    add(session, { kind: 'user', text: shown, ...(images.length ? { images } : {}) });
    session.plan = []; session.todo = []; session.undo = new Map();
    emit(session, 'progress');
    session.updated = Date.now();
    await store(session);
    prompt += await openLinks(shown, signal, text => notice(session, text));
    const fs = getFs();
    const options = {
      llm, signal, onEvent, messages: session.messages, fs: recording(session, fs), skills: await getSkills(fs),
      effort: session.effort, mode: session.mode, confirm: request => confirm(session, run, request),
    };
    session.messages.push({ role: 'user', content: prompt, ...(images.length ? { images } : {}) });
    let done;
    if (workflow) {
      const earlier = session.messages.slice(0, -1);
      const context = earlier.length ? (await compact({ llm, messages: earlier, signal }))[0].content : '';
      done = await runWorkflow({ ...options, task: context ? `${prompt}\n\n${context}` : prompt });
      session.messages.push({ role: 'assistant', content: done.text });
      add(session, { kind: 'text', text: done.text });
    } else done = await runAgent(options);
    if (!persist || workflow || session.mode === 'plan') return; // /workflow can be typed while Persist is on
    if (session.mode === 'ask') onEvent({ type: 'notice', text: 'Persist will wait for your approval of each fix. Choose "Allow edits" to let it work alone.' });
    await runPanel({ ...options, task: prompt, reply: done.text, changed: done.changed });
  });

  const shorten = session => start(session, async (llm, signal) => {
    session.messages = await compact({ llm, messages: session.messages, signal });
    notice(session, 'The conversation was summarised.');
  });

  async function undo(session) {
    if (live.has(session.id)) return notice(session, 'Stop this chat before undoing.');
    if (!session.undo.size) return notice(session, 'There is nothing to undo.');
    const fs = getFs(), restored = [], skipped = [];
    for (const [path, { before, after }] of session.undo) {
      const now = await fs.read(path).catch(() => null);
      if (now !== after) { skipped.push(path); continue; } // someone else changed it since
      if (before === null) { if (now !== null) await fs.remove(path); } else await fs.write(path, before);
      restored.push(path);
    }
    session.undo = new Map();
    notice(session, `Restored: ${restored.join(', ') || 'nothing'}.`
      + `${skipped.length ? ` Left alone because they changed since: ${skipped.join(', ')}.` : ''} Effects of commands are not undone.`);
    if (restored.length) {
      session.messages.push({ role: 'user', content: `I undid your last changes to: ${restored.join(', ')}. Read them again before editing.` },
        { role: 'assistant', content: 'Understood.' });
    }
    await store(session);
  }

  return {
    send, shorten, undo, notice,
    state: id => live.get(id),
    running: () => live.size > 0,
    answer: (id, allow) => live.get(id)?.answer?.(allow),
    stop(id) {
      const run = live.get(id);
      run?.controller.abort();
      run?.answer?.(false);
    },
  };
}
