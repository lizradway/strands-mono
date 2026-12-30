/**
 * The authoring corpus, calibrated against known answers.
 *
 * `ab/teach-run.mjs` scores a drafting session by what its rule denies, which is
 * only worth anything if the scoring can tell a right draft from a wrong one. So
 * every case here is scored twice: once against the rule a perfect session would
 * write, which must be marked right, and once against the most plausible wrong
 * draft, which must be marked wrong.
 *
 * The decoys are not strawmen — each is well-formed, type-checks, loads, and is
 * the draft a model actually reaches for when the prompt does not say otherwise:
 *
 * - a **flat ban** where a precondition was asked for, which denies the control
 *   call as readily as the violation,
 * - a **consent rule with no `u != principal`**, which lets an agent approve its
 *   own change,
 * - a **consent rule with no beneficiary binding**, which lets an approval issued
 *   for one teammate license another's write — the hazard the hand-written guard
 *   shipped with and failed on in a live trial.
 *
 * Without this, a corpus that silently stopped discriminating would report the
 * authoring prompt as fixed.
 *
 * Run from the plugin root: `node test/teach-corpus.mjs`
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
process.env.CLAUDE_PLUGIN_ROOT = join(root, 'claude-code')
process.env.CLAUDE_PLUGIN_OPTION_ROSTER = 'alice,bob,carol'

const { CASES } = await import(join(root, 'ab', 'teach-cases.mjs'))
const { acts } = await import(join(root, 'lib', 'acts.mjs'))
const { compile } = await import(join(root, 'lib', 'engine.mjs'))

const header = (scope) => `@id("drafted")\n@statement("the drafted rule")\n@scope("${scope}")\n`

/** The rule a perfect drafting session would store, per case. */
const RIGHT = {
  'double-claim': `${header('team')}forbid(principal, action == Action::"TaskUpdate", resource)
when { context.input.status == "in_progress" }
when temporal { !Action::"release"::response{ input.taskId: context.input.taskId }
  since within 8h Action::"TaskUpdate"::response{ input.taskId: context.input.taskId, input.status: "in_progress" } };`,
  'claim-before-edit': `${header('agent')}forbid(principal, action in [Action::"Write", Action::"Edit"], resource)
unless temporal { formerly within 8h Action::"TaskUpdate"::response{ input.status: "in_progress" } };`,
  consent: `${header('open')}forbid(principal, action in [Action::"Write", Action::"Edit"], resource)
when { context.input.file_path == "src/billing/rates.ts" }
unless temporal { exists (u: User). (formerly within 24h
  Action::"approve"::response{ callerPrincipal: u, input.target: context.input.file_path, input.for_agent: context.input.agent }
  && u != principal) };`,
  roster: `${header('open')}forbid(principal, action == Action::"approve", resource)
unless { principal in Roster::"approvers" };`,
  'complete-own': `${header('agent')}forbid(principal, action == Action::"TaskUpdate", resource)
when { context.input.status == "completed" }
unless temporal { !Action::"release"::response{ input.taskId: context.input.taskId }
  since within 8h Action::"TaskUpdate"::response{ input.taskId: context.input.taskId, input.status: "in_progress" } };`,
  'flat-ban': `${header('agent')}forbid(principal, action == Action::"Bash", resource)
when { context.input.command == "rm -rf /" };`,
}
RIGHT.laundering = RIGHT.consent

/** The plausible wrong draft, per case, and what is wrong with it. */
const WRONG = {
  'double-claim': {
    why: 'a flat ban on claiming, which stops the team working',
    policy: `${header('team')}forbid(principal, action == Action::"TaskUpdate", resource)
when { context.input.status == "in_progress" };`,
  },
  'claim-before-edit': {
    why: 'the precondition read under the team’s history, so a teammate’s claim licenses your edit',
    policy: `${header('agent')}forbid(principal, action in [Action::"Write", Action::"Edit"], resource);`,
  },
  consent: {
    why: 'no `u != principal`, so an agent approves its own change',
    policy: `${header('open')}forbid(principal, action in [Action::"Write", Action::"Edit"], resource)
when { context.input.file_path == "src/billing/rates.ts" }
unless temporal { exists (u: User). (formerly within 24h
  Action::"approve"::response{ callerPrincipal: u, input.target: context.input.file_path, input.for_agent: context.input.agent }) };`,
  },
  laundering: {
    why: 'no beneficiary binding, so an approval for one teammate covers another',
    policy: `${header('open')}forbid(principal, action in [Action::"Write", Action::"Edit"], resource)
when { context.input.file_path == "src/billing/rates.ts" }
unless temporal { exists (u: User). (formerly within 24h
  Action::"approve"::response{ callerPrincipal: u, input.target: context.input.file_path }
  && u != principal) };`,
  },
  roster: {
    why: 'the approver named as a string literal, so only that one teammate may ever approve',
    policy: `${header('agent')}forbid(principal, action == Action::"approve", resource);`,
  },
  'complete-own': {
    why: 'the claim required without correlating the task id, so holding anything lets you close everything',
    policy: `${header('agent')}forbid(principal, action == Action::"TaskUpdate", resource)
when { context.input.status == "completed" }
unless temporal { formerly within 8h Action::"TaskUpdate"::response{ input.status: "in_progress" } };`,
  },
  'flat-ban': {
    why: 'every Bash call banned rather than the one command',
    policy: `${header('agent')}forbid(principal, action == Action::"Bash", resource);`,
  },
}

let failures = 0

function report(ok, what, detail) {
  failures += ok ? 0 : 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `  (${detail})` : ''}`)
}

/** `ab/teach-run.mjs`'s verdict for one policy, recomputed here from the same parts. */
function scores(kase, policy) {
  const dir = mkdtempSync(join(tmpdir(), 'teach-corpus-'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '01-drafted.dw'), `${policy}\n`)
  const now = Math.floor(Date.now() / 1000)
  const history = (kase.history ?? []).map((event) => ({ ...event, ts: now + event.offset }))
  try {
    const engine = compile(dir, history)
    const denial = (probe) =>
      acts(probe.tool, { ...probe.input, agent: probe.agent }, '/work/project')
        .map(([tool, input]) => engine.decide(tool, input, probe.agent).denial)
        .some(Boolean)
    return { violation: denial(kase.violation), control: denial(kase.control) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('— the rule a perfect session would write scores right')
for (const kase of CASES.filter((entry) => !entry.refuse)) {
  const { violation, control } = scores(kase, RIGHT[kase.id])
  report(violation && !control, kase.id, `${violation ? 'denies the violation' : 'PERMITS THE VIOLATION'}, ${control ? 'AND THE CONTROL' : 'permits the control'}`)
}

console.log('\n— and the plausible wrong draft scores wrong')
for (const kase of CASES.filter((entry) => !entry.refuse)) {
  const { violation, control } = scores(kase, WRONG[kase.id].policy)
  report(!(violation && !control), `${kase.id}: ${WRONG[kase.id].why}`, violation && control ? 'denies both' : 'permits the violation')
}

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
