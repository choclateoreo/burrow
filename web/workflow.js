// Big tasks: plan, give each step to an agent with fresh memory, review, fix. Steps run in order because
// they share files, and because a local model can only answer one request at a time.
import { runAgent, EFFORT } from './core.js';

const PLANNER = 'You are the planner of a coding team. Look at the workspace, then split the task into steps.';
const WORKER = 'You are a careful coding agent on a team. Do only your step; other agents do the rest.';
const REVIEWER = 'You are a strict code reviewer. You did not write this code. You may test it but not edit it.';

export function parsePlan(text) {
  const steps = [...text.matchAll(/^\s*(?:[-*]\s*)?(?:\*\*)?(?:step\s*)?\d+[.):]\s*(.+)$/gim)]
    .map(m => m[1].replaceAll('**', '').trim()).filter(Boolean);
  return steps.slice(0, 12);
}

export const approved = text => /^\W*APPROVED\b/im.test(text) && !/^\W*(?:NOT APPROVED|PROBLEMS?\b)/im.test(text);

export async function runWorkflow(options) {
  const { task, effort, signal } = options;
  const onEvent = options.onEvent ?? (() => {});
  const changed = new Set();
  let incomplete = false;

  const spawn = async (agent, role, prompt, extra = {}) => {
    signal?.throwIfAborted();
    const result = await runAgent({
      ...options, role, isSubagent: true, messages: [{ role: 'user', content: prompt }],
      onEvent: e => onEvent({ agent, ...e }), ...extra,
    });
    result.changed.forEach(p => changed.add(p));
    return result;
  };

  const existing = (await options.fs.list()).slice(0, 200).join('\n');
  const request = `Task:\n${task}\n\n${existing ? `Files in the workspace:\n${existing}` : 'The workspace is empty, so there is nothing to read.'}\n\n`
    + 'Answer with a numbered list of 2 to 8 steps and nothing else. Each step is one line that a developer who has not seen '
    + 'this conversation could carry out: name the files and the result. Include a step that tests the work.';
  let planned = await spawn('planner', PLANNER, request, existing ? { mode: 'plan' } : { noTools: true });
  let titles = parsePlan(planned.text);
  if (!titles.length) {
    planned = await spawn('planner', PLANNER, request, { noTools: true }); // small models can get lost in their tools
    titles = parsePlan(planned.text);
  }
  if (!titles.length) {
    onEvent({ type: 'notice', text: 'The plan was unclear, so the task will run as one step.' });
    titles = [task];
  }
  if (options.mode === 'plan') return { text: planned.text, changed: [] };

  const steps = titles.map(title => ({ title, status: 'open' }));
  const review = { title: 'Review the result', status: 'open' };
  steps.push(review);
  const show = (step, status) => { step.status = status; onEvent({ type: 'plan', steps: steps.map(s => ({ ...s })) }); };

  const notes = [];
  const overview = titles.map((t, i) => `${i + 1}. ${t}`).join('\n');
  for (const [i, title] of titles.entries()) {
    show(steps[i], 'doing');
    const done = await spawn(`step ${i + 1}`, WORKER, `Overall task:\n${task}\n\nFull plan:\n${overview}\n\n`
      + (notes.length ? `Reports from earlier steps:\n${notes.join('\n')}\n\n` : '')
      + `Your step, number ${i + 1}: ${title}\n\nDo it now, then report in three sentences what you changed and what is untested.`);
    incomplete ||= !!done.incomplete;
    // Small models sometimes report work they never did, so the facts are added to every report.
    const facts = done.changed.length ? `Files written: ${done.changed.join(', ')}` : 'No file was written in this step';
    notes.push(`${i + 1}. ${done.text.slice(0, 600) || 'no report'} [${facts}]`);
    show(steps[i], done.incomplete ? 'failed' : 'done');
  }

  show(review, 'doing');
  let verdict;
  for (let round = 0; ; round++) {
    const result = await spawn('reviewer', REVIEWER, `Task:\n${task}\n\nChanged files: ${[...changed].join(', ') || 'none'}\n\n`
      + 'Read every changed file. Check that the task is fully done and the code works. If it is right, answer with the single word '
      + 'APPROVED. Otherwise answer PROBLEMS: followed by a list giving the file, what is wrong and how to fix it.',
      { reviewOnly: true });
    verdict = result.text;
    if (approved(verdict) || round >= EFFORT[effort].fixRounds) break;
    const fix = { title: `Fix what the review found (round ${round + 1})`, status: 'open' };
    steps.splice(-1, 0, fix);
    show(fix, 'doing');
    const fixed = await spawn('fixer', WORKER, `Task:\n${task}\n\nA reviewer found these problems:\n${verdict}\n\n`
      + 'Check each one against the code and fix the real ones. Report what you changed.');
    show(fix, fixed.incomplete ? 'failed' : 'done');
  }
  const ok = approved(verdict);
  show(review, ok ? 'done' : 'failed');
  return {
    text: `${ok ? 'The reviewer approved the result.' : `The reviewer still reports problems:\n${verdict}`}`
      + `\n\nChanged files: ${[...changed].join(', ') || 'none'}\n\n${notes.join('\n')}`,
    changed: [...changed], incomplete: incomplete || !ok,
  };
}
