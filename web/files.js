// The files panel: tree, viewer, download and sandboxed preview.
import { el } from './render.js';

const $ = id => document.getElementById(id);

// Joins a relative link in an HTML file to the folder that file is in.
function resolve(from, link) {
  const parts = link.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of link.split(/[?#]/)[0].split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

// The preview has no network and no workspace, so local scripts and styles are placed inside the page.
export async function inlineAssets(html, path, fs) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const node of doc.querySelectorAll('link[rel="stylesheet"][href], script[src]')) {
    const link = node.getAttribute('href') ?? node.getAttribute('src');
    if (/^([a-z]+:|\/\/)/i.test(link)) continue;
    const text = await fs.read(resolve(path, link)).catch(() => null);
    if (text === null) continue;
    const isScript = node.tagName === 'SCRIPT';
    const copy = doc.createElement(isScript ? 'script' : 'style');
    if (isScript && node.type) copy.type = node.type;
    // A closing tag inside the text would otherwise end the element early.
    copy.textContent = isScript ? text.replace(/<\/(script)/gi, '<\\/$1') : text.replace(/<\/(style)/gi, '<\\/$1');
    // Inline scripts ignore defer, so they move to the end to keep seeing the whole page.
    if (isScript && (node.defer || node.type === 'module')) { node.remove(); doc.body.append(copy); } else node.replaceWith(copy);
  }
  return `<!doctype html>\n${doc.documentElement.outerHTML}`;
}

export function filesPanel(getFs) {
  let current = null, previewing = false;

  async function showFile(path) {
    current = path;
    let text;
    try { text = await getFs().read(path); } catch (e) { text = `Cannot show this file: ${e.message}`; }
    if (current !== path) return; // another file was chosen meanwhile
    $('viewer').hidden = false;
    $('file-name').textContent = path;
    $('preview').hidden = !/\.html?$/i.test(path);
    previewing &&= !$('preview').hidden;
    $('preview').setAttribute('aria-pressed', previewing);
    if (!previewing) { $('file-body').replaceChildren(el('pre', {}, text)); return; }
    const html = await inlineAssets(text, path, getFs());
    const frame = el('iframe', { title: `Preview of ${path}`, sandbox: 'allow-scripts', src: 'sandbox.html' });
    // Once only: the preview itself triggers load again.
    frame.addEventListener('load', () => frame.contentWindow.postMessage({ type: 'preview', html }, '*'), { once: true });
    $('file-body').replaceChildren(frame);
  }

  async function refresh() {
    let paths;
    try { paths = (await getFs().list()).sort(); } catch (e) {
      $('tree').replaceChildren(el('p', { className: 'note' }, e.message));
      return;
    }
    $('tree').replaceChildren(paths.length
      ? el('ul', {}, ...paths.map(path => el('li', {}, el('button', {
        type: 'button', className: 'file', 'aria-current': String(path === current), onclick: () => showFile(path).then(refresh),
      }, path))))
      : el('p', { className: 'note' }, 'No files yet. What the agent writes appears here.'));
    if (current && !paths.includes(current)) { current = null; $('viewer').hidden = true; }
  }

  const toggle = open => {
    $('files').hidden = !open;
    $('toggle-files').setAttribute('aria-expanded', open);
    if (open) refresh();
  };
  $('toggle-files').onclick = () => toggle($('files').hidden);
  $('close-files').onclick = () => { toggle(false); $('toggle-files').focus(); };
  $('preview').onclick = () => { previewing = !previewing; showFile(current); };
  $('save-file').onclick = async () => {
    const url = URL.createObjectURL(await getFs().blob(current));
    el('a', { href: url, download: current.split('/').pop() }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  return {
    toggle,
    async refresh() { await refresh(); if (current) await showFile(current); },
    reset() { current = null; previewing = false; $('viewer').hidden = true; },
  };
}
