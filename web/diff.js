// A line diff, so the Changes tab and approval cards show only what really changed.
const MAX_CELLS = 4_000_000;

export function diffLines(before, after) {
  const a = before === null || before === undefined ? [] : before.split('\n');
  const b = after === null || after === undefined ? [] : after.split('\n');
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const x = a.slice(start, a.length - end), y = b.slice(start, b.length - end);
  const row = (kind, text) => ({ kind, text });
  const middle = [];
  // shortcut: files whose changed region exceeds about 2000 by 2000 lines show as one block; use Myers if that matters.
  if (x.length * y.length > MAX_CELLS) middle.push(...x.map(t => row('del', t)), ...y.map(t => row('add', t)));
  else {
    const width = y.length + 1;
    const best = new Uint32Array((x.length + 1) * width); // longest common subsequence of the two tails
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        best[i * width + j] = x[i] === y[j] ? best[(i + 1) * width + j + 1] + 1
          : Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { middle.push(row('same', x[i])); i++; j++; }
      else if (i < x.length && (j >= y.length || best[(i + 1) * width + j] >= best[i * width + j + 1])) middle.push(row('del', x[i++]));
      else middle.push(row('add', y[j++]));
    }
  }
  return [...a.slice(0, start).map(t => row('same', t)), ...middle, ...a.slice(a.length - end).map(t => row('same', t))];
}

export const counts = rows => ({
  added: rows.filter(r => r.kind === 'add').length, removed: rows.filter(r => r.kind === 'del').length,
});

// Keeps `context` lines around each change; longer unchanged runs become one gap.
export function fold(rows, context = 3) {
  const near = new Array(rows.length).fill(false);
  rows.forEach((r, i) => {
    if (r.kind === 'same') return;
    for (let k = Math.max(0, i - context); k <= Math.min(rows.length - 1, i + context); k++) near[k] = true;
  });
  const out = [];
  rows.forEach((r, i) => {
    if (near[i]) out.push(r);
    else if (out.at(-1)?.kind === 'gap') out.at(-1).lines++;
    else out.push({ kind: 'gap', lines: 1 });
  });
  return out;
}
