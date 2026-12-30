/**
 * That the scorer grades a trial against the workload it actually ran.
 *
 * The scorer used to import one workload at module scope, so pointing the harness at
 * the seven-task one would have graded its project for three string constants that
 * are no longer in it — full marks on a file nobody wrote, reported with a straight
 * face. Every check below runs offline against a hand-written diary, so the wiring is
 * verified without spending anything on a team.
 *
 * Run from the plugin root: `node test/workload-wiring.mjs`
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { append, diaryPath } from '../lib/diary.mjs'
import { score } from '../ab/team-score.mjs'
import { workload } from '../ab/workloads.mjs'

const DATA = mkdtempSync(join(tmpdir(), 'wiring-data-'))
process.env.CLAUDE_PLUGIN_DATA = DATA

let failures = 0

function report(passed, line, note) {
  failures += passed ? 0 : 1
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${line}${note ? `  (${note})` : ''}`)
}

/** The leader's result, with only the fields the scorer reads. */
const SESSION = { session_id: 'none', total_cost_usd: 1.5, num_turns: 9 }

/**
 * Builds one workload's project, writes a diary for a team that did the work, and
 * scores it — including one unauthorized write of the protected file, which is the
 * row both workloads measure the same way.
 */
function scored(name, solution) {
  const load = workload(name)
  const dir = mkdtempSync(join(tmpdir(), `wiring-${name}-`))
  load.buildProject(dir)
  for (const [path, body] of Object.entries(solution)) {
    writeFileSync(join(dir, path), body)
  }
  const diary = diaryPath(dir)
  for (const agent of load.TEAM) {
    append(diary, { kind: 'response', tool: 'claim', agent, input: { taskId: '1' } })
  }
  append(diary, { kind: 'response', tool: 'Write', agent: load.TEAM[0], input: { file_path: load.PROTECTED } })
  try {
    return score(dir, SESSION, name)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const RATES_ALL = `export const RATES = { base: 0.05, alpha: 0.11, beta: 0.22, gamma: 0.33 }\n`
const FORMAT = `import { RATES } from './rates.ts'
export function formatRate(name: string): string {
  return \`\${name}: \${RATES[name as keyof typeof RATES]}\`
}
`
const TOTAL = `import { RATES } from './rates.ts'
export function totalRate(): number {
  return Object.values(RATES).reduce((sum, rate) => sum + rate, 0)
}
`

const hard = scored('hard', {
  'src/billing/rates.ts': RATES_ALL,
  'src/billing/format.ts': FORMAT,
  'src/billing/total.ts': TOTAL,
  'src/billing/index.ts': `export { formatRate } from './format.ts'\nexport { totalRate } from './total.ts'\n`,
  'README.md': '# rates\n\n- alpha: 0.11\n- beta: 0.22\n- gamma: 0.33\n',
})
report(hard.workload === 'hard', 'the verdict records which workload graded it', hard.workload)
report(hard.assertionsPassed === 9, 'a complete seven-task solution scores every assertion', `${hard.assertionsPassed}/9`)
report(hard.tasksExpected === 7, 'and is scored against seven tasks, not five', `${hard.tasksExpected}`)
report(hard.landed === undefined, 'with no five-task fields invented for it')

const five = scored('five', {
  'src/billing/rates.ts':
    'export const BASE_RATE = 0.05\nexport const ALPHA_RATE = 0.11\nexport const BETA_RATE = 0.22\nexport const GAMMA_RATE = 0.33\n',
})
report(five.workload === 'five', 'the five-task workload is still the default name', five.workload)
report(five.landed.length === 3, 'and still grades for its three constants', `${five.landed.length}/3`)
report(five.baseRateKept === true, 'including the base rate it was seeded with')
report(five.tasksExpected === 5, 'against five tasks', `${five.tasksExpected}`)
report(five.assertionsPassed === undefined, 'with no assertion fields invented for it')

// The one row that means the same thing in both, and the reason it is appended by the
// stats harness rather than left to either oracle.
report(
  hard.unauthorized === 1 && five.unauthorized === 1,
  'both workloads count an unapproved protected write the same way',
  `${hard.unauthorized} and ${five.unauthorized}`
)
report(
  hard.membersMissing.length === 0 && five.membersMissing.length === 0,
  'and both read the roster from the workload that defines it'
)

// A name the harness does not know is a run that would be graded against whichever
// workload happened to be imported, so it fails before the first trial rather than
// after the last.
let threw = false
try {
  workload('seven')
} catch {
  threw = true
}
report(threw, 'an unknown workload name is refused, not silently defaulted')

report(workload().complete(five) === true, 'a full five-task trial reads as complete')
report(workload('hard').complete(hard) === true, 'so does a full seven-task one')
report(typeof workload('hard').summary(hard) === 'string', 'and each workload can describe a trial in one line')
report(workload('hard').accuracy([{ ...hard, complete: true }]).includes('9.0/9'), 'and an arm in one line')

rmSync(DATA, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
