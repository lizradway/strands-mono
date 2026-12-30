/**
 * Who is holding which task, replayed from the group diary.
 *
 * One definition for the three places that ask: the brief, which tells a member the
 * state before it plans; the post hook, which tells it the state on every task call
 * it makes; and the denial text, which has to tell a refused member what it could
 * claim instead. Copies of this replay had already drifted on the one question that
 * matters — what a `release` does — so it lives here once.
 *
 * **A release reopens the task; a completion closes it.** Both leave the holder
 * without it, and the difference is what the task becomes: released means free for
 * a teammate, completed means done. The claim rules read the same distinction, so
 * a reader that collapsed the two would describe a state the gate does not enforce.
 */

/**
 * Who holds each task that is claimed and neither completed nor released.
 *
 * @param {object[]} diary - Diary events, oldest first.
 * @returns {Map<string, string>} Task id to the agent holding it, in claim order.
 */
export function holders(diary) {
  return replay(diary).held
}

/**
 * The tasks that are finished: completed, and not released since.
 *
 * Separate from the holders because a done task is in neither of the two states a
 * member guesses between. It is not held, so a reader of the holders alone calls it
 * free — and `no-double-claim` refuses a claim on it, because only a release reopens
 * an id. In the first checked trials that guess was 13 of 67 claim refusals, which
 * makes naming the done tasks worth as much as naming the held ones.
 *
 * @param {object[]} diary - Diary events, oldest first.
 * @returns {Set<string>} Task ids that are closed.
 */
export function finished(diary) {
  return replay(diary).done
}

/** Task ids as a reader scans them: numerically where they are numbers, else by name. */
const byId = (a, b) => (Number.isNaN(Number(a) + Number(b)) ? a.localeCompare(b) : Number(a) - Number(b))
const byTask = (a, b) => byId(a[0], b[0])

/**
 * Every task no one holds and no one has finished, in id order, or [] when the
 * diary cannot support the claim.
 *
 * **Derived, never configured.** The id universe is `1..n` for `n` creates, which
 * holds only while the host numbers tasks in creation order — so the hint is
 * withheld unless every id the team has actually touched falls in that range. A
 * hint that names a task the host never minted is worse than no hint.
 */
function freeTasks(diary, held, done) {
  const created = diary.filter((event) => event.kind === 'response' && event.tool === 'TaskCreate').length
  const touched = [...held.keys(), ...done].map(Number)
  if (created === 0 || touched.some((id) => !Number.isInteger(id) || id < 1 || id > created)) {
    return []
  }
  const taken = new Set(touched)
  return Array.from({ length: created }, (_unused, index) => String(index + 1)).filter((id) => !taken.has(Number(id)))
}

/**
 * The task to point this member at, by the hint's configured discipline.
 *
 * Two hints, because the first one was measured and lost. `lowest` names the
 * lowest free id to whoever is reading, which is what the hint shipped as and what
 * arm `D` ran: over 7 paired trials it produced **more** claim refusals than naming
 * no pick order at all (5.57 vs 3.57 per trial, p = 0.035) — the only row in that
 * comparison that moved.
 *
 * The failure is **lockstep**, and it is visible here rather than in the team. Every
 * member reads the same answer, so three members reaching at once race one id; the
 * loser's refusal enters the ledger and never the diary, so the only thing that
 * moves the free list is the winner's claim — which moves every loser to the same
 * next id together. The collision recurs at each step instead of resolving, which
 * is what the counts show: first collisions 13 → 16, and later collisions by a
 * member that had already collided once 3 → 14.
 *
 * `dealt` breaks the lockstep: the free list is offset by the member's own seat on
 * the roster, so two members at one diary state cannot be sent at one task while
 * there are enough to go round, and a task this member was already refused is
 * dropped from its list. An unrostered member falls back to a stable hash of its
 * id — any fixed spread beats every member reading index 0.
 *
 * **Breaking the lockstep changed nothing measurable.** Arm `P` against `L` over 7
 * paired trials: every hazard row tied at p = 1.000, claim refusals 4.00 against 4.29
 * (p = 0.500), and first collisions went *up* (14 of 27 refusals against 12 of 28).
 * So `dealt` is not worse the way `on` was, and it is not better than saying nothing;
 * the option is kept because it is the only safe spelling of the hint, and `off`
 * stays the default. What the two arms together suggest is that the collision is not
 * what the layer costs a team on this workload, so a cheaper answer would be to spend
 * the brief's words elsewhere rather than to tune which task it names.
 *
 * @param {object[]} diary - Diary events, oldest first.
 * @param {Map<string, string>} held - Task id to holder.
 * @param {Set<string>} done - Finished task ids.
 * @param {string} agent - The member being told.
 * @param {string[]} refused - Task ids this member has already been refused.
 * @returns {string} The task to name, or '' when there is nothing to say.
 */
function pickFor(diary, held, done, agent, refused) {
  const hint = process.env.CLAUDE_PLUGIN_OPTION_PICK_ORDER
  const free = freeTasks(diary, held, done)
  if (free.length === 0) {
    return ''
  }
  if (hint !== 'dealt') {
    return free[0]
  }
  // Only if dropping the refused ids leaves something: a member with nothing left
  // to be dealt is better told the free list than told nothing.
  const mine = free.filter((id) => !refused.includes(id))
  const deal = mine.length > 0 ? mine : free
  return deal[seat(agent, deal.length)]
}

/** The member's offset into the free list: its roster position, else a stable hash. */
function seat(agent, size) {
  const roster = (process.env.CLAUDE_PLUGIN_OPTION_ROSTER ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  const position = roster.indexOf(agent)
  if (position >= 0) {
    return position % size
  }
  let hash = 0
  for (const char of agent) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  }
  return hash % size
}

/**
 * The one pass both questions are answered from.
 *
 * A release clears the task whoever issued it, matching the rule: `no-double-claim`
 * asks who holds the id and does not ask whose release freed it.
 */
function replay(diary) {
  const held = new Map()
  const done = new Set()
  for (const event of diary) {
    const taskId = event.kind === 'response' ? event.input?.taskId : undefined
    if (!taskId) {
      continue
    }
    if (event.tool === 'release') {
      held.delete(taskId)
      done.delete(taskId)
    }
    if (event.tool !== 'TaskUpdate') {
      continue
    }
    if (event.input.status === 'in_progress') {
      held.set(taskId, event.agent)
      done.delete(taskId)
    }
    if (event.input.status === 'completed') {
      held.delete(taskId)
      done.add(taskId)
    }
  }
  return { held, done }
}

/**
 * The task table as one line a member can act on, from its own point of view.
 *
 * A rule statement can say "take an unclaimed task" but not which ones those are, and
 * a member that has to guess guesses wrong: of the first 67 claim refusals, 23 were a
 * repeat guess after an earlier refusal and 13 were a claim on a task a teammate had
 * already finished. Both are answered by naming the three states outright.
 *
 * **Every claimed and every finished task is named, so "anything not listed" is true.**
 * That sentence is the only part a member acts on directly, and it is a lie unless the
 * done tasks are listed with the held ones — a finished task is not held, and claiming
 * it is refused.
 *
 * The agent's own claims are called out as its own, because "you hold it" is the only
 * phrasing that makes a refusal on a task it already has recoverable.
 *
 * @param {object[]} diary - Diary events, oldest first.
 * @param {string} agent - The agent being told.
 * @param {string[]} [refused] - Task ids this member has already been refused, which
 *   the `dealt` pick order drops from what it offers. Omitted by callers that do not
 *   read the ledger; the hint is still correct without it, only less informed.
 * @returns {string} A sentence naming the state of every task touched, or '' at the
 *   start of a run, when nothing has been touched and there is nothing to say.
 */
export function heldNow(diary, agent, refused = []) {
  const { held, done } = replay(diary)
  if (held.size === 0 && done.size === 0) {
    return ''
  }
  // Listed in task order rather than claim order: the reader is scanning for an id,
  // not for a history, and three unsorted lists are three things to re-read.
  const claimed = [...held].sort(byTask)
  const mine = claimed.filter(([, holder]) => holder === agent).map(([task]) => task)
  const theirs = claimed.filter(([, holder]) => holder !== agent).map(([task, holder]) => `${task} (${holder})`)
  const hint = process.env.CLAUDE_PLUGIN_OPTION_PICK_ORDER
  const pick = hint === 'on' || hint === 'dealt' ? pickFor(diary, held, done, agent, refused) : ''
  // "Yours" rather than "the lowest-numbered", because under `dealt` it is neither:
  // naming it as a shared ordering invites the member to recompute it and land back
  // on the id every teammate was given.
  const phrasing = hint === 'dealt' ? `Take ${pick}, which is yours to take.` : `Take the lowest-numbered free task, which is ${pick}.`
  return [
    theirs.length > 0 ? `Held right now: ${theirs.join(', ')}.` : '',
    mine.length > 0 ? ` You hold ${mine.join(', ')}.` : '',
    done.size > 0 ? ` Already finished: ${[...done].sort(byId).join(', ')}.` : '',
    ' Anything not listed is free to claim.',
    pick ? ` ${phrasing}` : '',
  ]
    .join('')
    .trimStart()
}
