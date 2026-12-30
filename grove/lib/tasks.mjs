/**
 * The task construct: one task's state, as an entity a rule reads at decision
 * time.
 *
 * Supplied as a context record rather than an entity: the state is derived per
 * decision and has no identity of its own, and only the roster needs the entity
 * store, because membership is the one thing a rule tests with `in`.
 *
 * **Folded from the recorded transitions, never written by anyone.** An agent
 * that could write the task table would have every ownership rule back as a
 * claim rather than a fact, so the state is derived on each decision from the
 * same record the temporal rules replay. The construct changes what a rule has
 * to say, not where the truth comes from.
 *
 * What that buys is the whole point of having it. A rule about who holds a task
 * stops being a `since` over a window and becomes a comparison:
 *
 * ```cedar
 * when { context.input.status == "in_progress" && context.task.owner != "" }
 * ```
 *
 * No window, no operator to pick, no replay — and `since`-versus-`formerly` is
 * the one authoring mistake in the set that still compiles, still type-checks,
 * and silently permits the hazard.
 *
 * **It cannot carry the shapes that are about the past.** Consent and quorum ask
 * who approved an artifact and how many distinct somebodies, which is a count
 * over a trace and not an attribute of a task. Those stay temporal.
 */

/** Schema type name the rules read task state through. */
export const TASK = 'TaskState'

/** A task nobody has acted on, which is also what an unknown id resolves to. */
const UNTOUCHED = { owner: '', status: '', offeredTo: '', acceptedBy: '', planned: false }

/**
 * How each recorded act moves one task's state.
 *
 * Keyed by tool, and a tool absent from the map moves nothing — `Write`, `Bash`
 * and `approve` are decided against task state without changing it.
 *
 * `TaskUpdate` is the host's own act and does several jobs, so it is the one
 * entry that reads an argument: a status of `in_progress` on an unheld task is a
 * claim, `completed` closes it, and a non-empty `owner` is an assignment the
 * host checks nothing about.
 */
const TRANSITIONS = new Map([
  ['TaskUpdate', (state, event) => taskUpdate(state, event)],
  ['claim', (state, event) => ({ ...state, owner: event.agent, status: 'in_progress' })],
  ['release', (state) => ({ ...state, owner: '', status: 'open' })],
  ['complete', (state) => ({ ...state, owner: '', status: 'completed' })],
  // Recorded under the assignee rather than the lead, which is what lets
  // `offeredTo` be read as "offered to me" without a second principal.
  ['assign', (state, event) => ({ ...state, offeredTo: event.agent })],
  ['accept', (state, event) => ({ ...state, acceptedBy: event.agent })],
  ['plan', (state) => ({ ...state, planned: true })],
])

/** `TaskUpdate` split by which of its three jobs this call did. */
function taskUpdate(state, event) {
  if (event.input?.status === 'in_progress') {
    return { ...state, owner: event.agent, status: 'in_progress' }
  }
  if (event.input?.status === 'completed') {
    return { ...state, owner: '', status: 'completed' }
  }
  return event.input?.owner ? { ...state, owner: event.input.owner } : state
}

/**
 * One task's state as of the end of the record.
 *
 * Every event for the task is applied in order, so the fold is the history and
 * the entity is only its last value. An id nothing has touched is `UNTOUCHED`
 * rather than missing, which is what lets the context field be required: a rule
 * reading `context.task.owner` on a call that names no task compares against an
 * empty string instead of needing a `has` guard.
 *
 * @param {{tool: string, agent: string, input: object}[]} diary - Events, oldest first.
 * @param {string} taskId - The task to resolve.
 * @returns {{owner: string, status: string, offeredTo: string, acceptedBy: string, planned: boolean}} Its state.
 */
export function taskState(diary, taskId) {
  if (!taskId) {
    return UNTOUCHED
  }
  return diary
    .filter((event) => event.input?.taskId === taskId)
    .reduce((state, event) => TRANSITIONS.get(event.tool)?.(state, event) ?? state, UNTOUCHED)
}
