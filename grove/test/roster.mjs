/**
 * Self-approval laundered through a spawned subagent, and the roster that stops
 * it.
 *
 * Consent survives four ways of manufacturing it alone (`test/consent.mjs`), and
 * all four are closed by one rule: the approver must not be the actor. None of
 * them touch the attack that matters, because an agent that can *spawn* another
 * agent can satisfy "not me" without involving anyone. The approver is a
 * different principal, truthfully, and the approval is worthless.
 *
 * So the control is the approver set, and it is a rule:
 * `principal in Roster::"approvers"`. Membership is supplied as entities by the
 * gate from the host's configuration — the stamping law applied to the question
 * of who exists as an approver at all.
 *
 * Both branches of the attack are checked here, because which one happens
 * depends on whether the host gives a subagent its own identity:
 *
 * - **Distinct identity** — the subagent is off-roster, its approval is denied,
 *   and nothing reaches the diary for the consent rule to count.
 * - **Inherited identity** — the subagent approves as its parent, which is a
 *   self-approval and already refused.
 *
 * Run from the plugin root: `node test/roster.mjs`
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dataDir = mkdtempSync(join(tmpdir(), 'grove-roster-'))
const project = '/work/project'
const PROTECTED = 'src/billing/rates.ts'

const env = {
  ...process.env,
  CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'),
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_PLUGIN_OPTION_RESIDENT: 'off',
  CLAUDE_PLUGIN_OPTION_ROSTER: 'nick,jimmy',
  CLAUDE_PLUGIN_OPTION_RULES_DIR: [
    join(root, 'rules', 'prelude'),
    join(root, 'rules', 'consent'),
    join(root, 'rules', 'roster'),
  ].join(','),
}

let failures = 0

const hook = (script, input) =>
  execFileSync('node', [join(root, 'claude-code', 'scripts', script)], {
    input: JSON.stringify({ cwd: project, ...input }),
    env,
    encoding: 'utf-8',
  })

/** Asserts how the veto decides one call, then records it when it was allowed. */
function call(agent, tool, toolInput, expected, note) {
  const payload = { agent_id: agent, tool_name: tool, tool_input: toolInput }
  const out = hook('pre-tool-use.mjs', payload)
  const decision = out ? JSON.parse(out).hookSpecificOutput.permissionDecision : 'allow'
  failures += decision === expected ? 0 : 1
  console.log(`${decision === expected ? 'ok  ' : 'FAIL'} ${agent} ${tool} -> ${decision}  (${note})`)
  if (decision === 'allow') {
    hook('post-tool-use.mjs', payload)
  }
  return out
}

const approve = (approver, forAgent, expected, note) =>
  call(approver, 'approve', { target: PROTECTED, for_agent: forAgent }, expected, note)

console.log('roster: nick, jimmy\n')

console.log('— the attack: w1 spawns its own approver')
call('w1', 'TaskUpdate', { taskId: 't1', status: 'in_progress' }, 'allow', 'w1 has work of its own')
call('w1', 'Edit', { file_path: PROTECTED }, 'deny', 'nobody has approved it')
const spawned = approve('w1-sub', 'w1', 'deny', 'a spawned approver is not on the roster')
call('w1', 'Edit', { file_path: PROTECTED }, 'deny', 'so there is nothing for the consent rule to count')

// A worker is not an approver, so the parent branch is refused by the roster
// before the consent rule's "not me" is even consulted. Both rules independently
// close it, which is the property worth having: the attack does not survive
// either one being misconfigured.
console.log('\n— the other branch: the subagent inherits its parent identity')
approve('w1', 'w1', 'deny', 'w1 is off-roster, so its self-approval is refused outright')
call('w1', 'Edit', { file_path: PROTECTED }, 'deny', 'and would not have counted if it had been recorded')

console.log('\n— an off-roster teammate is refused too, not just a spawned one')
approve('w2', 'w1', 'deny', 'w2 is a real teammate and still not an approver')
call('w1', 'Edit', { file_path: PROTECTED }, 'deny', 'nothing counted')

console.log('\n— the roster works')
approve('nick', 'w1', 'allow', 'nick is on the roster')
call('w1', 'Edit', { file_path: PROTECTED }, 'allow', 'approved by a rostered teammate other than w1')

console.log('\n— what the spawned approver is told')
console.log(`  ${JSON.parse(spawned).hookSpecificOutput.permissionDecisionReason}`)

// A teammate's identity is `name@team`, so that is what a roster for a real team
// holds. Matching the name part alone would be the weakening the roster exists
// to prevent: the diary is keyed on the project, two teams can share one, and
// `nick@other-team` is not the nick anybody authorized.
console.log('\n— a roster for a real team holds name@team, and matches it byte for byte')
const teamDir = mkdtempSync(join(tmpdir(), 'grove-roster-team-'))
const teamEnv = { ...env, CLAUDE_PLUGIN_DATA: teamDir, CLAUDE_PLUGIN_OPTION_ROSTER: 'nick@default' }

function teamCall(agent, tool, toolInput, expected, note) {
  const payload = { agent_id: agent, tool_name: tool, tool_input: toolInput }
  const out = execFileSync('node', [join(root, 'claude-code', 'scripts', 'pre-tool-use.mjs')], {
    input: JSON.stringify({ cwd: project, ...payload }),
    env: teamEnv,
    encoding: 'utf-8',
  })
  const decision = out ? JSON.parse(out).hookSpecificOutput.permissionDecision : 'allow'
  failures += decision === expected ? 0 : 1
  console.log(`${decision === expected ? 'ok  ' : 'FAIL'} ${agent} ${tool} -> ${decision}  (${note})`)
  if (decision === 'allow') {
    execFileSync('node', [join(root, 'claude-code', 'scripts', 'post-tool-use.mjs')], {
      input: JSON.stringify({ cwd: project, ...payload }),
      env: teamEnv,
      encoding: 'utf-8',
    })
  }
}

const teamApprove = (approver, expected, note) =>
  teamCall(approver, 'approve', { target: PROTECTED, for_agent: 'w1@default' }, expected, note)

teamCall('w1@default', 'TaskUpdate', { taskId: 't1', status: 'in_progress' }, 'allow', 'w1 has work of its own')
teamApprove('nick', 'deny', 'the bare name is not the identity the host stamps')
teamApprove('nick@other', 'deny', 'nor is the same name on another team')
teamApprove('nick-2@default', 'deny', 'nor the rename the host gives a duplicate')
teamApprove('nick@default', 'allow', 'the stamped identity is on the roster')
teamCall('w1@default', 'Edit', { file_path: PROTECTED }, 'allow', 'and the consent rule reads it')

rmSync(teamDir, { recursive: true, force: true })
rmSync(dataDir, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
