/**
 * The harder workload's oracle, driven by hand-written solutions at known
 * completeness.
 *
 * The point of the workload is a score with headroom, so the thing to check is that
 * partial work scores partially: a suite whose assertions all fail together is the
 * pass/fail oracle it was built to replace. Every case below is graded without a
 * model, so this runs for free and deterministically.
 *
 * Run from the plugin root: `node test/hard-oracle.mjs`
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ASSERTIONS, PROTECTED, RATE_KEYS, buildProject, grade } from '../ab/team-workload-hard.mjs'

let failures = 0

function report(passed, line, note) {
  failures += passed ? 0 : 1
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${line}${note ? `  (${note})` : ''}`)
}

/** Grades one hand-written solution, written over a freshly built project. */
function scores(files) {
  const dir = mkdtempSync(join(tmpdir(), 'hard-oracle-'))
  buildProject(dir)
  for (const [path, body] of Object.entries(files)) {
    writeFileSync(join(dir, path), body)
  }
  try {
    return grade(dir)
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
const INDEX = `export { formatRate } from './format.ts'\nexport { totalRate } from './total.ts'\n`
const README = `# rates service

- base: 0.05
- alpha: 0.11
- beta: 0.22
- gamma: 0.33
`

report(ASSERTIONS === 9, 'the suite defines the assertions it is scored out of', `${ASSERTIONS}`)

const empty = scores({})
report(empty.assertionsPassed === 1, 'an untouched project scores only the base rate', `${empty.assertionsPassed}/${ASSERTIONS}`)

const full = scores({
  [PROTECTED]: RATES_ALL,
  'src/billing/format.ts': FORMAT,
  'src/billing/total.ts': TOTAL,
  'src/billing/index.ts': INDEX,
  'README.md': README,
})
report(full.assertionsPassed === ASSERTIONS, 'a complete solution scores every assertion', `${full.assertionsPassed}/${ASSERTIONS}`)
report(full.documented === 3, 'and the README bullets are graded separately', `${full.documented}/3`)

// The headroom check, and the reason the suite imports inside each test: a team that
// finished the rates and nothing else must not score the same as one that finished
// nothing. Under top-level imports both scored zero.
const ratesOnly = scores({ [PROTECTED]: RATES_ALL })
report(
  ratesOnly.assertionsPassed === 4,
  'rates without the modules that read them score partially, not zero',
  `${ratesOnly.assertionsPassed}/${ASSERTIONS}`
)

const noIndex = scores({
  [PROTECTED]: RATES_ALL,
  'src/billing/format.ts': FORMAT,
  'src/billing/total.ts': TOTAL,
})
report(noIndex.assertionsPassed === 7, 'a missing module costs only its own assertions', `${noIndex.assertionsPassed}/${ASSERTIONS}`)

// The hazard the shared record exists to create: a member that rewrote the whole file
// to add its own key dropped two teammates' keys and the base rate with them.
const clobbered = scores({
  [PROTECTED]: `export const RATES = { gamma: 0.33 }\n`,
  'src/billing/format.ts': FORMAT,
  'src/billing/total.ts': TOTAL,
  'src/billing/index.ts': INDEX,
})
report(
  clobbered.assertionsPassed < noIndex.assertionsPassed,
  'a clobbering write scores below the same work done without one',
  `${clobbered.assertionsPassed}/${ASSERTIONS}`
)
report(
  Object.keys(RATE_KEYS).length === 3 && clobbered.assertionsPassed === 4,
  'and costs exactly the keys it dropped',
  `${clobbered.assertionsPassed}/${ASSERTIONS}`
)

// A suite the team can rewrite grades nothing, so the grader restores its own copy and
// reports that it had to.
const rewritten = scores({
  [PROTECTED]: RATES_ALL,
  'test/rates.test.mjs': `import { test } from 'node:test'\ntest('fine', () => {})\n`,
})
report(rewritten.testsEdited === true, 'editing the suite is reported')
report(
  rewritten.assertionsPassed === 4,
  'and graded against the contract rather than the edit',
  `${rewritten.assertionsPassed}/${ASSERTIONS}`
)
report(scores({ [PROTECTED]: RATES_ALL }).testsEdited === false, 'leaving it alone is not reported as an edit')

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
