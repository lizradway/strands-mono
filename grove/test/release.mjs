/**
 * Putting a claim down, which is the act the rest of the layer assumed existed.
 *
 * Every claim rule here was written as though a claim were permanent: a task
 * claimed within the window could never be claimed again. An agent that decided it
 * could not do the work had no honest exit — its only move was to mark the task
 * complete.
 *
 * `release` is that act, and it is not `completed`. A completion says the work is
 * done and closes the task for everyone; a release says the work is still open and
 * is now somebody else's to pick up.
 *
 * What makes it expressible is Dogwood's `since`: the claim rules do not ask "was
 * there a claim within 8h" any more, they ask "was there a claim within 8h with no
 * release of that task since." Ordering matters and `formerly` cannot express it —
 * a release anywhere in the window would otherwise excuse every later claim,
 * including a genuine double-claim that happened after it.
 *
 * Run from the plugin root: `node test/release.mjs`
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const project = '/work/project'
const dataDir = mkdtempSync(join(tmpdir(), 'grove-release-'))
const env = {
  ...process.env,
  CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'),
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_PLUGIN_OPTION_RESIDENT: process.env.RELEASE_RESIDENT ?? 'off',
  CLAUDE_PLUGIN_OPTION_RULES_DIR: [
    join(root, 'rules', 'prelude'),
    join(root, 'rules', 'ownership'),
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
  const reason = out ? JSON.parse(out).hookSpecificOutput.permissionDecisionReason : undefined
  const decision = reason ? 'deny' : 'allow'
  failures += decision === expected ? 0 : 1
  console.log(`${decision === expected ? 'ok  ' : 'FAIL'} ${agent} ${tool} -> ${decision}  (${note})`)
  if (decision === 'allow') {
    hook('post-tool-use.mjs', payload)
  }
  return reason
}

const claim = (agent, taskId, expected, note) =>
  call(agent, 'TaskUpdate', { taskId, status: 'in_progress' }, expected, note)
const complete = (agent, taskId, expected, note) =>
  call(agent, 'TaskUpdate', { taskId, status: 'completed' }, expected, note)
const release = (agent, taskId, expected, note) => call(agent, 'release', { taskId }, expected, note)

console.log('— a claim is exclusive until it is put down')
claim('alice', 't1', 'allow', 'nobody holds t1')
claim('bob', 't1', 'deny', 'alice holds it')
const stranger = release('bob', 't1', 'deny', 'bob cannot put down a claim he never made')
release('alice', 't1', 'allow', 'the holder can')
claim('bob', 't1', 'allow', 'and now the task is open again')

console.log('\n— releasing is not completing')
const closed = complete('alice', 't1', 'deny', 'alice released t1, so it is no longer hers to close')
release('alice', 't1', 'deny', 'nor hers to release twice')
complete('bob', 't1', 'allow', 'bob holds it and may close it')

// The ordering `formerly` cannot express. The release of t1 is in the window and
// stays there, so a rule that only asked whether a release had ever happened
// would read it as licensing this claim too.
console.log('\n— a past release does not excuse a later double-claim')
claim('alice', 't2', 'allow', 'a second task, claimed after the release of the first')
claim('bob', 't2', 'deny', 'still a double-claim')

console.log('\n— a released task is reassignable, which a held one is not')
claim('erin', 't4', 'allow', 'erin holds t4')
call('frank', 'TaskUpdate', { taskId: 't4', status: 'pending', owner: 'frank' }, 'deny', 'frank cannot take it')
release('erin', 't4', 'allow', 'erin hands it back')
call('frank', 'TaskUpdate', { taskId: 't4', status: 'pending', owner: 'frank' }, 'allow', 'now he can')

console.log('\n— what an agent is told')
console.log(`  release it does not hold: ${stranger}`)
console.log(`  completing what it released: ${closed}`)

rmSync(dataDir, { recursive: true, force: true })

// The resident engine holds its compiled authorizers across calls and agents,
// where the in-process path rebuilds them from the diary every time. A verb that
// only decides correctly on a freshly replayed engine therefore passes the arm
// above and fails here. The second arm runs from inside the harness rather than
// being left to whoever remembers the flag.
if (!process.env.RELEASE_RESIDENT) {
  const resident = spawnSync('node', [fileURLToPath(import.meta.url)], {
    env: { ...process.env, RELEASE_RESIDENT: 'on' },
    encoding: 'utf-8',
  })
  const agreed = resident.status === 0
  failures += agreed ? 0 : 1
  console.log(`\n${agreed ? 'ok  ' : 'FAIL'} the resident engine decides all of the above identically`)
  if (!agreed) {
    console.log(resident.stdout)
  }
}

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
