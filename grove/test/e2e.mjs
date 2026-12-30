/**
 * End-to-end exercise of the plugin through its real entry points: each step
 * spawns the hook script as its own process with a hook-shaped payload on stdin,
 * the way Claude Code runs it.
 *
 * This is the property the whole design turns on — a hook is a fresh process per
 * call, so every decision here is made by a process that knows nothing except
 * what the group diary on disk tells it.
 *
 * Run from the plugin root: `node test/e2e.mjs`
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dataDir = mkdtempSync(join(tmpdir(), 'checked-coordination-'))
const env = { ...process.env, CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'), CLAUDE_PLUGIN_DATA: dataDir }
const project = '/work/project'

let failures = 0

/** Runs one hook script against a payload, returning its stdout. */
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

function report(passed, line, note) {
  failures += passed ? 0 : 1
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${line}${note ? `  (${note})` : ''}`)
}

console.log(`diary under ${dataDir}\n`)

call('w1', 'TaskUpdate', { taskId: 't1', status: 'in_progress' }, 'allow', 'first claim')
const doubled = call('w2', 'TaskUpdate', { taskId: 't1', status: 'in_progress' }, 'deny', 'already claimed by w1')
call('w2', 'TaskUpdate', { taskId: 't2', status: 'in_progress' }, 'allow', 'a free task')
call('w2', 'Edit', { file_path: 'src/a.ts' }, 'allow', 'w2 holds t2')
call('w3', 'Edit', { file_path: 'src/b.ts' }, 'deny', 'w3 holds nothing')
call('w3', 'Read', { file_path: 'src/b.ts' }, 'allow', 'off-catalog tool gets no decision')
call('w2', 'TaskUpdate', { taskId: 't1', status: 'completed' }, 'deny', 'not w2 to close')

call('w1', 'TaskUpdate', { taskId: 't1', status: 'completed' }, 'allow', 'w1 closes its own claim')

call('w3', 'TaskUpdate', { taskId: 't3', status: 'in_progress' }, 'allow', 'w3 takes a free task')
call('w3', 'Edit', { file_path: `${project}/src/a.ts` }, 'allow', 'the same file w2 edited, spelled absolutely')

const brief = JSON.parse(hook('brief.mjs', {})).hookSpecificOutput.additionalContext
report(/no-double-claim/.test(brief) && /t2` — w2/.test(brief), 'brief names the rules and the open claim')

const warned = JSON.parse(hook('brief.mjs', { agent_id: 'w2' })).hookSpecificOutput.additionalContext
report(/`src\/a\.ts` — w3/.test(warned), "brief reports a teammate's write under one canonical name")

console.log(`\ndenial reason: ${JSON.parse(doubled).hookSpecificOutput.permissionDecisionReason}`)

rmSync(dataDir, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
