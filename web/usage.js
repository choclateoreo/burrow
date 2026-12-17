// Counts the tokens used in this browser, per service. Nothing is sent anywhere.
const KEY = 'burrow.usage';
const today = () => new Date().toLocaleDateString('en-CA');

export function readUsage() {
  try { return JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { return {}; }
}
export const clearUsage = () => localStorage.removeItem(KEY);

// About 4 characters per token, for services that report no count and for replies that were stopped.
const guess = text => Math.ceil(text.length / 4);

// `reported` is { input, output } from the service, if it gave one.
export function countUsage(service, messages, text, reported) {
  const input = reported?.input ?? guess(messages.map(m => m.content).join('')), output = reported?.output ?? guess(text);
  const all = readUsage(), old = all[service] ?? { input: 0, output: 0 };
  const day = today();
  all[service] = {
    input: old.input + input, output: old.output + output,
    day, today: (old.day === day ? old.today : 0) + input + output,
    estimated: !!old.estimated || !reported,
  };
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* counting must never break a reply */ }
}

// Rows for the page, OpenRouter and Groq always first, then a total.
export function usageRows(all = readUsage()) {
  const rows = [...new Set(['OpenRouter', 'Groq', ...Object.keys(all)])].map(name => {
    const { input = 0, output = 0, day, today: n = 0, estimated = false } = all[name] ?? {};
    return { name, input, output, total: input + output, today: day === today() ? n : 0, estimated };
  });
  const sum = key => rows.reduce((n, row) => n + row[key], 0);
  return [...rows, { name: 'Total', input: sum('input'), output: sum('output'), total: sum('total'), today: sum('today'), estimated: rows.some(r => r.estimated) }];
}
