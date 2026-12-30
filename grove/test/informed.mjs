/**
 * Telling a member who holds what, which is the cheap half of enforcement.
 *
 * A refusal costs the team a whole turn at full context — the member spends a call,
 * gets nothing, and tries again. Of the 67 claim refusals in the first thirteen
 * checked trials, 23 were a repeat guess by a member that had already been refused
 * once and 13 were a claim on a task a teammate had finished: 36 turns bought with
 * information the layer already had on disk.
 *
 * So the task table goes out on two channels, and this covers both:
 *
 * - **On a refusal**, named in the reason, because that is the one message a blocked
 *   model is certain to read and a rule statement cannot say which tasks are free.
 * - **On every permitted task call**, carried by `PostToolUse`, because a member that
 *   knows the state before it picks never has to be refused at all. That channel is
 *   free: the turn has already happened.
 *
 * The negative case matters as much as the positive. A member writing a file is not
 * choosing between tasks, so a write must not carry the table — paying thirty tokens
 * on every edit to answer a question nobody asked is how this stops being cheap.
 *
 * Run from the plugin root: `node test/informed.mjs`
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const project = '/work/project'
const dataDir = mkdtempSync(join(tmpdir(), 'grove-informed-'))
const env = {
  ...process.env,
  CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'),
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_PLUGIN_OPTION_RESIDENT: 'off',
  CLAUDE_PLUGIN_OPTION_RULES_DIR: join(root, 'rules', 'prelude'),
}

let failures = 0

const hook = (script, input) =>
  execFileSync('node', [join(root, 'claude-code', 'scripts', script)], {
    input: JSON.stringify({ cwd: project, ...input }),
    env,
    encoding: 'utf-8',
  })

function report(ok, what, detail) {
  failures += ok ? 0 : 1
  console.log(`  ${ok ? '✓' : '✗'} ${what}${detail ? `  — ${detail}` : ''}`)
}

/** One call through both hooks: the verdict, and whatever text came back with it. */
function call(agent, tool, toolInput) {
  const payload = { agent_id: agent, tool_name: tool, tool_input: toolInput }
  const pre = hook('pre-tool-use.mjs', payload)
  const reason = pre ? JSON.parse(pre).hookSpecificOutput.permissionDecisionReason : undefined
  if (reason) {
    return { allowed: false, reason }
  }
  const post = hook('post-tool-use.mjs', payload)
  return { allowed: true, context: post ? JSON.parse(post).hookSpecificOutput.additionalContext : '' }
}

const claim = (agent, taskId) => call(agent, 'TaskUpdate', { taskId, status: 'in_progress' })

console.log('— the state rides the call that already happened')
const firstClaim = claim('alice', '1')
report(firstClaim.allowed, 'alice claims 1')
report(
  firstClaim.context.includes('You hold 1'),
  'and is told she holds it',
  'the diary is written before the state is read, so the call reports itself'
)
report(
  !firstClaim.context.includes('(alice)'),
  'without being told she holds it twice',
  'her own claims are hers, not a teammate’s'
)

const second = claim('bob', '2')
report(
  second.allowed && second.context.includes('1 (alice)') && second.context.includes('You hold 2'),
  'bob’s own claim names alice’s too',
  second.context
)
report(second.context.includes('free to claim'), 'and says the rest are free')

console.log('\n— the refusal names what it cannot name by rule')
const collision = claim('carol', '2')
report(!collision.allowed, 'carol is refused task 2')
report(collision.reason.includes('no-double-claim'), 'with the rule named')
report(
  collision.reason.includes('1 (alice)') && collision.reason.includes('2 (bob)'),
  'and the holders named',
  'a second blind guess is a second wasted turn'
)
report(
  !collision.reason.includes('You hold'),
  'and nothing claimed of carol’s own',
  'she holds none of them'
)

console.log('\n— a release puts the task back in the table')
const handoff = call('bob', 'release', { taskId: '2' })
report(handoff.allowed && !handoff.context.includes('2 ('), 'bob releases 2 and it leaves the table')
const retry = claim('carol', '2')
report(retry.allowed && retry.context.includes('You hold 2'), 'carol takes it up')

console.log('\n— a completion closes it rather than freeing it')
const done = call('carol', 'TaskUpdate', { taskId: '2', status: 'completed' })
report(done.allowed && !done.context.includes('You hold 2'), 'carol closes 2 and stops holding it')
report(done.context.includes('Already finished: 2'), 'and the table says so')
const reclaim = claim('bob', '2')
report(!reclaim.allowed, 'a finished task is not a free one', 'only a release reopens an id')
report(
  reclaim.reason.includes('Already finished: 2'),
  'and the refusal says which state it was in',
  '"anything not listed is free" is false unless the done tasks are listed'
)

console.log('\n— nothing else pays for it')
const write = call('alice', 'Write', { file_path: 'src/schedule.ts' })
report(write.allowed, 'alice writes under her claim')
report(
  !write.context.includes('Held right now'),
  'and the write carries no claim table',
  'a write is not a choice between tasks'
)

console.log('\n— and the observe-only arm is told nothing')
// This hook records in both modes, because the control arm is scored from the same
// diary. If it also spoke in both, the control would be half-coordinated and the
// comparison would be measuring the difference between two interventions.
const claimOf9 = { agent_id: 'dave', tool_name: 'TaskUpdate', tool_input: { taskId: '9', status: 'in_progress' } }
const observed = hook('post-tool-use.mjs', claimOf9)
const quiet = execFileSync('node', [join(root, 'claude-code', 'scripts', 'post-tool-use.mjs')], {
  input: JSON.stringify({ cwd: project, ...claimOf9, tool_input: { taskId: '10', status: 'in_progress' } }),
  env: { ...env, CLAUDE_PLUGIN_OPTION_ENFORCE: 'off' },
  encoding: 'utf-8',
})
report(observed.includes('Held right now'), 'the checked arm hears the table')
report(quiet === '', 'the observe-only arm hears nothing')
const held = [...hook('brief.mjs', { agent_id: 'erin' }).matchAll(/`(\d+)` — dave/g)].map((match) => match[1])
report(
  held.includes('9') && held.includes('10'),
  'but both calls were recorded',
  'silence is about what is said, not what is kept'
)

console.log('\n— the pick-order hint is off unless asked for, and silent unless it is sure')
report(!firstClaim.context.includes('lowest-numbered'), 'no hint by default')
const hinted = (agent, taskId, overrides) =>
  JSON.parse(
    execFileSync('node', [join(root, 'claude-code', 'scripts', 'post-tool-use.mjs')], {
      input: JSON.stringify({
        cwd: project,
        agent_id: agent,
        tool_name: 'TaskUpdate',
        tool_input: { taskId, status: 'in_progress' },
      }),
      env: { ...env, CLAUDE_PLUGIN_OPTION_PICK_ORDER: 'on', ...overrides },
      encoding: 'utf-8',
    })
  ).hookSpecificOutput.additionalContext
// Tasks 9 and 10 are already in this diary from the arm check above, and no
// TaskCreate ever was — so the id universe is unknown and the hint cannot be true.
report(
  !hinted('alice', '1').includes('lowest-numbered'),
  'withheld when no TaskCreate bounds the id range',
  'a hint naming a task the host never minted is worse than none'
)
const seeded = mkdtempSync(join(tmpdir(), 'grove-informed-pick-'))
const inSeeded = (agent, tool, toolInput) =>
  execFileSync('node', [join(root, 'claude-code', 'scripts', `${tool}.mjs`)], {
    input: JSON.stringify({ cwd: '/work/seeded', agent_id: agent, tool_name: 'TaskCreate', tool_input: toolInput }),
    env: { ...env, CLAUDE_PLUGIN_DATA: seeded, CLAUDE_PLUGIN_OPTION_PICK_ORDER: 'on' },
    encoding: 'utf-8',
  })
for (let task = 1; task <= 5; task += 1) {
  inSeeded('lead', 'post-tool-use', { subject: `task ${task}` })
}
const pickEnv = { CLAUDE_PLUGIN_DATA: seeded, CLAUDE_PLUGIN_OPTION_PICK_ORDER: 'on' }
const seededCall = (agent, taskId) =>
  JSON.parse(
    execFileSync('node', [join(root, 'claude-code', 'scripts', 'post-tool-use.mjs')], {
      input: JSON.stringify({
        cwd: '/work/seeded',
        agent_id: agent,
        tool_name: 'TaskUpdate',
        tool_input: { taskId, status: 'in_progress' },
      }),
      env: { ...env, ...pickEnv },
      encoding: 'utf-8',
    })
  ).hookSpecificOutput.additionalContext
const one = seededCall('alice', '1')
report(one.includes('lowest-numbered free task, which is 2'), 'with five seeded, holding 1 points at 2', one)
const two = seededCall('bob', '2')
report(two.includes('which is 3'), 'and holding 1 and 2 points at 3', two)

rmSync(seeded, { recursive: true, force: true })
rmSync(dataDir, { recursive: true, force: true })
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
