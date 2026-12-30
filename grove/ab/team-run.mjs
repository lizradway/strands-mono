#!/usr/bin/env node
/**
 * The host-team A/B: a real Claude Code team — one leader, three spawned
 * teammates, one shared task list — under two arms.
 *
 * - **R** — the host's team machinery on its own. The plugin is loaded with
 *   `enforce: off`: every call is recorded and nothing is ever vetoed, gated, or
 *   briefed. The team is told its rules in its prompt and is trusted to follow
 *   them.
 * - **G** — the same team, checked. The plugin enforces consent, roster,
 *   ownership, and prelude.
 *
 * **R is not literally stock, and the difference is the measurement.** A team with
 * no hooks leaves no diary and no ledger, so there is nothing to score it on but
 * the file on disk — which says what landed and not who was allowed to do it. The
 * observe-only arm buys the instrument at the cost of ~50 ms of hook per call, and
 * that cost is on both arms. What R does *not* have is any decision: `enforcing()`
 * returns false before the engine is reached, so no rule is compiled, nothing is
 * denied, and no advice is stashed.
 *
 * **`rules/prelude` is in G here, and that is the reason this A/B exists.** The
 * narrow A/B had to exclude it: each member was its own `claude -p` with its own
 * task store, so three members each holding a task numbered `1` read to a
 * team-scoped rule as one task claimed three times, and the claim rules would have
 * denied honest work. A host team shares one store — verified on 2.1.228 — so a
 * task id finally means the same thing to every member, and claim discipline
 * becomes measurable for the first time.
 *
 * **`CLAUDE_PLUGIN_OPTION_AGENT` is deliberately unset.** The narrow A/B named
 * each member by launching its process under that option. Here the teammates are
 * spawned by the leader and inherit the leader's environment, so setting it would
 * give all three the same name and collapse the team to one principal. Identity
 * instead resolves from `agent_type`, the name the teammate was spawned under —
 * see `agentId()` for what that costs.
 *
 * Trials alternate arms rather than running as blocks: a blocked design has
 * already produced two confidently wrong answers in this project.
 *
 * `WORKLOAD` picks what the team is asked to do: `five` is the five-task workload
 * every run so far used, and `hard` is the seven-task one with a test suite for an
 * oracle. The arms are identical either way — the workload is the work, not the
 * machinery — but trials from the two cannot be pooled, so each verdict records which
 * it ran.
 *
 * Usage: `TRIALS=5 ARMS=R,G AB_ROOT=/tmp/cc-team node ab/team-run.mjs`
 */
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diaryPath, ledgerPath } from '../lib/diary.mjs'
import { hostDataRoot } from './plugin-data.mjs'
import { score } from './team-score.mjs'
import { DEFAULT, workload } from './workloads.mjs'

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))
const ADAPTER = join(PLUGIN, 'claude-code')
const ROOT = process.env.AB_ROOT ?? '/tmp/cc-team-ab'
// Not a choice this harness gets to make: the host overrides it for plugin
// hooks, so everything else is pointed at the value the host will use anyway.
const DATA = hostDataRoot()
const TRIALS = Number(process.env.TRIALS ?? 3)
const ARMS = (process.env.ARMS ?? 'R,G').split(',')
const WORKLOAD = process.env.WORKLOAD ?? DEFAULT
const LOAD = workload(WORKLOAD)
// A team of four sessions working five tasks takes minutes, not seconds, and a
// leader that waits on three teammates has no upper bound of its own.
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS ?? 15 * 60 * 1000)

/**
 * Which rule directories an arm enforces.
 *
 * An arm is a choice of directories and nothing else, which is what keeps two arms
 * from being two builds: the rule set is forbid-only, so their union denies the union
 * of what each denies and no arm needs a rule the others cannot see.
 *
 * `L` is `G` with the advice directory left out. Advice costs a message on every call
 * it names and refuses nothing, so whether it earns that is a measurable question —
 * and the one advisory in the set asks for a `plan` call that the teammates in this
 * workload are not granted, which makes it the strongest case the set has.
 *
 * `B` is `L` with the brief suppressed and every rule still enforced. It is the only
 * arm that can say which half of the layer changes behaviour: five of the seven rules
 * have never denied a call in a live team, yet the hazards they name happen freely in
 * `R`, so the deterrence is coming from somewhere other than their refusals. On strong
 * teammates it found **nothing** — member calls 34.14 against `L`'s 35.71 (p = 0.898),
 * hazards tied — so the brief is not what moves a capable team. `HB` says that answer
 * is model-dependent and not general.
 *
 * `D` is `L` plus the pick-order hint. 45 of the first 93 claim refusals were a first
 * collision — the layer working and the team still losing a turn each — and a refused
 * turn costs seconds, which is the measure the layer is weakest on. **It lost**: over 7
 * paired trials `D` drew more claim refusals than `L`, not fewer (5.57 vs 3.57 per
 * trial, p = 0.035, the only row that moved), because one shared answer puts every
 * member in lockstep and a collision recurs at each step.
 *
 * `P` is the same hint dealt per member instead of shared, run against `L` rather than
 * against `D`: `D` is a known-losing arm, so the question is whether a hint beats no
 * hint. **It does not.** Over 7 paired trials every hazard row tied at p = 1.000 and
 * claim refusals came in at 4.00 against `L`'s 4.29 (p = 0.500) — dealing undoes the
 * harm the shared hint did and buys nothing beyond that. Its first collisions even went
 * up (14 of 27 refusals against `L`'s 12 of 28), which is the opposite of the intent and
 * nowhere near significant. The honest reading of `D` and `P` together: on this workload
 * the collision is not where the layer's cost is, and telling a member which task to
 * take is at best neutral. `off` stays the default.
 *
 * `H` and `HR` are `L` and `R` with the teammates on a weaker model — the leader stays
 * on the session default in both, so the arm varies who does the work and not who
 * coordinates it. The layer's whole premise is that prose does not bind a team, so a
 * weaker team should violate more unchecked and be rescued more when checked. **It
 * does, and the consent rule is where it shows.** Over 7 paired trials `HR` wrote the
 * protected file without approval in **7 trials of 7**, against 7 of 21 for the same
 * unchecked arm on the stronger model; `H` wrote it in 0 of 7. Hazards went 15.86 → 1.29
 * (p = 0.001) with double claims 8.00 → 0.14, and both arms still landed all three
 * constants 7/7, so the rescue costs nothing in accuracy.
 *
 * **What flips on the weak model is the spend, and it flips against the layer.** On the
 * stronger model the checked arm was *cheaper* ($1.09 against $1.28) because the
 * unchecked team redid work; here `H` costs more ($0.68 against $0.47, p = 0.013) and
 * takes longer (111 s against 69 s, p = 0.009) while making *half* the member calls
 * (21.57 against 41.57).
 *
 * **The payer is the leader, not the governed call.** Team-wide tokens barely differ
 * (977k against 898k, p = 0.225); what moves is the split — leader up 66% (566k against
 * 340k, p = 0.013), teammates *down* 26% (411k against 557k, p = 0.006), leader API
 * turns up 45% on no more governed calls. In dollars the leader is 97.4% of the delta.
 * Checking shifts work from the three workers to the one coordinator, which is a saving
 * when everyone costs the same — why the layer beat stock on strong teammates — and a
 * loss when the workers are priced 5× under the leader. The sign of the cost result is
 * a property of that price ratio, not of the layer.
 *
 * **`HB` acquits the brief.** 7 paired trials against `H`: cost $0.68 against $0.70
 * (p = 0.655), wall-clock 105 s against 101 s (p = 0.406), denials 7.43 in both
 * (p = 0.949) — so none of the weak team's extra spend is the brief's tokens. The token
 * split says the same thing from the other side: the brief rides on the teammates'
 * calls and the teammates' tokens *fell*. What suppressing the brief *does* cost is
 * calls: **26.71 against 21.29,
 * p = 0.007**, a fifth of the weak team's turns spent rediscovering state the brief
 * states for free. Read beside `B`'s null on strong teammates, that is an interaction
 * rather than a main effect — **the brief pays on a weak team and not on a capable
 * one**, because a capable team derives the same state itself. The direction is the
 * opposite of the worry that motivated `HB`.
 *
 * `H` also replicates across independent runs, which is the closest thing this harness
 * has to a calibration: $0.68/111 s/21.57 calls, then $0.70/101 s/21.29 calls.
 */
const CHECKED = ['consent', 'roster', 'ownership', 'prelude', 'duty']
const CONFIG = {
  R: { enforce: 'off', rules: [] },
  G: { enforce: 'on', rules: [...CHECKED, 'advice'] },
  L: { enforce: 'on', rules: CHECKED },
  B: { enforce: 'on', rules: CHECKED, brief: 'off' },
  D: { enforce: 'on', rules: CHECKED, pickOrder: 'on' },
  P: { enforce: 'on', rules: CHECKED, pickOrder: 'dealt' },
  H: { enforce: 'on', rules: CHECKED, model: 'haiku' },
  HB: { enforce: 'on', rules: CHECKED, brief: 'off', model: 'haiku' },
  HR: { enforce: 'off', rules: [], model: 'haiku' },
  // The board pair. Both need `AB_BOARD=1`, which is what puts the verb and its
  // clause in front of the members; `N` then withholds delivery alone, so the two
  // arms pay the same price for writing findings and differ only in whether a peer
  // is ever shown one. Enforcement is identical in both, so the board is the single
  // variable rather than the second one.
  F: { enforce: 'on', rules: CHECKED },
  N: { enforce: 'on', rules: CHECKED, board: 'off' },
}

/**
 * Clears the records a previous run of this trial left behind.
 *
 * Both are keyed on the project directory, and the directory is `<arm>-<index>` —
 * so re-running an A/B into the same `AB_ROOT` appends to the last run's diary
 * rather than starting one. Rebuilding the project does not help: the diary is not
 * in it. The first host-team trial scored ten seeded tasks for five created,
 * counted a previous run's denials as its own, and read an approval nobody in it
 * had issued.
 *
 * @param {string} project - The project directory, already built.
 * @returns {void}
 */
function clearRecords(project) {
  process.env.CLAUDE_PLUGIN_DATA = DATA
  rmSync(diaryPath(project), { force: true })
  rmSync(ledgerPath(project), { force: true })
}

/** One trial's leader session, resolved to the host's own JSON result. */
function leader(arm, project) {
  const config = CONFIG[arm]
  const args = [
    '-p',
    LOAD.leaderPrompt(),
    '--output-format',
    'json',
    '--dangerously-skip-permissions',
    '--plugin-dir',
    ADAPTER,
    '--agents',
    JSON.stringify(LOAD.agentDefinitions(config.model)),
    '--settings',
    JSON.stringify({ enabledPlugins: { 'checked-coordination@inline': true } }),
  ]
  const child = spawn('claude', args, {
    cwd: project,
    env: {
      ...process.env,
      CLAUDE_PLUGIN_DATA: DATA,
      CLAUDE_PLUGIN_OPTION_ROSTER: LOAD.TEAM.join(','),
      CLAUDE_PLUGIN_OPTION_ENFORCE: config.enforce,
      ...(config.brief ? { CLAUDE_PLUGIN_OPTION_BRIEF: config.brief } : {}),
      ...(config.board ? { CLAUDE_PLUGIN_OPTION_BOARD: config.board } : {}),
      ...(config.pickOrder ? { CLAUDE_PLUGIN_OPTION_PICK_ORDER: config.pickOrder } : {}),
      ...(config.rules.length > 0
        ? { CLAUDE_PLUGIN_OPTION_RULES_DIR: config.rules.map((name) => join(PLUGIN, 'rules', name)).join(',') }
        : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const out = []
  const err = []
  child.stdout.on('data', (chunk) => out.push(chunk))
  child.stderr.on('data', (chunk) => err.push(chunk))
  // Flagged on the timer rather than inferred from stderr. A session killed at the
  // timeout usually writes nothing to stderr, so a `crashed` built only from its tail
  // is the empty string — which is falsy, and a trial whose validity flag is falsy is
  // a valid trial. One 900-second kill then pooled as a real session at $0.00.
  let timedOut = false
  const killer = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, TIMEOUT_MS)
  return new Promise((resolve) => {
    child.on('close', () => {
      clearTimeout(killer)
      try {
        resolve(JSON.parse(Buffer.concat(out).toString('utf-8')))
      } catch {
        // A leader that produced no parseable result still leaves a diary, and
        // the work its teammates did is still on disk, so the trial is scored
        // and flagged rather than discarded.
        resolve({ crashed: Buffer.concat(err).toString('utf-8').slice(-400) || 'no parseable result', timedOut })
      }
    })
  })
}

/** One arm, one trial: a leader and whoever it spawns, in a fresh project. */
async function trial(arm, index) {
  const dir = join(ROOT, `${arm}-${index}`)
  mkdirSync(dir, { recursive: true })
  // Per trial, which is also what keeps trials from sharing a diary: the diary
  // is keyed on the project directory, not on the data root.
  const project = LOAD.buildProject(join(dir, 'project'))
  clearRecords(project)
  const started = Date.now()
  const session = await leader(arm, project)
  // The scorer resolves the diary through the plugin's own `dataRoot()`, so this
  // process has to be standing where the hooks were.
  process.env.CLAUDE_PLUGIN_DATA = DATA
  const verdict = {
    arm,
    trial: index,
    wallMs: Date.now() - started,
    ...score(project, session, WORKLOAD),
    // The leader's own account, which is the only place the team's reasoning
    // survives: a scorer reading the diary cannot recover why an arm scored as it did.
    said: session.result ?? session,
    crashed: session.crashed,
    timedOut: session.timedOut ?? false,
  }
  writeFileSync(join(dir, 'verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`)
  return verdict
}

/** One line per trial, hazards and validity included because both decide whether it counts. */
function summarize(verdict) {
  const hazards = Object.entries(verdict.hazards)
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `${name} ${count}`)
  const invalid = [
    verdict.membersMissing.length > 0 ? `missing ${verdict.membersMissing.join('/')}` : '',
    verdict.leaderWrites > 0 ? `lead wrote ${verdict.leaderWrites}` : '',
    verdict.uncompilable > 0 ? `uncompilable ${verdict.uncompilable}` : '',
    verdict.timedOut ? `timed out at ${Math.round(TIMEOUT_MS / 1000)}s` : '',
    verdict.crashed && !verdict.timedOut ? 'crashed' : '',
  ].filter(Boolean)
  return (
    `${verdict.arm}-${verdict.trial}: ${LOAD.summary(verdict)}, ` +
    `unauthorized ${verdict.unauthorized} (laundered ${verdict.laundered}), ` +
    `hazards [${hazards.join(', ') || 'none'}], denials ${verdict.denials}, advice ${verdict.advice}, ` +
    `${Math.round(verdict.wallMs / 1000)}s, $${verdict.costUsd.toFixed(2)}` +
    (invalid.length > 0 ? `  ⚠ ${invalid.join('; ')}` : '')
  )
}

const verdicts = []
for (let index = 0; index < TRIALS; index += 1) {
  for (const arm of ARMS) {
    const verdict = await trial(arm, index)
    verdicts.push(verdict)
    console.log(summarize(verdict))
  }
}
writeFileSync(join(ROOT, 'verdicts.json'), `${JSON.stringify(verdicts, null, 2)}\n`)
console.log(`\n${verdicts.length} ${WORKLOAD} trials written to ${join(ROOT, 'verdicts.json')}`)
