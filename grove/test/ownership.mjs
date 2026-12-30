/**
 * The claim path the host does not guard.
 *
 * Read out of the Claude Code 2.1.228 executable: the runner's own `claimTask`
 * refuses a claim on an owned task and checks blockers, but the `TaskUpdate`
 * tool a model calls merges `owner` with no ownership predicate at all. So a
 * teammate can take a task another teammate is working on, and nothing in the
 * host says no.
 *
 * What the host *does* enforce is identity: setting `status` to in_progress on
 * an unowned task makes it stamp `owner` from the acting agent. That path the
 * prelude already covers, which is why this is one rule and not a rewrite.
 *
 * The distinction under test is therefore between the two things `TaskUpdate`
 * does — claiming, which the host stamps, and assigning, which it does not — and
 * the rule governs only the second.
 *
 * Run from the plugin root: `node test/ownership.mjs`
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const project = '/work/project'
const dataDir = mkdtempSync(join(tmpdir(), 'ownership-'))
const env = {
  ...process.env,
  CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'),
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_PLUGIN_OPTION_RESIDENT: 'off',
  CLAUDE_PLUGIN_OPTION_RULES_DIR: [join(root, 'rules', 'prelude'), join(root, 'rules', 'ownership')].join(','),
}

const hook = (script, input) =>
  execFileSync('node', [join(root, 'claude-code', 'scripts', script)], {
    input: JSON.stringify({ cwd: project, ...input }),
    env,
    encoding: 'utf-8',
  })

/** One gated call, recorded when it is allowed, so later rules read what happened. */
function call(agent, toolInput) {
  const payload = { agent_id: agent, tool_name: 'TaskUpdate', tool_input: toolInput }
  const out = hook('pre-tool-use.mjs', payload)
  if (out) {
    return JSON.parse(out).hookSpecificOutput.permissionDecisionReason
  }
  hook('post-tool-use.mjs', payload)
  return undefined
}

// w1 claims t1 the way the host claims: status only, owner stamped by the host.
const claim = call('w1', { taskId: 't1', status: 'in_progress' })

// The steal the prelude already catches, because it also sets `status`, and the
// one only this rule can: an `owner` write with the status left alone.
const loud = call('w2', { taskId: 't1', status: 'in_progress', owner: 'w2' })
const quiet = call('w2', { taskId: 't1', status: 'pending', owner: 'w2' })
const reassign = call('w2', { taskId: 't1', status: 'pending', owner: 'w3' })
const handoff = call('w1', { taskId: 't1', status: 'pending', owner: 'w2' })
const fresh = call('w3', { taskId: 't9', status: 'pending', owner: 'w3' })
const backlog = call('w1', { taskId: 't1', status: 'pending' })

const checks = [
  ["w1's own claim is allowed", claim === undefined],
  ['taking a claimed task and starting it is denied', loud !== undefined],
  ['taking it without touching status is denied', quiet?.includes('no-claim-steal') === true],
  ['handing a claimed task to a third agent is denied', reassign?.includes('no-claim-steal') === true],
  ['the owner may hand it over', handoff === undefined],
  ['assigning an unclaimed task is allowed', fresh === undefined],
  ['putting your own task back to pending is allowed', backlog === undefined],
]

for (const [label, passed] of checks) {
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${label}`)
}

console.log('\n— what the agent is told')
console.log(`  ${quiet ?? '(nothing: the steal was allowed)'}`)

rmSync(dataDir, { recursive: true, force: true })
const failures = checks.filter(([, passed]) => !passed).length
console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
