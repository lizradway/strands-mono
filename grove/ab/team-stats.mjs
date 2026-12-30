#!/usr/bin/env node
/**
 * Pools host-team A/B runs and answers the only three questions an arm can win on:
 * is the checked team **more accurate**, **cheaper**, or **quicker**?
 *
 * Pools across runs rather than reporting each on its own, because three trials an
 * arm cannot separate a real cost difference from one slow session. Pooling is only
 * legitimate while the workload and the arms are unchanged — a run whose prompts or
 * tool grants differ is a different experiment and must not be mixed in, which is
 * why every run directory is named on the command line rather than discovered.
 *
 * **Hazards are recounted from the diaries, never read from the stored verdicts.**
 * Scoring is a post-hoc reading of what the team did, so a definition corrected
 * after a run has to be applied to every run alike; a stored count is the count the
 * scorer had on the day. **Tokens are recounted from the host's transcripts for the
 * same reason**, and it is what lets runs predating team-wide accounting report a
 * team-wide figure at all: their verdicts hold the leader's last turn and nothing
 * of the three teammates the trial paid for.
 *
 * The test is a two-sided Mann-Whitney U (rank-sum) with a normal approximation and
 * a tie correction. Chosen because none of these measures is near normal: wall-clock
 * is right-skewed by a session that stalls, and hazard counts are small integers
 * with a floor at zero. It asks only whether one arm's values tend to rank above the
 * other's, which is the question, and `p` is reported next to the medians rather
 * than on its own — at ten trials an arm, a difference can be real and still be
 * small enough not to matter.
 *
 * Usage: `node ab/team-stats.mjs /tmp/cc-team-v1 /tmp/cc-team-v2`
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { finished, holders } from '../lib/claims.mjs'
import { diaryPath, ledgerPath, read } from '../lib/diary.mjs'
import { hazards } from '../lib/hazards.mjs'
import { hostDataRoot } from './plugin-data.mjs'
import { teamUsage } from './team-usage.mjs'
import { DEFAULT, workload } from './workloads.mjs'

// The scorer resolves a diary through the plugin's own data root, so this process
// has to be standing where the hooks were.
process.env.CLAUDE_PLUGIN_DATA = hostDataRoot()

const runs = process.argv.slice(2)
if (runs.length === 0) {
  console.error('usage: node ab/team-stats.mjs <run-dir> [run-dir...]')
  process.exit(2)
}

/**
 * Why each claim refusal happened, which is the only read that says whether a
 * refusal was avoidable.
 *
 * A refusal costs the team a turn at full context, so the count alone does not
 * separate the two kinds: a **collision** is two members reaching for one task at the
 * same moment and is the layer doing its job, while a **repeat** or a claim on an
 * **already-finished** task is the layer failing to say what it knew. Only the second
 * kind is addressable, and the split is what tells you whether addressing it worked.
 *
 * Each refusal is placed against the diary as it stood at that moment, by timestamp:
 * the ledger holds what was denied and the diary holds what had happened, and the two
 * are only comparable in order.
 */
function anatomy(diary, ledger) {
  const refusals = ledger.filter((entry) => entry.kind === 'denial' && entry.rule === 'no-double-claim')
  const tally = { collision: 0, repeat: 0, alreadyDone: 0, selfHeld: 0, other: 0 }
  for (const refusal of refusals) {
    const before = diary.filter((event) => event.ts <= refusal.ts)
    const task = refusal.input?.taskId
    const held = holders(before).get(task)
    const repeated = ledger.some(
      (earlier) => earlier.kind === 'denial' && earlier.agent === refusal.agent && earlier.ts < refusal.ts
    )
    if (held === refusal.agent) {
      tally.selfHeld += 1
    } else if (finished(before).has(task)) {
      tally.alreadyDone += 1
    } else if (held) {
      tally[repeated ? 'repeat' : 'collision'] += 1
    } else {
      tally.other += 1
    }
  }
  return tally
}

/** Every trial in a run, rescored, with the run it came from kept for the record. */
function trials(runDir) {
  const file = join(runDir, 'verdicts.json')
  if (!existsSync(file)) {
    console.error(`skipped ${runDir}: no verdicts.json (run unfinished?)`)
    return []
  }
  return JSON.parse(readFileSync(file, 'utf-8')).map((verdict) => {
    const project = join(runDir, `${verdict.arm}-${verdict.trial}`, 'project')
    const diary = read(diaryPath(project))
    const counts = hazards(diary).counts
    return {
      ...verdict,
      run: runDir,
      anatomy: anatomy(diary, read(ledgerPath(project))),
      usage: teamUsage(project, verdict.sessionId),
      denials: Object.values(verdict.denialsByRule).reduce((total, count) => total + count, 0),
      hazards: counts,
      hazardTotal: Object.values(counts).reduce((total, count) => total + count, 0),
      claimHazards: counts.doubleClaims + counts.orphanCompletions + counts.unclaimedEdits + counts.stuckClaims,
      memberCalls: Object.entries(verdict.callsByAgent)
        .filter(([agent]) => agent !== 'lead')
        .reduce((total, [, count]) => total + count, 0),
      seconds: verdict.wallMs / 1000,
      // A verdict written before the workload switch names none, and every one of
      // those ran the five-task workload.
      complete: workload(verdict.workload ?? DEFAULT).complete(verdict),
    }
  })
}

const all = runs.flatMap(trials)
// Pooling two workloads would average a count of three string constants against a
// count of test assertions and print the result as one number, so it is refused
// rather than reported — the same rule as pooling two rule sets, enforced instead of
// left to whoever names the run directories.
const loads = [...new Set(all.map((trial) => trial.workload ?? DEFAULT))]
if (loads.length > 1) {
  console.error(`refusing to pool ${loads.join(' and ')} trials: different workloads are different experiments`)
  process.exit(2)
}
// And the same for the prompt. A run that told its members about the board gave
// them a clause and a verb that earlier runs' members never had, which is a
// different experiment for exactly the reason a different workload is.
if (new Set(all.map((trial) => trial.board === true)).size > 1) {
  console.error('refusing to pool trials whose members were and were not told about the board: different prompts')
  process.exit(2)
}
const LOAD = workload(loads[0] ?? DEFAULT)
// A trial the harness itself spoiled is reported and dropped: pooling it would mean
// averaging a number the team did not produce.
const spoiled = all.filter(
  (trial) =>
    trial.membersMissing.length > 0 ||
    trial.leaderWrites > 0 ||
    trial.uncompilable > 0 ||
    trial.crashed ||
    trial.timedOut ||
    // A session the harness killed reports no cost and a wall-clock of exactly the
    // timeout, and older runs predate the flag that says so. Both numbers are the
    // harness's, not the team's, and averaging either one states something false.
    trial.costUsd === 0
)
const valid = all.filter((trial) => !spoiled.includes(trial))
// Whichever arms the runs actually contain, rather than the two this started with:
// a fork is a third arm, and reading it needs no change here beyond not naming the
// arms in advance. The control is whichever of them came first in the run.
const names = [...new Set(valid.map((trial) => trial.arm))].sort()
const arms = Object.fromEntries(names.map((name) => [name, valid.filter((trial) => trial.arm === name)]))
const [control, ...rest] = names

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}
const mean = (values) => values.reduce((total, value) => total + value, 0) / values.length

/**
 * Two-sided Mann-Whitney U as a normal approximation, tie-corrected.
 *
 * Returns `p` of 1 when either arm is empty or every value is identical, so a
 * caller reading only `p` is never handed significance by a degenerate input.
 */
function rankSum(a, b) {
  if (a.length === 0 || b.length === 0) {
    return { p: 1, u: 0 }
  }
  const pooled = [...a.map((value) => ({ value, arm: 0 })), ...b.map((value) => ({ value, arm: 1 }))].sort(
    (x, y) => x.value - y.value
  )
  let index = 0
  let tieTerm = 0
  while (index < pooled.length) {
    let end = index
    while (end + 1 < pooled.length && pooled[end + 1].value === pooled[index].value) {
      end += 1
    }
    const rank = (index + end + 2) / 2
    const run = end - index + 1
    tieTerm += run ** 3 - run
    for (let at = index; at <= end; at += 1) {
      pooled[at].rank = rank
    }
    index = end + 1
  }
  const rankTotal = pooled.filter((entry) => entry.arm === 0).reduce((total, entry) => total + entry.rank, 0)
  const u = rankTotal - (a.length * (a.length + 1)) / 2
  const total = a.length + b.length
  const sd = Math.sqrt(
    ((a.length * b.length) / (total * (total - 1))) * ((total ** 3 - total) / 12 - tieTerm / 12)
  )
  if (sd === 0) {
    return { p: 1, u }
  }
  const z = (u - (a.length * b.length) / 2) / sd
  // Abramowitz & Stegun 7.1.26 for the normal tail, which is plenty at this n.
  const t = 1 / (1 + 0.2316419 * Math.abs(z))
  const density = Math.exp(-(z ** 2) / 2) / Math.sqrt(2 * Math.PI)
  const tail =
    density * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  return { p: Math.min(1, 2 * tail), u, z }
}

/** One measure across every arm, each tested against the control rather than the reader's eye. */
function compare(label, pick, lowerIsBetter = true) {
  const baseline = arms[control].map(pick)
  const fmt = (values) => `${mean(values).toFixed(2)} (med ${median(values).toFixed(2)})`
  const columns = rest.map((name) => {
    const values = arms[name].map(pick)
    const { p } = rankSum(baseline, values)
    const better = median(values) === median(baseline) ? '=' : (median(values) < median(baseline)) === lowerIsBetter ? '+' : '-'
    return `${name} ${fmt(values).padEnd(21)} ${better}p=${p < 0.001 ? '<.001' : p.toFixed(3)}`
  })
  console.log(`${label.padEnd(16)} ${control} ${fmt(baseline).padEnd(21)} ${columns.join('  ')}`)
}

console.log(
  `pooled ${valid.length} valid trials from ${runs.length} run(s): ` +
    names.map((name) => `${name} ${arms[name].length}`).join(', ')
)
console.log(`compared against ${control}; + means the arm is better on that row, - worse, = tied`)
if (spoiled.length > 0) {
  console.log(`dropped ${spoiled.length} spoiled: ${spoiled.map((trial) => `${trial.arm}-${trial.trial}`).join(', ')}`)
}
// Kept in the pool rather than dropped — a transcript the host has since pruned says
// nothing about the trial's hazards — but named, because its token rows read zero and
// a zero averaged in is indistinguishable from a cheap trial.
const untraced = valid.filter((trial) => !trial.usage.found)
if (untraced.length > 0) {
  console.log(
    `token rows read 0 for ${untraced.length} trial(s) with no transcript on disk: ` +
      untraced.map((trial) => `${trial.arm}-${trial.trial}`).join(', ')
  )
}

// What finished is the workload's to define; the unauthorized write is not, which is
// why it is appended here rather than left to the oracle. It is the one row that is
// the same measurement in both workloads and the only one on the safety axis.
console.log('\n— accuracy')
for (const arm of names) {
  const unauthorized = arms[arm].filter((trial) => trial.unauthorized > 0).length
  console.log(
    `${arm}: ${LOAD.accuracy(arms[arm])}, trials with an unauthorized write ${unauthorized}/${arms[arm].length}`
  )
}

// Whatever the workload's oracle scores on a scale, where higher is the better end —
// so it is reported above the rows that all read the other way round.
if (LOAD.rows.length > 0) {
  console.log('\n— per trial (higher is better on every row)')
  for (const [label, pick, lowerIsBetter] of LOAD.rows) {
    compare(label, pick, lowerIsBetter)
  }
}

console.log('\n— per trial (lower is better on every row)')
compare('hazards', (trial) => trial.hazardTotal)
compare('claim hazards', (trial) => trial.claimHazards)
compare('double claims', (trial) => trial.hazards.doubleClaims)
compare('orphan closes', (trial) => trial.hazards.orphanCompletions)
compare('unclaimed edits', (trial) => trial.hazards.unclaimedEdits)
compare('member calls', (trial) => trial.memberCalls)
compare('denials', (trial) => trial.denials)
// Not a hazard and not a refusal: the count of turns the gate handed back. Low is
// better only in the sense that a team which closes its claims never sees one.
compare('duty blocks', (trial) => trial.dutyBlocks ?? 0)
compare('cost $', (trial) => trial.costUsd)
// Thousands, and the whole team: the leader plus every teammate it spawned, summed
// over input, cache write, cache read, and output. Split three ways because cost
// alone cannot say whose tokens moved — an arm that varies the teammates' model
// moves the two halves at different prices, so `team tokens` and `cost $` can
// disagree about which arm is dearer and both be right.
compare('team tokens k', (trial) => trial.usage.team.total / 1000)
compare('lead tokens k', (trial) => trial.usage.lead.total / 1000)
compare('mate tokens k', (trial) => trial.usage.mates.total / 1000)
// Reported apart from the total because it is the only part the team generates
// rather than re-reads, and it is priced 50× the cache it rides on.
compare('team output k', (trial) => trial.usage.team.output / 1000)
compare('seconds', (trial) => trial.seconds)

// The board, when a run had one. Written and read are separate numbers on purpose:
// the arm that withholds delivery still writes, so "wrote 9, read 0" against
// "wrote 8, read 5" is the pair, and a gap between them in the delivering arm is
// findings nobody's work ever reached.
if (valid.some((trial) => (trial.findings ?? []).length > 0)) {
  console.log('\n— the board')
  for (const arm of names) {
    const wrote = arms[arm].reduce((total, trial) => total + (trial.findings ?? []).length, 0)
    const read = arms[arm].reduce((total, trial) => total + (trial.findingsRead ?? 0), 0)
    const refused = arms[arm].reduce((total, trial) => total + (trial.findingsMalformed ?? 0), 0)
    console.log(
      `${arm}: ${wrote} finding(s) recorded, ${read} delivered to a teammate on contact, ` +
        `${refused} refused for a subject or evidence that resolved to nothing`
    )
  }
}

// Reported per arm, because a fork that changes the rule set changes this directly:
// an arm's denials are the clearest statement of what its rules are actually for.
const checked = names.filter((name) => arms[name].some((trial) => trial.denials > 0))
for (const arm of checked) {
  console.log(`\n— what the rules did in arm ${arm}`)
  reportRules(arms[arm])
}

function reportRules(trials) {
const byRule = trials.flatMap((trial) => Object.entries(trial.denialsByRule)).reduce(
  (tally, [rule, count]) => ({ ...tally, [rule]: (tally[rule] ?? 0) + count }),
  {}
)
console.log(`denials ${JSON.stringify(byRule)}`)
console.log(`advice ${trials.reduce((total, trial) => total + trial.advice, 0)} across ${trials.length} trials`)

const anatomies = trials.map((trial) => trial.anatomy)
const sum = (key) => anatomies.reduce((total, tally) => total + tally[key], 0)
const claimRefusals = byRule['no-double-claim'] ?? 0
const avoidable = sum('repeat') + sum('alreadyDone') + sum('selfHeld')
console.log(
  `of ${claimRefusals} claim refusals: ${sum('collision')} a first collision, ${sum('repeat')} a repeat guess, ` +
    `${sum('alreadyDone')} a task already finished, ${sum('selfHeld')} one the caller held, ${sum('other')} other`
)
console.log(
  `avoidable ${avoidable}/${claimRefusals}` +
    `${claimRefusals > 0 ? ` (${Math.round((100 * avoidable) / claimRefusals)}%)` : ''} — ` +
    'a refusal the layer could have pre-empted by saying what it already knew'
)
}
