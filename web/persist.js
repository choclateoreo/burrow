// Persist: keep improving the work until a panel of picky reviewers is satisfied.
import { runAgent } from './core.js';
import { approved } from './workflow.js';

export const ROUNDS = 10;
export const PANEL = [
  ['grumpy reviewer', 'grumpy and unimpressed. You have seen every bug before. You hunt for broken logic and sloppy code'],
  ['worried reviewer', 'anxious, sure that something will go wrong. You hunt for edge cases, bad input, lost data and security holes'],
  ['disappointed reviewer', 'quietly disappointed because you expected better. You hunt for poor design, unfinished details, confusing wording and accessibility gaps'],
  ['impatient reviewer', 'impatient and want it to just work. You check that everything asked for is really there and easy to use'],
  ['hacker', 'a hacker who loves breaking things. You attack the code with hostile and strange input: injection, oversized or empty values, fast repeated clicks, tampered storage. Say exactly what input breaks it'],
  ['coding expert', 'a calm senior developer. You find the root cause of what is wrong and tell the author exactly how to fix it, with the corrected code when it is short'],
];

export async function runPanel({ task, reply, changed, ...options }) {
  const { signal, messages } = options;
  const onEvent = options.onEvent ?? (() => {});
  const files = new Set(changed);
  const steps = [];
  const show = () => onEvent({ type: 'plan', steps: steps.map(s => ({ ...s })) });
  const begin = title => { const step = { title, status: 'doing' }; steps.push(step); show(); return step; };
  const finish = (step, status) => { step.status = status; show(); };
  const note = text => onEvent({ type: 'notice', text });
  let report = reply, idle = 0;

  for (let round = 1; ; round++) {
    const review = begin(`Round ${round}: the panel reviews`);
    const complaints = [];
    for (const [name, mood] of PANEL) { // one at a time, because free and local models take few requests
      signal?.throwIfAborted();
      const result = await runAgent({
        ...options, isSubagent: true, reviewOnly: true,
        role: `You are a very picky reviewer who is ${mood}. Write in that voice. You did not do this work. You may read and test it but not edit it.`,
        messages: [{ role: 'user', content: `Task:\n${task}\n\nChanged files: ${[...files].join(', ') || 'none'}\n\n`
          + `The author's report:\n${report.slice(0, 1500)}\n\nCheck the work yourself. Complain only about real problems that matter for this task. `
          + 'If there are none, end with the single word APPROVED on its own line. Otherwise end with PROBLEMS: and a short list of '
          + 'the file, what is wrong and how to fix it.' }],
        onEvent: e => onEvent({ agent: name, ...e }),
      });
      if (!approved(result.text)) complaints.push(`The ${name} says:\n${result.text.slice(0, 1200)}`);
    }
    finish(review, complaints.length ? 'failed' : 'done');
    if (!complaints.length) return note(`The whole panel approved after ${round} round${round > 1 ? 's' : ''}.`);
    if (round >= ROUNDS) return note(`Persist stopped after ${ROUNDS} rounds. ${complaints.length} reviewer(s) still have complaints above.`);

    const fix = begin(`Round ${round}: fix ${complaints.length} review(s)`);
    messages.push({ role: 'user', content: `The task:\n${task}\n\nA panel reviewed your work.\n\n${complaints.join('\n\n')}\n\n`
      + 'Check each point against the files. Fix the real ones now, using your tools. Then report what you changed and what you rejected.' });
    const result = await runAgent(options);
    result.changed.forEach(p => files.add(p));
    report = result.text;
    finish(fix, 'done');
    idle = result.changed.length ? 0 : idle + 1;
    if (idle >= 2) return note('Persist stopped: two rounds in a row changed no files, so it is not getting further.');
  }
}
