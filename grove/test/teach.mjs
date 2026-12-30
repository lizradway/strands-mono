/**
 * The authoring gate, driven the way `/teach` drives it: a drafted policy on
 * stdin, the script deciding whether it becomes an enforced rule.
 *
 * The last two steps are the ones that matter — a rule stored here is enforced by
 * the veto on the next call, and a rule rejected here is never loaded at all.
 *
 * Run from the plugin root: `node test/teach.mjs`
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dataDir = mkdtempSync(join(tmpdir(), 'checked-coordination-'))
const rulesDir = mkdtempSync(join(tmpdir(), 'checked-coordination-rules-'))
cpSync(join(root, 'rules', 'prelude'), rulesDir, { recursive: true })
const env = {
  ...process.env,
  CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'),
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_PLUGIN_OPTION_RULES_DIR: rulesDir,
}
const project = '/work/project'

let failures = 0

/** Runs the authoring gate with a drafted policy on stdin. */
function teach(policy, args) {
  const result = spawnSync('node', [join(root, 'claude-code', 'scripts', 'teach.mjs'), ...args], {
    input: policy,
    env,
    encoding: 'utf-8',
  })
  return { status: result.status, out: `${result.stdout}${result.stderr}` }
}

/** Runs one tool call through the veto, returning its decision. */
function call(agent, tool, toolInput) {
  const out = execFileSync('node', [join(root, 'claude-code', 'scripts', 'pre-tool-use.mjs')], {
    input: JSON.stringify({ cwd: project, agent_id: agent, tool_name: tool, tool_input: toolInput }),
    env,
    encoding: 'utf-8',
  })
  return out ? JSON.parse(out).hookSpecificOutput.permissionDecision : 'allow'
}

function report(passed, line, note) {
  failures += passed ? 0 : 1
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${line}${note ? `  (${note})` : ''}`)
}

const good = `forbid(principal, action == Action::"Bash", resource)
unless temporal { formerly within 8h Action::"TaskUpdate"::response{ input.status: "in_progress" } };`

// The gate numbers a new rule after the ones already in the directory, so the
// filename to expect follows from how many the prelude ships rather than from a
// literal that goes stale the next time a rule is added to it.
const next = String(readdirSync(rulesDir).length + 1).padStart(2, '0')

const stored = teach(good, [
  '--statement',
  'Claim a task before running build or test commands, so the team can see which work the command belongs to.',
  '--scope',
  'agent',
  '--id',
  'claim-before-bash',
  '--instruction',
  'Claim a task before you run build commands.',
])
report(stored.status === 0, 'a drafted rule that type-checks is stored', stored.out.trim().split('\n')[0])

const file = readdirSync(rulesDir).find((name) => name.endsWith('claim-before-bash.dw'))
const artifact = file ? readFileSync(join(rulesDir, file), 'utf-8') : ''
report(file?.startsWith(`${next}-`) === true, 'stored after the rules it was taught alongside', file)
report(
  /@instruction\("Claim a task before you run build commands\."\)/.test(artifact) &&
    /@principal\("user"\)/.test(artifact) &&
    /@agent\("lead"\)/.test(artifact),
  'the artifact keeps the correction it came from, and who taught and wrote it'
)

report(call('w1', 'Bash', { command: 'npm run build' }) === 'deny', 'the stored rule is enforced on the next call')

const unknownTool = teach(`forbid(principal, action == Action::"Deploy", resource);`, [
  '--statement',
  'Never deploy.',
  '--scope',
  'agent',
])
report(unknownTool.status === 2, 'a rule naming a tool outside the catalog is rejected')
report(/Deploy/.test(unknownTool.out), 'the rejection names what the engine could not resolve', unknownTool.out.trim().split('\n').at(-1))

// The one rejection a type-check cannot make. The draft below is well-formed, names
// a catalog verb, and compiles — and the gate replaces `complete` with the host's
// task act before deciding, so as a rule it would refuse nothing forever.
const lowered = teach(
  `forbid(principal, action == Action::"complete", resource)
unless temporal { formerly within 8h Action::"TaskUpdate"::response{ input.taskId: context.input.taskId, input.status: "in_progress" } };`,
  ['--statement', 'Claim a task before completing it.', '--scope', 'agent']
)
report(lowered.status === 2, 'a rule deciding over a verb the gate lowers is rejected')
report(
  /TaskUpdate with status "completed"/.test(lowered.out),
  'and the rejection says what to write instead',
  lowered.out.trim().split('\n').at(-1)
)

// The same failure from the other end: this draft is the reference policy for
// "only a rostered teammate may approve", and under team scope the principal is the
// group, so it refuses every approval instead of none. A drafting session produced
// exactly this, twice, which is how the check got written.
const grouped = teach(
  `forbid(principal, action == Action::"approve", resource)
unless { principal in Roster::"approvers" };`,
  ['--statement', 'Only a rostered teammate may approve.', '--scope', 'team']
)
report(grouped.status === 2, 'a condition on the principal under team scope is rejected')
report(/scope agent or open/.test(grouped.out), 'and the rejection names the scopes that work', grouped.out.trim().split('\n').at(-1))
report(
  teach(`forbid(principal, action == Action::"approve", resource)\nunless { principal in Roster::"approvers" };`, [
    '--statement',
    'Only a rostered teammate may approve.',
    '--scope',
    'open',
  ]).status === 0,
  'while the same policy under open is stored'
)

const widening = teach(`permit(principal, action == Action::"Bash", resource);`, [
  '--statement',
  'Allow anything.',
  '--scope',
  'agent',
])
report(widening.status === 2, 'a taught rule that tries to permit is rejected')

const duplicate = teach(good, ['--statement', 'Claim first.', '--scope', 'agent', '--id', 'claim-before-bash'])
report(duplicate.status === 2, 'a rule reusing an existing id is rejected')

const parked = teach(`forbid(principal, action == Action::"Deploy", resource);`, [
  '--statement',
  'Never deploy.',
  '--scope',
  'agent',
  '--id',
  'never-deploy',
  '--quarantine',
])
report(parked.status === 0, 'a draft that failed twice is parked rather than retried')
report(
  existsSync(join(rulesDir, 'quarantine', 'never-deploy.dw.rejected')),
  'quarantine is a directory no decision loads'
)
report(call('w1', 'Edit', { file_path: 'src/a.ts' }) === 'deny', 'a quarantined rule leaves the rule set compiling')

rmSync(dataDir, { recursive: true, force: true })
rmSync(rulesDir, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
