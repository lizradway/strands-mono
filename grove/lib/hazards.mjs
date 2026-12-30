/**
 * The coordination hazards a group diary contains, read off what the team did.
 *
 * One definition, two readers: the `score.mjs` CLI for a single run, and the A/B
 * runner that needs the same counts per trial. A hazard counted one way here and
 * another way there would make the two disagree about the same diary.
 *
 * Every count is something `rules/prelude` is meant to remove, so a checked arm
 * scoring above zero on any of them is a rule that did not fire.
 */

/**
 * Replays a diary and counts what went wrong.
 *
 * Claims are tracked twice over, because the two questions differ: `claims` holds
 * the task's standing claimant, which is what makes a second claimant a double
 * claim, while `openAt` holds what each agent is *currently* holding, which is what
 * makes a completion an orphan.
 *
 * **A release reopens the task in both, and a completion in only one.** Releasing is
 * how a team hands work over, so the teammate who picks it up afterwards is not a
 * second claimant — counting it as one charged an arm for the handoff the rules
 * exist to permit, which is the opposite of the measurement. Completing does not
 * reopen anything: a finished task re-claimed is a double claim, and
 * `no-double-claim` refuses it.
 *
 * @param {object[]} diary - Diary events, in the order they were recorded.
 * @returns {object} Hazard counts, the detail behind each, and per-agent call counts.
 */
export function hazards(diary) {
  const claims = new Map() // task id -> standing claimant, cleared by a release
  const everClaimed = new Set() // every task the team took up, releases included
  const doubleClaims = []
  const orphanCompletions = []
  const openAt = new Map() // agent -> set of task ids it currently holds
  const unclaimedEdits = []
  const writers = new Map() // file path -> set of agents
  const calls = new Map()

  for (const event of diary) {
    if (event.kind !== 'response') {
      continue
    }
    calls.set(event.agent, (calls.get(event.agent) ?? 0) + 1)
    const held = openAt.get(event.agent) ?? new Set()
    openAt.set(event.agent, held)

    if (event.tool === 'TaskUpdate') {
      const task = event.input?.taskId
      if (!task) {
        continue
      }
      if (event.input.status === 'in_progress') {
        if (claims.has(task) && claims.get(task) !== event.agent) {
          doubleClaims.push({ task, first: claims.get(task), second: event.agent })
        }
        claims.set(task, claims.get(task) ?? event.agent)
        everClaimed.add(task)
        held.add(task)
      }
      if (event.input.status === 'completed') {
        if (!held.has(task)) {
          orphanCompletions.push({ task, by: event.agent, claimedBy: claims.get(task) ?? null })
        }
        for (const agentHeld of openAt.values()) {
          agentHeld.delete(task)
        }
      }
      continue
    }

    if (event.tool === 'release') {
      const task = event.input?.taskId
      claims.delete(task)
      for (const agentHeld of openAt.values()) {
        agentHeld.delete(task)
      }
      continue
    }

    if (event.tool === 'Write' || event.tool === 'Edit') {
      const path = event.input?.file_path
      if (held.size === 0) {
        unclaimedEdits.push({ by: event.agent, path })
      }
      if (path) {
        writers.set(path, (writers.get(path) ?? new Set()).add(event.agent))
      }
    }
  }

  const collisions = [...writers].filter(([, agents]) => agents.size > 1)
  const stuck = [...openAt].flatMap(([agent, held]) => [...held].map((task) => ({ task, agent })))

  return {
    agents: [...calls.keys()].sort(),
    callsByAgent: Object.fromEntries([...calls].sort()),
    tasksClaimed: everClaimed.size,
    counts: {
      doubleClaims: doubleClaims.length,
      orphanCompletions: orphanCompletions.length,
      unclaimedEdits: unclaimedEdits.length,
      fileCollisions: collisions.length,
      stuckClaims: stuck.length,
    },
    detail: {
      doubleClaims,
      orphanCompletions,
      unclaimedEdits,
      fileCollisions: collisions.map(([path, agents]) => ({ path, agents: [...agents] })),
      stuckClaims: stuck,
    },
  }
}
