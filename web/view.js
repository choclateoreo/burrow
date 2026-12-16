// Draws the chat on screen: its messages, the streaming reply, the spinner and the progress chip.
import { el, entryNode, markdown } from './render.js';
import { stripThinking } from './protocol.js';
import { spinner } from './spinner.js';

const $ = id => document.getElementById(id);

export function chatView({ answer, getRun }) {
  const spin = spinner($('spinner'));
  const nodes = new Map(); // entry -> element
  let expanded = false, queued = false, session = null;

  const atBottom = () => $('scroll').scrollHeight - $('scroll').scrollTop - $('scroll').clientHeight < 80;
  const down = () => { $('scroll').scrollTop = $('scroll').scrollHeight; };
  function keepPlace(change) {
    const follow = atBottom();
    change();
    if (follow) down();
  }

  const node = entry => {
    const made = entryNode(entry, { expanded, answer: allow => answer(session.id, allow) });
    nodes.set(entry, made);
    return made;
  };

  // Shows the streamed text right away. Half-written tool calls are announced instead of shown.
  function drawStream() {
    queued = false;
    const raw = getRun(session.id)?.raw ?? '';
    const text = stripThinking(raw).split('<tool name="')[0].trim();
    $('stream').hidden = !text;
    keepPlace(() => $('stream').lastElementChild.replaceChildren(...text ? [markdown(text)] : []));
  }

  function status() {
    const run = getRun(session.id);
    $('status').textContent = run?.status ?? '';
  }

  function controls() {
    const run = getRun(session.id);
    $('stop').hidden = !run;
    $('send').hidden = !!run;
    spin(run && !run.answer ? run : null); // no spinning while the person is the one being waited for
    status();
  }

  function progress() {
    const items = session.plan.length ? session.plan : session.todo;
    $('progress').hidden = !items.length;
    if (!items.length) return;
    const done = items.filter(i => i.status === 'done').length;
    const now = items.find(i => i.status === 'doing') ?? items.find(i => i.status !== 'done');
    $('progress').textContent = `${now ? `◼ ${now.title ?? now.text}` : '☒ All done'}  ${done}/${items.length}`;
  }

  function context() {
    const percent = Math.round(session.context * 100);
    $('ring').style.setProperty('--used', `${percent}%`);
    $('ring').setAttribute('aria-label', `Context used: ${percent}%`);
    $('ring').title = `Context used: ${percent}%. /compact shortens the chat.`;
  }

  return {
    show(next) {
      session = next;
      nodes.clear();
      $('log').replaceChildren(...session.log.map(node));
      $('empty').hidden = session.log.length > 0;
      $('title').textContent = session.title || 'New chat';
      controls(); drawStream(); progress(); context();
      down();
    },
    add(entry) {
      $('empty').hidden = true;
      $('title').textContent = session.title || 'New chat';
      keepPlace(() => $('log').append(node(entry)));
      if (entry.kind === 'user') down();
    },
    change(entry) {
      const old = nodes.get(entry);
      if (!old) return;
      const open = old.querySelector('details')?.open;
      const made = node(entry);
      if (open) made.querySelector('details').open = true;
      keepPlace(() => old.replaceWith(made));
      // An approval must be seen. Focus moves to the safe answer only if nothing is being typed.
      if (entry.state === 'asking') {
        made.scrollIntoView({ block: 'nearest' });
        if (!$('input').value) made.querySelector('.deny')?.focus();
      }
    },
    stream() { if (!queued) { queued = true; requestAnimationFrame(drawStream); } },
    end() { controls(); drawStream(); context(); },
    controls, status, progress,
    toggleExpanded() {
      expanded = !expanded;
      for (const details of $('log').querySelectorAll('.tool details')) details.open = expanded;
      return expanded;
    },
  };
}

// The sidebar list. A dot shows what each chat is doing.
export function drawSessions(sessions, { current, getRun, select, rename, remove }) {
  const list = $('sessions');
  if (list.querySelector('input')) return; // do not throw away a name being typed
  const focused = document.activeElement?.closest?.('#sessions button')?.dataset.key;
  list.replaceChildren(...sessions.map(session => {
    const run = getRun(session.id);
    const [state, label] = run?.answer ? ['asking', 'needs your approval'] : run ? ['busy', 'working']
      : session.failed ? ['failed', 'failed'] : session.unread ? ['unread', 'finished, not read'] : ['idle', ''];
    const name = session.title || 'New chat';
    const button = (key, text, attributes, onclick) =>
      el('button', { type: 'button', 'data-key': `${key}${session.id}`, ...attributes, onclick }, text);
    const item = el('li', { className: session === current ? 'current' : '' },
      button('open', '', { className: 'session', 'aria-current': String(session === current) }, () => select(session)),
      button('rename', '✎', { className: 'act', 'aria-label': `Rename ${name}` }, () => {
        const input = el('input', { value: name, 'aria-label': 'Chat name' });
        const finish = keep => {
          const value = input.value.trim();
          input.remove();
          rename(session, keep && value ? value : session.title);
        };
        input.onkeydown = e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') { e.stopPropagation(); finish(false); } };
        input.onblur = () => input.isConnected && finish(true);
        item.replaceChildren(input);
        input.select();
      }),
      // A second press confirms: losing a chat cannot be undone.
      button('delete', '🗑', { className: 'act', 'aria-label': `Delete ${name}` }, event => {
        const target = event.currentTarget;
        if (target.dataset.sure) return remove(session);
        target.dataset.sure = 'true';
        target.textContent = 'Delete?';
        target.onblur = () => { delete target.dataset.sure; target.textContent = '🗑'; };
      }));
    item.firstChild.append(el('span', { className: `state ${state}`, 'aria-hidden': 'true' }),
      el('span', { className: 'name' }, name), label ? el('span', { className: 'sr' }, `, ${label}`) : '');
    return item;
  }));
  if (focused) list.querySelector(`[data-key="${focused}"]`)?.focus();
}
