// Skills are written instructions in the SKILL.md format: frontmatter with name and description, then a body.

export function parseSkill(markdown) {
  const match = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(markdown);
  if (!match) throw new Error('A skill must start with a --- block containing name and description');
  const field = key => new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(match[1])?.[1].trim().replace(/^(["'])(.*)\1$/, '$2');
  const skill = { name: field('name'), description: field('description'), body: match[2].trim() };
  if (!/^[a-z0-9][a-z0-9-]*$/.test(skill.name ?? '')) throw new Error('The skill name must use lowercase letters, numbers and hyphens');
  if (!skill.description) throw new Error('The skill needs a description');
  if (!skill.body) throw new Error('The skill has no instructions');
  return skill;
}

export const BUILTIN_SKILLS = [
  { name: 'review', description: 'Find real bugs in existing code', body:
`Read the code and everything it calls. Look for wrong logic, unhandled failures, security holes and lost data.
For each problem give the file, the line, an input that triggers it, and the fix. Put the worst first.
Re-read the code to disprove each finding before you report it. Do not report style. Do not edit files.` },
  { name: 'debug', description: 'Find and fix the cause of a bug', body:
`1. Reproduce it, or trace the exact path that leads to the symptom.
2. State the cause in one sentence, with evidence from the code. Do not edit before you can do this.
3. Search for every caller of the code you will change. Fix the cause once, not each symptom.
4. Check the original case again, plus one nearby case.` },
  { name: 'test', description: 'Write and run useful tests', body:
`Find the test framework the project already uses and follow its style. If there is none, use the language's built-in one.
Test behaviour, not implementation: the normal case, the edges (empty, huge, malformed) and the failures.
Run the tests if you can. If one fails, decide whether the code or the test is wrong. Never weaken a test to make it pass.` },
  { name: 'explain', description: 'Explain how code works in plain language', body:
`Read the relevant files first. Start with one sentence on what the code is for. Then follow one real example through it,
naming files and functions. Point out anything surprising. Do not edit files.` },
  { name: 'refactor', description: 'Simplify code without changing what it does', body:
`Find duplication, dead code and needless layers. Search for every use before you rename or remove anything.
Make small edits that each leave the code working. Keep validation, error handling and public interfaces as they are.
Run the tests before and after if there are any.` },
  { name: 'init', description: 'Write AGENTS.md so the agent knows this project', body:
`Explore the project: file layout, package files, readme, main entry points. Write AGENTS.md with only what is not obvious:
the commands to run, build and test; how the parts fit together; rules the code follows. Keep it under 60 lines.
If AGENTS.md exists, improve it instead of replacing it.` },
];
