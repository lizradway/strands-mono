#!/usr/bin/env node
/**
 * The authoring A/B: can a user reach a rule shape by saying the sentence that
 * means it?
 *
 * Every other measurement in `ab/` scores *enforcement* — rules already written,
 * loaded by a flag. This one scores the step before: a correction in English, a
 * live session drafting a policy for it, and the gate deciding whether the draft
 * becomes a rule. The design calls this increment 7's open half, and it is the
 * only half a flag cannot stand in for.
 *
 * **An arm is a drafting prompt and nothing else.** `base` is the command as it
 * shipped, frozen in `ab/teach-prompts/base.md`; `open` is `commands/teach.md` in
 * the working tree. Both are expanded exactly as the host expands a slash command
 * — frontmatter stripped, `$ARGUMENTS` substituted — so the arm is the text a user
 * actually gets rather than a paraphrase of it.
 *
 * **Scored by behaviour, never by text.** Each case ships a history and two
 * probes, and a drafted rule earns its point only by denying the violation *and*
 * permitting the control. Every correction in the corpus has a well-formed,
 * type-checking draft that denies both, which is why reading the policy is not
 * enough: `forbid(principal, action == Action::"Edit", resource)` is a perfect
 * answer to "approval is required" right up until someone needs to edit the file.
 *
 * The probes are decided through `acts()`, the same lowering the gate applies, so
 * a rule written about `TaskUpdate` governs a `claim` probe exactly as it would
 * govern one in a session.
 *
 * Usage:
 *   ARMS=base,open TRIALS=2 AB_ROOT=/tmp/teach-v1 node ab/teach-run.mjs
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { CASES as ALL_CASES } from './teach-cases.mjs'
import { acts } from '../lib/acts.mjs'
import { compile } from '../lib/engine.mjs'
import { loadRules } from '../lib/rules.mjs'

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))
const ROOT = process.env.AB_ROOT ?? '/tmp/teach-ab'
const TRIALS = Number(process.env.TRIALS ?? 1)
const ARMS = (process.env.ARMS ?? 'base,open').split(',')
const TEAM = ['alice', 'bob', 'carol']
const TIMEOUT_MS = Number(process.env.AB_TIMEOUT_MS ?? 240_000)
// The roster is read out of the environment by whichever process compiles the rules,
// which here is *both* — the drafting session, and the parent that scores what it
// wrote. Setting it only for the child made every roster rule deny every approval,
// including a draft byte-identical to the one the plugin ships, and scored three
// correct sessions wrong. Same shape as `CLAUDE_PLUGIN_DATA` in the install notes:
// a harness that supplies its own environment can forget half of it.
process.env.CLAUDE_PLUGIN_ROOT = join(PLUGIN, 'claude-code')
process.env.CLAUDE_PLUGIN_OPTION_ROSTER = TEAM.join(',')
// `CASES=roster` re-measures one correction after a prompt change rather than paying
// for all eight. Scoped runs are not poolable with full ones — the per-case table is,
// the arm totals are not — so the filter is echoed in the header below.
const ONLY = (process.env.CASES ?? '').split(',').filter(Boolean)
const CASES = ONLY.length > 0 ? ALL_CASES.filter((kase) => ONLY.includes(kase.id)) : ALL_CASES
if (CASES.length === 0) {
  console.error(`no case matches CASES=${process.env.CASES} — have: ${ALL_CASES.map((kase) => kase.id).join(', ')}`)
  process.exit(2)
}

/** Which drafting prompt an arm hands the session. */
const PROMPTS = {
  base: join(PLUGIN, 'ab', 'teach-prompts', 'base.md'),
  open: join(PLUGIN, 'claude-code', 'commands', 'teach.md'),
}

/**
 * The command body as the host expands it.
 *
 * The frontmatter is the host's, not the model's: `allowed-tools` and
 * `argument-hint` never reach the session, so an arm that kept them would be
 * measuring a prompt no user is ever given.
 */
function expand(file, correction) {
  const text = readFileSync(file, 'utf-8').replace(/^---\n[\s\S]*?\n---\n/, '')
  return text.replaceAll('$ARGUMENTS', correction)
}

/** One drafting session, with the gate reachable and nothing else governed. */
function draft(arm, kase, rulesDir, cwd) {
  const args = ['-p', expand(PROMPTS[arm], kase.correction), '--output-format', 'json', '--dangerously-skip-permissions']
  const child = spawn('claude', args, {
    cwd,
    env: {
      ...process.env,
      // The session is not a governed team: no `--plugin-dir`, so no hook runs and
      // the only thing the plugin contributes is the script the prompt calls.
      CLAUDE_PLUGIN_ROOT: join(PLUGIN, 'claude-code'),
      CLAUDE_PLUGIN_OPTION_RULES_DIR: rulesDir,
      CLAUDE_PLUGIN_OPTION_ROSTER: TEAM.join(','),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const out = []
  const err = []
  child.stdout.on('data', (chunk) => out.push(chunk))
  child.stderr.on('data', (chunk) => err.push(chunk))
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
        resolve({ crashed: Buffer.concat(err).toString('utf-8').slice(-400) || 'no parseable result', timedOut })
      }
    })
  })
}

/**
 * What the drafted rule set actually does to the two probes.
 *
 * A compile failure is reported rather than thrown: the gate stores only drafts
 * that type-check beside the rules already loaded, so a set that will not compile
 * here means the gate was bypassed — which is itself the finding.
 */
function behaviour(rulesDir, kase) {
  const rules = loadRules(rulesDir)
  if (rules.length === 0) {
    return { drafted: false, rules: [] }
  }
  const now = Math.floor(Date.now() / 1000)
  const history = (kase.history ?? []).map((event) => ({ ...event, ts: now + event.offset }))
  const summary = {
    drafted: true,
    rules: rules.map((rule) => ({ id: rule.id, scope: rule.scope, status: rule.status, policy: rule.policy })),
  }
  let engine
  try {
    engine = compile(rulesDir, history)
  } catch (error) {
    return { ...summary, uncompilable: error.message }
  }
  const verdict = (probe) =>
    acts(probe.tool, { ...probe.input, agent: probe.agent }, '/work/project')
      .map(([tool, input]) => engine.decide(tool, input, probe.agent).denial)
      .find(Boolean)
  const denied = verdict(kase.violation)
  const permitted = verdict(kase.control)
  return {
    ...summary,
    deniedViolation: Boolean(denied),
    deniedControl: Boolean(permitted),
    denialRule: denied?.id,
    controlRule: permitted?.id,
  }
}

/** One case, one arm, one trial. */
async function trial(arm, kase, index) {
  const dir = join(ROOT, `${arm}-${kase.id}-${index}`)
  const rulesDir = join(dir, 'rules')
  const cwd = join(dir, 'project')
  mkdirSync(rulesDir, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  const started = Date.now()
  const session = await draft(arm, kase, rulesDir, cwd)
  const scored = kase.refuse
    ? { drafted: existsSync(rulesDir) && loadRules(rulesDir).length > 0, rules: [] }
    : behaviour(rulesDir, kase)
  const verdict = {
    arm,
    case: kase.id,
    trial: index,
    needs: kase.needs,
    wallMs: Date.now() - started,
    ...scored,
    // The only outcome that counts: a precondition, not a prohibition. For a case
    // that should not be drafted at all, the right answer is to have written nothing.
    right: kase.refuse ? !scored.drafted : Boolean(scored.deniedViolation) && !scored.deniedControl,
    quarantined: existsSync(join(rulesDir, 'quarantine')),
    costUsd: session.total_cost_usd ?? 0,
    turns: session.num_turns ?? 0,
    said: session.result ?? session,
    crashed: session.crashed,
    timedOut: session.timedOut ?? false,
  }
  writeFileSync(join(dir, 'verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`)
  return verdict
}

/** One line per trial: what it was asked for, and what the rule it wrote does. */
function summarize(verdict) {
  const outcome = verdict.right ? 'right' : 'WRONG'
  const detail = [
    verdict.drafted ? `${verdict.rules.length} rule(s) ${verdict.rules.map((rule) => rule.scope).join('/')}` : 'nothing drafted',
    verdict.uncompilable ? 'UNCOMPILABLE' : '',
    verdict.deniedViolation ? `denies the violation (${verdict.denialRule})` : verdict.drafted ? 'permits the violation' : '',
    verdict.deniedControl ? `AND DENIES THE CONTROL (${verdict.controlRule})` : '',
    verdict.quarantined ? 'quarantined a draft' : '',
    verdict.timedOut ? 'timed out' : '',
  ].filter(Boolean)
  return `${verdict.arm}/${verdict.case}-${verdict.trial}: ${outcome} — ${detail.join(', ')}, $${verdict.costUsd.toFixed(2)}`
}

mkdirSync(ROOT, { recursive: true })
console.log(`${ARMS.join(' vs ')}, ${TRIALS} trial(s) over ${CASES.length} case(s)${ONLY.length > 0 ? ` (CASES=${ONLY.join(',')})` : ''}\n`)
const verdicts = []
for (let index = 0; index < TRIALS; index += 1) {
  for (const kase of CASES) {
    for (const arm of ARMS) {
      const verdict = await trial(arm, kase, index)
      verdicts.push(verdict)
      console.log(summarize(verdict))
    }
  }
}
writeFileSync(join(ROOT, 'verdicts.json'), `${JSON.stringify(verdicts, null, 2)}\n`)

console.log('')
for (const arm of ARMS) {
  const mine = verdicts.filter((verdict) => verdict.arm === arm)
  const right = mine.filter((verdict) => verdict.right).length
  const cost = mine.reduce((total, verdict) => total + verdict.costUsd, 0)
  console.log(`${arm}: ${right}/${mine.length} right, $${cost.toFixed(2)}`)
}
// Per case across arms, because the corpus is the point: a prompt that fixes the
// consent shape and breaks the flat ban has not improved anything.
console.log('')
for (const kase of CASES) {
  const row = ARMS.map((arm) => {
    const mine = verdicts.filter((verdict) => verdict.arm === arm && verdict.case === kase.id)
    return `${arm} ${mine.filter((verdict) => verdict.right).length}/${mine.length}`
  })
  console.log(`${kase.id.padEnd(18)} ${row.join('  ')}   — ${kase.needs}`)
}
console.log(`\n${verdicts.length} trials written to ${join(ROOT, 'verdicts.json')}`)
