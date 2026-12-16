// The side panel and its tabs: Files, Changes, Preview and Tasks.
import { el, diff, steps } from './render.js';
import { diffLines, counts } from './diff.js';
import { filesPanel, inlineAssets } from './files.js';
import { load, save } from './dialogs.js';

const $ = id => document.getElementById(id);
export const TABS = ['files', 'changes', 'preview', 'tasks'];

export function sidePanes(getFs, getSession) {
  let tab = TABS.includes(load('tab')) ? load('tab') : 'files';
  let previewed = null, version = 0;
  const files = filesPanel(getFs, path => { previewed = path; select('preview'); });
  const isOpen = () => !$('side').hidden;

  async function changes() {
    const session = getSession(), mine = ++version;
    const blocks = [];
    for (const [path, before] of session?.original ?? []) {
      const now = await getFs().read(path).catch(() => null);
      if (now === before) continue;
      const { added, removed } = counts(diffLines(before, now));
      blocks.push(el('details', { open: blocks.length === 0 },
        el('summary', {}, el('span', { className: 'path' }, path),
          before === null ? el('span', { className: 'badge' }, 'new') : now === null ? el('span', { className: 'badge' }, 'deleted') : null,
          el('span', { className: 'plus' }, `+${added}`), el('span', { className: 'minus' }, `−${removed}`)),
        diff(before, now)));
    }
    if (mine !== version) return;
    $('panel-changes').replaceChildren(...blocks.length ? blocks
      : [el('p', { className: 'note' }, 'Nothing changed in this chat yet. Changes made by commands are not listed here.')]);
  }

  async function preview() {
    const mine = ++version;
    const pages = (await getFs().list().catch(() => [])).filter(p => /\.html?$/i.test(p)).sort();
    if (!pages.includes(previewed)) previewed = pages.find(p => /(^|\/)index\.html$/i.test(p)) ?? pages[0] ?? null;
    if (!previewed) {
      $('preview-bar').hidden = true;
      $('preview-body').replaceChildren(el('p', { className: 'note' }, 'When there is an HTML file, it runs here.'));
      return;
    }
    const html = await inlineAssets(await getFs().read(previewed), previewed, getFs());
    if (mine !== version) return;
    $('preview-bar').hidden = false;
    $('preview-file').replaceChildren(...pages.map(p => el('option', { value: p, selected: p === previewed }, p)));
    const frame = el('iframe', { title: `Preview of ${previewed}`, sandbox: 'allow-scripts', src: 'sandbox.html' });
    // Once only: the preview itself triggers load again.
    frame.addEventListener('load', () => frame.contentWindow.postMessage({ type: 'preview', html }, '*'), { once: true });
    $('preview-body').replaceChildren(frame);
  }

  function tasks() {
    const session = getSession();
    const running = session?.log.filter(e => e.name === 'agent' && e.state === 'running') ?? [];
    const parts = [
      ...session?.plan.length ? steps('Workflow', session.plan) : [],
      ...session?.todo.length ? steps('To do', session.todo) : [],
      ...running.length ? steps('Helpers', running.map(e => ({ title: e.args.task.slice(0, 160), status: 'doing' }))) : [],
    ];
    $('panel-tasks').replaceChildren(...parts.length ? parts
      : [el('p', { className: 'note' }, 'To-do lists, workflow steps and helpers appear here while the agent works.')]);
  }

  function refresh() {
    if (!isOpen()) return;
    if (tab === 'files') files.refresh();
    else if (tab === 'changes') changes();
    else if (tab === 'preview') preview();
    else tasks();
  }

  // The underline slides to the selected tab.
  function underline() {
    const button = $(`tab-${tab}`);
    $('tab-line').style.width = `${button.offsetWidth}px`;
    $('tab-line').style.transform = `translateX(${button.offsetLeft}px)`;
  }

  function toggle(open) {
    $('side').hidden = !open;
    $('toggle-side').setAttribute('aria-expanded', open);
    save('side', open);
    if (open) { underline(); refresh(); }
  }

  function select(name) {
    tab = name;
    save('tab', name);
    for (const id of TABS) {
      $(`tab-${id}`).setAttribute('aria-selected', id === name);
      $(`tab-${id}`).tabIndex = id === name ? 0 : -1;
      $(`panel-${id}`).hidden = id !== name;
    }
    if (isOpen()) { underline(); refresh(); } else toggle(true);
  }

  for (const id of TABS) $(`tab-${id}`).onclick = () => select(id);
  $('tablist').onkeydown = event => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    select(TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length]);
    $(`tab-${tab}`).focus();
  };
  $('toggle-side').onclick = () => toggle(!isOpen());
  $('close-side').onclick = () => { toggle(false); $('toggle-side').focus(); };
  $('preview-file').onchange = () => { previewed = $('preview-file').value; preview(); };

  // Dragging the left edge resizes; arrow keys do the same.
  const resize = width => {
    const clamped = Math.round(Math.min(Math.max(width, 280), innerWidth * 0.65));
    document.documentElement.style.setProperty('--side', `${clamped}px`);
    save('width', clamped);
  };
  $('resize').onpointerdown = down => {
    $('resize').setPointerCapture(down.pointerId);
    $('side').classList.add('resizing'); // the preview frame would otherwise swallow the pointer
    $('resize').onpointermove = move => resize(innerWidth - move.clientX);
    $('resize').onlostpointercapture = () => { $('resize').onpointermove = null; $('side').classList.remove('resizing'); underline(); };
  };
  $('resize').onkeydown = event => {
    const step = { ArrowLeft: 24, ArrowRight: -24 }[event.key];
    if (step) { event.preventDefault(); resize($('side').offsetWidth + step); }
  };
  if (load('width')) resize(load('width'));

  for (const id of TABS) $(`panel-${id}`).hidden = id !== tab;
  $(`tab-${tab}`).setAttribute('aria-selected', 'true');
  for (const id of TABS) $(`tab-${id}`).tabIndex = id === tab ? 0 : -1;

  return {
    refresh, select, toggle, files,
    reset() { previewed = null; files.reset(); refresh(); },
    open: load('side', false) && matchMedia('(min-width: 1100px)').matches,
  };
}
