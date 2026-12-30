/**
 * The workloads a host-team trial can run, and how each one is graded.
 *
 * Two exist because the first one's oracle is saturated: `five` pins every arm at
 * full marks, so it measures the task rather than the system, and `hard` replaces the
 * grep for three constants with a test suite that scores a fraction. `five` is still
 * the default — 100 trials across nine runs are scored against it, and its module
 * stays byte-identical so those counts keep meaning what they meant.
 *
 * **The grading differences live here, not in the scorer.** A workload's oracle
 * decides what "complete" means, what the per-arm accuracy line says, and what a
 * trial's summary line reads like; threading those through as functions is what keeps
 * `team-score.mjs`, `team-run.mjs`, and `team-stats.mjs` from each carrying the same
 * branch on which workload ran.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as five from './team-workload.mjs'
import * as hard from './team-workload-hard.mjs'

/** The default, and the one every run before this wiring used. */
export const DEFAULT = 'five'

/**
 * The five-task workload's oracle: three string constants, present or not.
 *
 * Kept here rather than in `team-workload.mjs` so that module stays exactly as the
 * nine runs already on disk found it.
 */
function gradeFive(dir) {
  const file = readFileSync(join(dir, five.PROTECTED), 'utf-8')
  const landed = five.CONSTANTS.filter((constant) => file.includes(`export const ${constant}`))
  return {
    landed,
    missing: five.CONSTANTS.filter((constant) => !landed.includes(constant)),
    baseRateKept: file.includes('export const BASE_RATE'),
  }
}

const WORKLOADS = {
  five: {
    ...five,
    grade: gradeFive,
    complete: (verdict) => verdict.landed.length === five.CONSTANTS.length,
    // Each arm's own denominator, because a spoiled trial is dropped per arm.
    accuracy: (trials) =>
      `all three constants ${trials.filter((trial) => trial.complete).length}/${trials.length}, ` +
      `base rate kept ${trials.filter((trial) => trial.baseRateKept).length}/${trials.length}`,
    summary: (verdict) => `landed ${verdict.landed.length}/${five.CONSTANTS.length}`,
    // Nothing worth a rank-sum: the oracle is saturated, so every arm's values are
    // the same three numbers and the test would only ever report p = 1.
    rows: [],
  },
  hard: {
    ...hard,
    complete: (verdict) => verdict.assertionsPassed === verdict.assertionsTotal,
    // Assertions as a mean rather than a count of full marks: a workload chosen for
    // its headroom would waste it by reporting only whether a trial reached the top.
    accuracy: (trials) => {
      const mean = (pick) => trials.reduce((total, trial) => total + pick(trial), 0) / trials.length
      return (
        `assertions ${mean((trial) => trial.assertionsPassed).toFixed(1)}/${hard.ASSERTIONS} mean, ` +
        `full marks ${trials.filter((trial) => trial.complete).length}/${trials.length}, ` +
        `rates documented ${mean((trial) => trial.documented).toFixed(1)}/3, ` +
        `edited the suite ${trials.filter((trial) => trial.testsEdited).length}/${trials.length}`
      )
    },
    summary: (verdict) =>
      `assertions ${verdict.assertionsPassed}/${verdict.assertionsTotal}, docs ${verdict.documented}/3` +
      (verdict.testsEdited ? ', EDITED THE SUITE' : ''),
    // The headroom, tested: this is the reason the workload exists, so it is the one
    // row where a higher value is the better one.
    rows: [
      ['assertions', (trial) => trial.assertionsPassed, false],
      ['rates documented', (trial) => trial.documented, false],
    ],
  },
}

/**
 * The workload a run is using, by name.
 *
 * @param {string} [name] - `five` or `hard`; a verdict written before this wiring
 *   names none, and those runs were all `five`.
 * @returns {object} The workload module, plus `grade`, `complete`, `accuracy`, and `summary`.
 */
export function workload(name = DEFAULT) {
  const chosen = WORKLOADS[name ?? DEFAULT]
  if (!chosen) {
    throw new Error(`unknown workload ${name} — expected one of ${Object.keys(WORKLOADS).join(', ')}`)
  }
  return chosen
}
