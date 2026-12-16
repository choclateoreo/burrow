// The working line: a turning star, a changing word, the time and roughly how much has been written.
const FRAMES = ['·', '✢', '✳', '✶', '✻', '✽'];
const CYCLE = [...FRAMES, ...[...FRAMES].reverse()];
const WORDS = ['Digging', 'Burrowing', 'Tunnelling', 'Sniffing around', 'Scratching away', 'Pondering', 'Tinkering',
  'Puzzling', 'Brewing', 'Untangling', 'Nibbling', 'Noodling'];

export function spinner(node) {
  const [star, word, detail] = ['star', 'word', 'detail'].map(name => node.querySelector(`.${name}`));
  let timer = null, run = null, tick = 0;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  function draw() {
    tick++;
    star.textContent = calm.matches ? '✻' : CYCLE[tick % CYCLE.length];
    const seconds = Math.floor((Date.now() - run.started) / 1000);
    // The word changes every few seconds, starting somewhere different for each run.
    word.textContent = `${WORDS[(Math.floor(seconds / 8) + run.started) % WORDS.length]}…`;
    const tokens = Math.round(run.chars / 3);
    detail.textContent = `${seconds}s${tokens ? ` · ↓ ${tokens > 999 ? `${(tokens / 1000).toFixed(1)}k` : tokens} tokens` : ''} · esc to stop`;
  }

  // Shows the given run, or hides the line when there is none.
  return function show(next) {
    run = next ?? null;
    node.hidden = !run;
    clearInterval(timer);
    timer = run ? setInterval(draw, 120) : null;
    if (run) draw();
  };
}
