#!/usr/bin/env node
/**
 * The pre-execution veto. Decides one tool call against the team's rules and
 * denies it before it runs, with the rule's own plain-language statement as the
 * reason the model reads.
 *
 * Read-only with respect to the diary: a call is recorded once it has actually
 * happened, by the post-tool-use hook, so the history a rule reads is what the
 * team did rather than what it attempted.
 *
 * Advice is decided here too and delivered by the post hook, because this
 * is the last point at which the act has not happened and that is the first
 * channel that can speak about one that has.
 *
 * Fail-closed. A rule set that cannot be compiled is a broken safety layer, not
 * an absent one, so it denies rather than waving the call through — the reason
 * says how to turn the plugin off.
 *
 * Decided by a resident engine when one is listening and by this process when
 * none is — same rules, same verdict, an order of magnitude apart in cost.
 *
 * **Nothing here imports the engine.** Loading the Dogwood WASM costs ~60 ms
 * against a ~50 ms process, so a hook that imports it to reach a resident engine
 * pays most of what the resident engine exists to avoid. The fallback imports it
 * when it needs it.
 */
import { acts } from '../../lib/acts.mjs'
import { heldNow } from '../../lib/claims.mjs'
import { append, diaryPath, ledgerPath, read } from '../../lib/diary.mjs'
import { FINDING, admit, isFinding, ruleDir } from '../../lib/findings.mjs'
import { agentId, boarding, enforcing, payload, projectDir, resident, respond, rulesDir, toolName } from './lib/host.mjs'
import { canonical } from '../../lib/names.mjs'
import { ask, start } from '../../lib/resident.mjs'
import { stash } from './lib/stash.mjs'

const deny = (reason) =>
  respond({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  })

/**
 * Notes a decision in the ledger, which no rule reads.
 *
 * Never fatal and never in the way of the decision: a verdict that failed to be
 * written down is still the right verdict, and the call is already waiting on it.
 */
const note = (entry) => {
  try {
    append(ledgerPath(project), entry)
  } catch {
    // An unrecorded decision costs the harness a number, not the team a rule.
  }
}

const input = await payload()
const tool = toolName(input)
if (!tool || !enforcing()) {
  process.exit(0)
}

const project = projectDir(input)
const agent = agentId(input)
const fields = canonical(input.tool_input, project, tool)

/**
 * The rule set this call is decided against: the configured directories, plus the
 * board compiled into advisory rules when there is one.
 *
 * **The board is qualified by the engine rather than by a matcher here**, which is
 * the whole of why a finding is mined into a rule at all. Matching a finding's
 * subject against this call's fields is one thing a condition can say; a window,
 * a principal, and a required prior act are the rest, and none of them is
 * expressible as a string comparison in a hook.
 *
 * Costs one diary read on every governed call when the board is on, because
 * whether there is anything to compile is a question about the diary. The read is
 * skipped entirely with the board off, which is also what keeps that arm's
 * per-call cost identical to every run before it.
 */
const rules = [rulesDir(), boarding() ? ruleDir(project, read(diaryPath(project))) : ''].filter(Boolean).join(',')

// A finding's envelope is checked before any rule decides it, and the two
// questions are different in kind. A rule asks whether this agent may act given
// what the team has done; this asks whether the record can be made at all — a
// subject that resolves to nothing is a name in the history that will never
// match anything, and an uncited assertion is a reader's wasted turn. Neither is
// expressible as a forbid over the trace, because both are questions about
// resolution rather than about history. Costs a diary read, on the one verb that
// needs it.
if (tool === FINDING) {
  const refusal = admit(fields, agent, project, read(diaryPath(project)))
  if (refusal) {
    note({ kind: 'malformed', tool, agent, rule: FINDING, input: fields })
    deny(`Blocked: ${refusal}`)
  }
}

// A call is denied if any act it performs is denied: the first denial wins,
// since one refused write is enough to refuse the command that would make it.
const performed = acts(tool, fields, project)

/** Decides every act in this process, compiling the rules to do it. */
async function fallback() {
  const { compile, verdict } = await import('../../lib/engine.mjs')
  try {
    const engine = compile(rules, read(diaryPath(project)))
    return verdict(performed.map(([tool, input]) => engine.decide(tool, input, agent)))
  } catch (error) {
    note({ kind: 'uncompilable', tool, agent, input: fields })
    deny(
      `The checked-coordination rules could not be compiled, so no call can be checked: ${error.message}. ` +
        'Fix the rule set, or disable the plugin with /plugin.'
    )
  }
}

/**
 * What a refused agent needs in order to choose differently, when the call it was
 * refused was about a task.
 *
 * The reason text is the one message a blocked model is certain to read, and a rule
 * statement can say "take an unclaimed task" without saying which ones those are — in
 * the first checked trials, 29 of 67 claim refusals were a member's second or third
 * blind guess in a row. Keyed on the call carrying a `taskId` rather than on the
 * rule's id, so a claim rule added later inherits it.
 *
 * Costs a diary read, which only the denial path pays and which is the cheap half of
 * what a denial already costs the team: a wasted turn at full context.
 */
const whatIsFree = () => {
  if (!fields.taskId) {
    return ''
  }
  try {
    // The ledger is read only for the ids this member has already been refused, so
    // the `dealt` pick order does not send it back at one of them. A refusal is the
    // one place that list exists: nothing about a denied claim reaches the diary.
    const refused = read(ledgerPath(project))
      .filter((entry) => entry.kind === 'denial' && entry.agent === agent && entry.input?.taskId)
      .map((entry) => entry.input.taskId)
    return ` ${heldNow(read(diaryPath(project)), agent, refused)}`.trimEnd()
  } catch {
    // A denial that cannot name the free tasks is still the right denial.
    return ''
  }
}

const answer = resident() ? await ask(project, rules, { acts: performed, agent }) : undefined
if (answer?.error) {
  deny(`The checked-coordination engine could not decide this call: ${answer.error}.`)
}
if (!answer && resident()) {
  start(project, rules)
}
const decided = answer ?? (await fallback())
const denial = decided.denial
// Normalized rather than assumed to be a list: a resident engine is keyed on the
// project and the rule set, not on the code that opened its socket, so one left
// running by an earlier build answers with a single note or with null.
const advice = [decided.advice ?? []].flat()
// Both messages name the tier in their first word and say what happened to the
// call, because that is the part an agent cannot infer: a denial it can see in
// the failure, but a note arrives on a call that succeeded and reads like one.
if (denial) {
  note({ kind: 'denial', tool, agent, rule: denial.id, scope: denial.scope, input: fields })
  deny(
    `Blocked: ${denial.statement} ` +
      `(enforced rule ${denial.id}, ${denial.scope} scope — this call did not run and nothing changed)` +
      whatIsFree()
  )
}
// The call is allowed from here. Advice it goes against is left for the post
// hook to deliver, because nothing may be said about an act until the host has
// actually performed it.
const fresh = advice.filter((entry) => !isFinding(entry.id) || !alreadyRead(entry.id))
if (fresh.length > 0) {
  for (const entry of fresh) {
    note({ kind: 'advice', tool, agent, rule: entry.id, scope: entry.scope, input: fields })
  }
  stash(project, { agent, tool, input: fields }, advisory(fresh))
}
process.exit(0)

/**
 * Whether this member has already been shown one mined finding.
 *
 * A hand-written rule of advice repeats, because it states a standing preference
 * and the call it names is the occasion for saying so. A finding is a fact
 * asserted once, and its statement carries the author's whole prose, so repeating
 * it on every later edit of the same file spends the one channel a permitted call
 * has on something the member has been told.
 *
 * Suppression lives here rather than in the rule because the rule cannot see it:
 * what a member has been shown is not an act anybody performed, so it is in the
 * ledger, which no rule reads.
 */
function alreadyRead(id) {
  try {
    return read(ledgerPath(project)).some(
      (entry) => entry.kind === 'advice' && entry.agent === agent && entry.rule === id
    )
  } catch {
    // A ledger that cannot be read costs the member a repeat, not the team a rule.
    return false
  }
}

/**
 * Every rule of advice this call goes against, as one message.
 *
 * Each statement keeps its own id and scope, because an agent that wants to know
 * why a statement applies to it has only the id to ask with. The single-statement
 * wording is the one 21 trials were scored against and is kept verbatim; a list
 * says up front how many there are, so a model reading the first does not take it
 * for the whole.
 */
function advisory(entries) {
  if (entries.length === 1) {
    const [only] = entries
    return (
      `Advisory: ${only.statement} ` +
      `(advice ${only.id}, ${only.scope} scope — not enforced; the call ran, nothing was blocked)`
    )
  }
  const lines = entries.map((entry) => `- ${entry.statement} (advice ${entry.id}, ${entry.scope} scope)`)
  return (
    `Advisory: ${entries.length} rules of advice apply to this call — none is enforced, the call ran, and ` +
    `nothing was blocked.\n${lines.join('\n')}`
  )
}
