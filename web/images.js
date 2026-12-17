// Pictures to send with a message: chosen, pasted or dropped, shrunk, and shown as small previews.
import { el } from './render.js';

const $ = id => document.getElementById(id);
export const MAX_IMAGES = 4;
const SIDE = 1024; // longest side in pixels: enough to read a screenshot, small enough to send quickly
let pending = [];

// Returns a small JPEG as a data: address.
export async function shrink(file) {
  if (!file.type.startsWith('image/')) throw new Error(`${file.name || 'That file'} is not a picture.`);
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('That picture could not be opened.'); });
  const scale = Math.min(1, SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // transparent PNGs would turn black as JPEG
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.8);
}

function draw() {
  $('attachments').hidden = !pending.length;
  $('attachments').replaceChildren(...pending.map((url, i) => el('span', { className: 'thumb' },
    el('img', { src: url, alt: `Picture ${i + 1}` }),
    el('button', { type: 'button', className: 'icon', 'aria-label': `Remove picture ${i + 1}`, onclick: () => { pending.splice(i, 1); draw(); } }, '✕'))));
}

async function add(files, say) {
  for (const file of files) {
    if (pending.length >= MAX_IMAGES) return say(`At most ${MAX_IMAGES} pictures in one message.`);
    try { pending.push(await shrink(file)); } catch (e) { say(e.message); }
  }
  draw();
}

export const takeImages = () => { const taken = pending; pending = []; draw(); return taken; };
export const hasImages = () => pending.length > 0;

export function imageInput(say) {
  $('attach').onclick = () => $('attach-file').click();
  $('attach-file').onchange = event => { add([...event.target.files], say); event.target.value = ''; };
  const input = $('input');
  input.addEventListener('paste', event => {
    const files = [...event.clipboardData.files].filter(f => f.type.startsWith('image/'));
    if (files.length) { event.preventDefault(); add(files, say); }
  });
  const box = $('composer');
  box.addEventListener('dragover', event => { if ([...event.dataTransfer.types].includes('Files')) event.preventDefault(); });
  box.addEventListener('drop', event => {
    const files = [...event.dataTransfer.files].filter(f => f.type.startsWith('image/'));
    if (files.length) { event.preventDefault(); add(files, say); }
  });
}
