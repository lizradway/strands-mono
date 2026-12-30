/**
 * A rule that does not block: the advice tier.
 *
 * The property under test is a negative one — the advice half can never change a
 * verdict — so most of this is spent trying to make it. A rule of advice is given a
 * call it forbids and the call has to run; it is put beside a denial and has to
 * be dropped; it is given a policy that does not type-check and has to fail the
 * whole rule set rather than be waved through as "only advice".
 *
 * The engine half is asserted on the value it computes; that the emitted note
 * then reaches the model is the host's behaviour, verified by hand against Claude
 * Code 2.1.228 rather than asserted here.
 *
 * Run from the plugin root: `node test/advice.mjs`
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dataDir = mkdtempSync(join(tmpdir(), 'grove-advice-'))
const env = {
  ...process.env,
  CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'),
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_PLUGIN_OPTION_RULES_DIR: [join(root, 'rules', 'prelude'), join(root, 'rules', 'advice')].join(','),
  // Decided in-process, so a stale resident engine from another test cannot
  // answer for a rule set this one just wrote.
  CLAUDE_PLUGIN_OPTION_RESIDENT: 'off',
}
const project = '/work/advice'

let failures = 0

function report(passed, line, note) {
  failures += passed ? 0 : 1
  console.log(`  ${passed ? '✓' : '✗'} ${line}${note ? `  — ${note}` : ''}`)
}

function hook(script, input, overrides) {
  return execFileSync('node', [join(root, 'claude-code', 'scripts', script)], {
    input: JSON.stringify({ cwd: project, ...input }),
    env: { ...env, ...overrides },
    encoding: 'utf-8',
  })
}

/** Runs one call through both hooks, returning the verdict and whatever note came back. */
function call(agent, tool, toolInput, overrides) {
  const payload = { agent_id: agent, tool_name: tool, tool_input: toolInput }
  const before = hook('pre-tool-use.mjs', payload, overrides)
  const decision = before ? JSON.parse(before).hookSpecificOutput : undefined
  if (decision?.permissionDecision === 'deny') {
    return { allowed: false, reason: decision.permissionDecisionReason }
  }
  const after = hook('post-tool-use.mjs', payload, overrides)
  return { allowed: true, note: after ? JSON.parse(after).hookSpecificOutput?.additionalContext : undefined }
}

console.log('\n— the engine computes a verdict and a note separately')
process.env.CLAUDE_PLUGIN_DATA = dataDir
const { compile } = await import(join(root, 'lib', 'engine.mjs'))
const engine = compile([join(root, 'rules', 'prelude'), join(root, 'rules', 'advice')].join(','), [])

const claim = engine.decide('TaskUpdate', { taskId: 't1', status: 'in_progress', agent: 'w1' }, 'w1')
report(claim.denial === undefined, 'an unplanned claim is allowed', 'no enforced rule forbids it')
report(claim.advice[0]?.id === 'prefer-plan-before-claim', `the note names the advice: ${claim.advice[0]?.id}`)
report(
  claim.advice[0]?.statement.startsWith('Record how a task will be done'),
  "the note is the rule's own statement, not a paraphrase"
)

console.log('\n— a note never rides a denial')
engine.append([
  { kind: 'response', tool: 'TaskUpdate', agent: 'w1', input: { taskId: 't1', status: 'in_progress' }, ts: now() },
])
const doubled = engine.decide('TaskUpdate', { taskId: 't1', status: 'in_progress', agent: 'w2' }, 'w2')
report(doubled.denial?.id === 'no-double-claim', 'the second claim is denied by the enforced rule')
report(
  doubled.advice.length === 0,
  'the advice it also breaks is dropped',
  'a denial already says what to fix; a note beside it is noise'
)

console.log('\n— every advisory that applies comes back, not the first')
const several = mkdtempSync(join(tmpdir(), 'grove-advice-several-'))
for (const [file, id, statement, scope] of [
  ['01-one.dw', 'advice-one', 'Prefer the first thing.', 'agent'],
  ['02-two.dw', 'advice-two', 'Prefer the second thing.', 'agent'],
  // A third scope, so the accumulation is across authorizers and not only across
  // rules inside one: the halves are compiled per scope, and reading the first
  // hit would have stopped at the first scope that fired.
  ['03-three.dw', 'advice-three', 'Prefer the third thing.', 'team'],
]) {
  writeFileSync(
    join(several, file),
    [
      `@id("${id}")`,
      `@statement("${statement}")`,
      `@scope("${scope}")`,
      '@status("advice")',
      'forbid(principal, action == Action::"Write", resource);',
    ].join('\n')
  )
}
const all = compile(several, [])
const three = all.decide('Write', { file_path: 'src/a.ts' }, 'w1')
report(
  JSON.stringify(three.advice.map((entry) => entry.id).sort()) ===
    JSON.stringify(['advice-one', 'advice-three', 'advice-two']),
  `all three applicable advisories come back: ${three.advice.map((entry) => entry.id).join(', ')}`,
  'advice refuses nothing, so the first is not the answer'
)
report(
  three.advice.filter((entry) => entry.scope === 'team').length === 1,
  'each entry keeps the scope it was decided in'
)

const listed = call('w1', 'Write', { file_path: 'src/a.ts' }, { CLAUDE_PLUGIN_OPTION_RULES_DIR: several })
report(
  listed.allowed && listed.note.includes('3 rules of advice apply'),
  'the note says up front how many there are',
  'a model reading the first must not take it for the whole'
)
report(
  ['advice-one', 'advice-two', 'advice-three'].every((id) => listed.note.includes(id)),
  'and every statement carries its own id',
  'the id is the only handle for asking why one applies'
)

console.log('\n— the advice half cannot refuse anything')
const only = mkdtempSync(join(tmpdir(), 'grove-advice-rules-'))
writeFileSync(
  join(only, '01-prefer-nothing.dw'),
  [
    '@id("prefer-nothing")',
    '@statement("Prefer not to write this file at all.")',
    '@scope("agent")',
    '@status("advice")',
    'forbid(principal, action == Action::"Write", resource);',
  ].join('\n')
)
const unconditional = call('w1', 'Write', { file_path: 'src/a.ts' }, { CLAUDE_PLUGIN_OPTION_RULES_DIR: only })
report(
  unconditional.allowed,
  'a rule set of nothing but an unconditional advisory forbid allows the call',
  'the one thing that must never regress'
)
report(unconditional.note?.includes('prefer-nothing'), `and the call comes back carrying it: ${unconditional.note}`)

console.log('\n— a block and a note cannot be read for each other')
const hard = mkdtempSync(join(tmpdir(), 'grove-advice-hard-'))
writeFileSync(
  join(hard, '01-forbid-nothing.dw'),
  [
    '@id("forbid-nothing")',
    '@statement("Do not write this file at all.")',
    '@scope("agent")',
    'forbid(principal, action == Action::"Write", resource);',
  ].join('\n')
)
// The same policy in both tiers, so the only difference in what comes back is
// how the two tiers are rendered.
const blocked = call('w1', 'Write', { file_path: 'src/a.ts' }, { CLAUDE_PLUGIN_OPTION_RULES_DIR: hard })
report(
  !blocked.allowed && blocked.reason.startsWith('Blocked:') && blocked.reason.includes('did not run'),
  'a denial opens with the tier and says the call did not run'
)
report(
  unconditional.note.startsWith('Advisory:') && unconditional.note.includes('the call ran'),
  'a note opens with the tier and says the call ran'
)
report(
  !blocked.reason.includes('Advisory') && !unconditional.note.includes('Blocked'),
  'neither message carries the other tier\'s word',
  'the whole point: an agent reads the first word'
)

console.log('\n— an advice rule is type-checked as strictly as an enforced one')
const broken = mkdtempSync(join(tmpdir(), 'grove-advice-broken-'))
writeFileSync(
  join(broken, '01-nonsense.dw'),
  [
    '@id("nonsense")',
    '@statement("Prefer not to do the thing that is not a thing.")',
    '@scope("agent")',
    '@status("advice")',
    'forbid(principal, action == Action::"NotATool", resource);',
  ].join('\n')
)
const refused = call('w1', 'Write', { file_path: 'src/a.ts' }, { CLAUDE_PLUGIN_OPTION_RULES_DIR: broken })
report(
  !refused.allowed && refused.reason.includes('could not be compiled'),
  'a rule set with a malformed advice rule fails closed',
  'being unenforceable is not a reason to skip validating it'
)

console.log('\n— an unknown status is rejected the way an unknown scope is')
const bogus = mkdtempSync(join(tmpdir(), 'grove-advice-bogus-'))
writeFileSync(
  join(bogus, '01-maybe.dw'),
  ['@id("maybe")', '@statement("Maybe.")', '@scope("agent")', '@status("maybe")', 'forbid(principal, action == Action::"Write", resource);'].join('\n')
)
const rejected = call('w1', 'Write', { file_path: 'src/a.ts' }, { CLAUDE_PLUGIN_OPTION_RULES_DIR: bogus })
report(!rejected.allowed && rejected.reason.includes('@status'), 'the rule set does not load', rejected.reason?.slice(0, 80))

console.log('\n— the note is delivered once, to the call it was computed for')
const first = call('w3', 'TaskUpdate', { taskId: 't9', status: 'in_progress' })
report(first.allowed && first.note?.includes('prefer-plan-before-claim'), 'the claim runs and carries the note')
const stray = hook('post-tool-use.mjs', {
  agent_id: 'w3',
  tool_name: 'TaskUpdate',
  tool_input: { taskId: 't9', status: 'in_progress' },
})
// The claim state is recomputed on every task call and is not a note, so a second
// delivery still carries it. What must not come back twice is the advisory.
report(
  !stray.includes('Advisory:') && !stray.includes('prefer-plan-before-claim'),
  'a second PostToolUse for the same call delivers the note no second time',
  'draining it is part of taking it'
)

console.log('\n— the brief separates the two, because the first heading claims enforcement')
const brief = JSON.parse(hook('brief.mjs', { agent_id: 'w1', prompt: 'continue' })).hookSpecificOutput.additionalContext
const inForce = brief.split('## Advice the team has set')[0]
report(!inForce.includes('prefer-plan-before-claim'), 'the advice is not listed under "rules in force"')
report(
  brief.includes('These are not enforced. A call that ignores one runs, and comes back carrying the note.'),
  'and the advice section says what it is'
)

for (const dir of [dataDir, several, only, hard, broken, bogus]) {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)

function now() {
  return Math.floor(Date.now() / 1000)
}
