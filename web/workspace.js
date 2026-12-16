// File backends for the agent, plus the sandboxed JavaScript runner. Nothing here touches the DOM at import time.

// Returns a clean relative path, or throws if it could point outside the workspace.
export function normalizePath(path) {
  const raw = String(path ?? '').trim().replaceAll('\\', '/');
  if (/^\/|^[a-z]:/i.test(raw)) throw new Error(`Use a path relative to the workspace, not ${raw}`);
  const parts = raw.split('/').filter(part => part && part !== '.');
  if (!parts.length) throw new Error('A file path is required');
  if (parts.includes('..') || raw.includes('\0')) throw new Error(`Path leaves the workspace: ${raw}`);
  return parts.join('/');
}

// Rejects as soon as the user presses stop, even if the work itself cannot be interrupted.
export function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

const missing = path => new Error(`No such file: ${path}`);

// ---- Browser storage ----

const promisify = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export function memoryWorkspace() {
  let opening;
  const open = () => opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('burrow-files', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opening = null; reject(request.error); };
  });
  const store = async mode => (await open()).transaction('files', mode).objectStore('files');
  // A write is only safe once its transaction completes; a full disk aborts it after the request succeeded.
  const commit = async change => {
    const files = await store('readwrite');
    await new Promise((resolve, reject) => {
      files.transaction.oncomplete = resolve;
      files.transaction.onabort = () => reject(files.transaction.error);
      change(files);
    });
  };
  return {
    async list() { return promisify((await store('readonly')).getAllKeys()); },
    async read(path) {
      path = normalizePath(path);
      const text = await promisify((await store('readonly')).get(path));
      if (text === undefined) throw missing(path);
      return text;
    },
    async blob(path) { return new Blob([await this.read(path)]); },
    async write(path, text) { path = normalizePath(path); await commit(files => files.put(text, path)); },
    async remove(path) {
      await this.read(path); // throws if missing
      await commit(files => files.delete(normalizePath(path)));
    },
    runJs: runJsSandboxed,
    runLabel: 'JavaScript in a browser sandbox',
  };
}

// ---- A real folder, through the File System Access API ----

const SKIP = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'target', '.next', '.cache', '.venv', 'venv', '__pycache__']);
const MAX_FILES = 5000;
const MAX_READ = 5 * 1024 * 1024;

export function folderWorkspace(root) {
  const locate = async (path, create = false) => {
    const parts = normalizePath(path).split('/');
    const name = parts.pop();
    let dir = root;
    try {
      for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
      return { dir, name, file: await dir.getFileHandle(name, { create }) };
    } catch (e) {
      throw e.name === 'NotFoundError' ? missing(path) : e;
    }
  };
  return {
    async list() {
      const files = [];
      const walk = async (dir, prefix) => {
        for await (const [name, handle] of dir.entries()) {
          if (files.length >= MAX_FILES) return;
          if (handle.kind === 'file') files.push(prefix + name);
          else if (!SKIP.has(name)) await walk(handle, `${prefix}${name}/`);
        }
      };
      await walk(root, '');
      return files.sort();
    },
    async read(path) {
      const file = await (await locate(path)).file.getFile();
      if (file.size > MAX_READ) throw new Error(`File is larger than 5 MB: ${path}`);
      // Replacing unknown bytes would destroy them when the text is written back.
      try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()); } catch (e) {
        throw e instanceof TypeError ? new Error(`Not a UTF-8 text file: ${path}`) : e;
      }
    },
    async blob(path) { return (await locate(path)).file.getFile(); },
    async write(path, text) {
      const { file } = await locate(path, true);
      const writer = await file.createWritable();
      await writer.write(text);
      await writer.close();
    },
    async remove(path) {
      const { dir, name } = await locate(path);
      await dir.removeEntry(name);
    },
    runJs: runJsSandboxed,
    runLabel: 'JavaScript in a browser sandbox',
  };
}

// ---- Desktop app ----

export function desktopWorkspace() {
  const bridge = window.burrow;
  return {
    list: () => bridge.list(),
    read: async path => bridge.read(normalizePath(path)),
    blob: async path => new Blob([await bridge.readBytes(normalizePath(path))]),
    write: async (path, text) => bridge.write(normalizePath(path), text),
    remove: async path => bridge.remove(normalizePath(path)),
    async run(command, signal) {
      signal?.throwIfAborted();
      const stop = () => bridge.stop();
      signal?.addEventListener('abort', stop, { once: true });
      try { return await abortable(bridge.run(command), signal); } finally { signal?.removeEventListener('abort', stop); }
    },
    runLabel: navigator.userAgent.includes('Windows') ? 'Windows command prompt (cmd.exe)' : 'sh shell',
  };
}

// ---- Sandbox ----

// sandbox.html runs the code in a worker inside an opaque-origin frame whose own CSP blocks the network.
// The worker is what makes infinite loops stoppable. The frame has its own 10 s limit; ours is the backstop.
export function runJsSandboxed(code) {
  return new Promise(resolve => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.hidden = true;
    frame.src = new URL('sandbox.html', import.meta.url).href;
    const finish = text => {
      clearTimeout(timer);
      removeEventListener('message', onMessage);
      frame.remove();
      resolve(text);
    };
    const onMessage = e => {
      if (e.source === frame.contentWindow && e.data?.type === 'result') finish(String(e.data.text));
    };
    const timer = setTimeout(() => finish('Stopped: the sandbox did not answer in time.'), 15000);
    addEventListener('message', onMessage);
    frame.onload = () => frame.contentWindow.postMessage({ type: 'run', code }, '*');
    document.body.append(frame);
  });
}
