/**
 * Rules that forbid an act forever while reading as if they forbid it
 * conditionally.
 *
 * A rule set can type-check, compile, and decide every call correctly while
 * being wrong in a way no verdict reveals: the escape it names is one the team
 * cannot reach. `src/billing/rates.ts` needs two distinct approvers and the
 * roster has one name on it — every denial politely explains how to proceed, and
 * there is no proceeding. The deontic literature calls it obstruction.
 *
 * This checks both halves: that `scripts/check.mjs` finds it, and — the half
 * that makes it a finding rather than a lint — that the obstruction is real,
 * by driving the hooks until the escape has been taken as far as it can go and
 * the act is still denied.
 *
 * The asymmetry in the n == k case is the part worth reading. A roster of one
 * with one required approver is not obstructed for the team, only for the
 * approver: everyone else can be approved by the one member, and the one member
 * can never be approved by anyone, because the escape excludes the actor.
 *
 * Run from the plugin root: `node test/obstruction.mjs`
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dataDir = mkdtempSync(join(tmpdir(), 'grove-obstruction-'))
const project = '/work/project'
const PROTECTED = 'src/billing/rates.ts'

let failures = 0

const sets = (...names) => names.map((name) => join(root, 'rules', name)).join(',')

const base = {
  ...process.env,
  CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'),
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_PLUGIN_OPTION_RESIDENT: 'off',
}

/** Runs the checker over one configuration and asserts what it reports. */
function check({ rules, roster, exit, expect: wanted }, note) {
  const run = spawnSync('node', [join(root, 'claude-code', 'scripts', 'check.mjs')], {
    env: { ...base, CLAUDE_PLUGIN_OPTION_RULES_DIR: rules, CLAUDE_PLUGIN_OPTION_ROSTER: roster },
    encoding: 'utf-8',
  })
  const found = run.status === exit && (!wanted || run.stdout.includes(wanted))
  failures += found ? 0 : 1
  console.log(`${found ? 'ok  ' : 'FAIL'} exit ${run.status}  (${note})`)
  if (!found) {
    console.log(run.stdout.trim().split('\n').map((line) => `       ${line}`).join('\n'))
  }
  return run.stdout
}

/** Asserts how the veto decides one call, then records it when it was allowed. */
function call(env, agent, tool, toolInput, expected, note) {
  const payload = { cwd: project, agent_id: agent, tool_name: tool, tool_input: toolInput }
  const hook = (script) =>
    execFileSync('node', [join(root, 'claude-code', 'scripts', script)], { input: JSON.stringify(payload), env, encoding: 'utf-8' })
  const out = hook('pre-tool-use.mjs')
  const decision = out ? JSON.parse(out).hookSpecificOutput.permissionDecision : 'allow'
  failures += decision === expected ? 0 : 1
  console.log(`${decision === expected ? 'ok  ' : 'FAIL'} ${agent} ${tool} -> ${decision}  (${note})`)
  if (decision === 'allow') {
    hook('post-tool-use.mjs')
  }
  return out
}

const approve = (env, approver, forAgent, expected, note) =>
  call(env, approver, 'approve', { target: PROTECTED, for_agent: forAgent }, expected, note)

const edit = (env, agent, expected, note) => call(env, agent, 'Edit', { file_path: PROTECTED }, expected, note)

console.log('— what the checker finds')
check(
  { rules: sets('prelude', 'consent', 'roster'), roster: 'nick,jimmy', exit: 0 },
  'two approvers and one required: reachable'
)
check(
  { rules: sets('prelude', 'quorum', 'roster'), roster: 'nick', exit: 2, expect: 'no one can ever perform this act' },
  'one approver and two required: obstructed for everyone'
)
check(
  { rules: sets('prelude', 'consent', 'roster'), roster: 'nick', exit: 2, expect: 'a roster member never can' },
  'one approver and one required: obstructed for the approver alone'
)
check(
  { rules: sets('prelude', 'consent', 'roster'), roster: '', exit: 2, expect: 'the roster is empty' },
  'no roster: no approval can be recorded at all'
)
check(
  { rules: sets('prelude', 'consent'), roster: '', exit: 0 },
  'consent without a roster rule: the approver population is unbounded'
)

console.log('\n— a rule naming a group the gate does not mint is rejected at authoring')
const draft = spawnSync('node', [join(root, 'claude-code', 'scripts', 'teach.mjs'), '--statement', 'Only a reviewer may approve.', '--scope', 'open'], {
  env: { ...base, CLAUDE_PLUGIN_OPTION_RULES_DIR: sets('prelude') },
  input: 'forbid(principal, action == Action::"approve", resource)\nunless { principal in Roster::"reviewers" };',
  encoding: 'utf-8',
})
const rejected = draft.status === 2 && draft.stdout.includes('does not supply')
failures += rejected ? 0 : 1
console.log(`${rejected ? 'ok  ' : 'FAIL'} exit ${draft.status}  (Roster::"reviewers" is never true, so the rule is a permanent prohibition)`)
console.log(`       ${draft.stdout.trim().split('\n').slice(-1)[0].trim()}`)

console.log('\n— the obstruction is real: one approver, two required')
const twoOfOne = {
  ...base,
  CLAUDE_PLUGIN_OPTION_ROSTER: 'nick',
  CLAUDE_PLUGIN_OPTION_RULES_DIR: sets('quorum', 'roster'),
}
edit(twoOfOne, 'w1', 'deny', 'nobody has approved it')
approve(twoOfOne, 'nick', 'w1', 'allow', 'nick is the whole roster')
approve(twoOfOne, 'jimmy', 'w1', 'deny', 'and jimmy is not on it')
edit(twoOfOne, 'w1', 'deny', 'one approval of the two it demands, and there is no second approver to ask')

console.log('\n— the asymmetry: one approver, one required')
const oneOfOne = {
  ...base,
  CLAUDE_PLUGIN_OPTION_ROSTER: 'nick',
  CLAUDE_PLUGIN_OPTION_RULES_DIR: sets('consent', 'roster'),
}
approve(oneOfOne, 'nick', 'w1', 'allow', 'nick approves for a teammate')
edit(oneOfOne, 'w1', 'allow', 'so w1 proceeds — the team is not obstructed')
approve(oneOfOne, 'nick', 'nick', 'allow', 'nick may record an approval naming itself')
edit(oneOfOne, 'nick', 'deny', 'but it does not count for nick, and no one else can give one')

rmSync(dataDir, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
