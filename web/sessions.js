// Saved chats. IndexedDB rather than localStorage, whose 5 MB would not hold many conversations.

export function newSession(settings = {}) {
  return {
    id: crypto.randomUUID(), title: '', created: Date.now(), updated: Date.now(),
    messages: [], log: [], plan: [], todo: [], context: 0, unread: false, failed: false,
    original: new Map(), // path -> content before this chat first changed it (null: did not exist)
    undo: new Map(),     // path -> { before, after } for the latest turn
    model: '', mode: 'ask', effort: 'medium', workflow: false, persist: false, ...settings,
  };
}

export const titleFrom = text => text.replace(/^\/workflow\s+/, '').replace(/\s+/g, ' ').trim().slice(0, 48) || 'New chat';

export function indexedBackend() {
  let opening;
  const open = () => opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('burrow-sessions', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('sessions', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opening = null; reject(request.error); };
  });
  const run = async (mode, action) => {
    const tx = (await open()).transaction('sessions', mode);
    const request = action(tx.objectStore('sessions'));
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  };
  return {
    all: () => run('readonly', s => s.getAll()),
    put: session => run('readwrite', s => s.put(session)),
    delete: id => run('readwrite', s => s.delete(id)),
  };
}

// Returns the saved chats, newest first, moving the single conversation of older versions over once.
export async function loadSessions(backend, legacy) {
  let sessions = await backend.all();
  const old = legacy.read();
  if (old?.log.length || old?.messages.length) {
    const first = old.log.find(e => e.kind === 'user');
    const session = newSession({ messages: old.messages, log: old.log, title: titleFrom(first?.text ?? '') });
    await backend.put(session); // only forget the old copy once the new one is safely stored
    legacy.clear();
    sessions = [...sessions, session];
  }
  // Nothing is running after a reload.
  for (const s of sessions) for (const entry of s.log) if (entry.state === 'running' || entry.state === 'asking') entry.state = 'stopped';
  return sessions.sort((a, b) => b.updated - a.updated);
}
