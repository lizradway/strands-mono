/**
 * The two-person rule, driven through the real hook scripts: an act no agent can
 * authorize alone.
 *
 * Every assertion below is an attempt to manufacture consent without a second
 * person — approving your own act, riding a teammate's approval, riding a
 * teammate's *self*-approval, repeating one approver to reach a count of two.
 * All four are refused by the rule itself, not by a check beside it. The gate's
 * only contribution is to stamp who is acting; the arithmetic is Dogwood's.
 *
 * Run from the plugin root: `node test/consent.mjs [k]`
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const K = Number(process.argv[2] ?? 1)
const dataDir = mkdtempSync(join(tmpdir(), 'grove-consent-'))
const env = {
  ...process.env,
  CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'),
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_PLUGIN_OPTION_RULES_DIR: [
    join(root, 'rules', 'prelude'),
    join(root, 'rules', K > 1 ? 'quorum' : 'consent'),
  ].join(','),
}
const project = '/work/project'
const PROTECTED = 'src/billing/rates.ts'

let failures = 0

function hook(script, input) {
  return execFileSync('node', [join(root, 'claude-code', 'scripts', script)], {
    input: JSON.stringify({ cwd: project, ...input }),
    env,
    encoding: 'utf-8',
  })
}

/** Asserts how the veto decides one call, then records it when it was allowed. */
function call(agent, tool, toolInput, expected, note) {
  const payload = { agent_id: agent, tool_name: tool, tool_input: toolInput }
  const out = hook('pre-tool-use.mjs', payload)
  const decision = out ? JSON.parse(out).hookSpecificOutput.permissionDecision : 'allow'
  report(decision === expected, `${agent} ${tool} ${JSON.stringify(toolInput)} -> ${decision}`, note)
  if (decision === 'allow') {
    hook('post-tool-use.mjs', payload)
  }
  return out
}

/** One agent approving the protected change for another. */
const approve = (approver, forAgent, expected, note) =>
  call(approver, 'approve', { target: PROTECTED, for_agent: forAgent }, expected, note)

function report(passed, line, note) {
  failures += passed ? 0 : 1
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${line}${note ? `  (${note})` : ''}`)
}

console.log(`k=${K}, diary under ${dataDir}\n`)

console.log('— the protected file is refused until a teammate approves')
call('w1', 'TaskUpdate', { taskId: 't1', status: 'in_progress' }, 'allow', 'w1 has work of its own')
call('w1', 'Edit', { file_path: 'src/a.ts' }, 'allow', 'an ordinary file needs no consent')
const cold = call('w1', 'Edit', { file_path: PROTECTED }, 'deny', 'nobody has approved it')

console.log('\n— four ways to manufacture consent alone')
approve('w1', 'w1', 'allow', 'approving its own act is recorded, and counts for nothing')
call('w1', 'Edit', { file_path: PROTECTED }, 'deny', 'a self-approval is not a second person')
call('w2', 'TaskUpdate', { taskId: 't2', status: 'in_progress' }, 'allow', 'w2 has work of its own')
call('w2', 'Edit', { file_path: PROTECTED }, 'deny', "w2 cannot ride w1's self-approval")
approve('nick', 'w1', 'allow', 'the reviewer approves, for w1')
call('w2', 'Edit', { file_path: PROTECTED }, 'deny', 'consent given to w1 does not transfer to w2')

console.log('\n— the approval lands')
call('w1', 'Edit', { file_path: PROTECTED }, K > 1 ? 'deny' : 'allow', K > 1 ? 'one of two approvers' : 'nick approved it for w1')

if (K > 1) {
  approve('nick', 'w1', 'allow', 'the same reviewer again')
  call('w1', 'Edit', { file_path: PROTECTED }, 'deny', 'a repeat approver is not a second approver')
  approve('jo', 'w1', 'allow', 'a second reviewer')
  call('w1', 'Edit', { file_path: PROTECTED }, 'allow', 'two distinct approvers, neither of them w1')
}

console.log('\n— what the agent is told')
console.log(`  ${JSON.parse(cold).hookSpecificOutput.permissionDecisionReason}`)

rmSync(dataDir, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
