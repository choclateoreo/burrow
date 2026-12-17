// The mole above the message box: paces, naps or lies down at random, and types in Workflow or Persist.
const box = document.getElementById('mole'), app = document.getElementById('app');
const critter = box.firstElementChild;
const between = (a, b) => a + Math.random() * (b - a);
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches && !document.documentElement.hasAttribute('data-motion');

let x = 0, way = 1, state = '', until = 0, last = 0;

function become(next, ms = Infinity) {
  state = next;
  until = performance.now() + ms;
  box.dataset.state = next;
}
const walk = () => { if (Math.random() < .3) way = -way; become('walk', between(3000, 11000)); };
const rest = () => become(Math.random() < .35 ? 'lie' : 'sleep', between(5000, 12000));
const working = () => !!app.dataset.mode;

// Starting work: stop where it is and take the laptop out. Stopping: put it away, then carry on.
new MutationObserver(() => {
  if (working() && state !== 'work') become('work');
  else if (!working() && state === 'work') become('stow', 900);
}).observe(app, { attributes: true, attributeFilter: ['data-mode'] });

function frame(now) {
  const dt = Math.min(now - last, 100) / 1000;
  last = now;
  if (now >= until) (state === 'walk' ? rest : walk)();
  const room = box.clientWidth - critter.offsetWidth;
  if (state === 'walk' && !still()) {
    x += way * 28 * dt;
    if (x <= 0 || x >= room) way = -way;
  }
  x = Math.max(0, Math.min(x, room));
  critter.style.transform = `translateX(${x}px)`;
  box.classList.toggle('left', way < 0);
  requestAnimationFrame(frame);
}
x = between(0, 200);
walk();
if (working()) become('work');
requestAnimationFrame(frame);
