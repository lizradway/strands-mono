/**
 * The handoff between the two hooks for a note that rides a permitted call.
 *
 * Advice is decided *before* the act, because that is the only point at
 * which the act has not happened yet: a rule reading "notify before refunding"
 * evaluated after the refund would read the refund as its own precondition. But
 * the note has to be delivered *after*, because the channel that attaches text
 * to a call the host allowed is `PostToolUse`. So the decision and the delivery
 * are in different processes, and this is what they pass between them.
 *
 * Keyed on the call rather than on a tool-use id: `PreToolUse` and `PostToolUse`
 * see the same agent, tool, and arguments, which is enough to pair them, and the
 * key is derived identically on both sides from the same canonicalized input.
 *
 * Notes expire. A call the host refuses after the gate allowed it leaves a note
 * nobody drains, and an identical call minutes later must not inherit it.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataRoot } from '../../../lib/diary.mjs'

/** How long a stashed note stays deliverable. */
const TTL_MS = 60_000

/** Where one call's note lives, derived the same way in both hooks. */
function notePath(projectDir, agent, toolName, input) {
  const key = createHash('sha256')
    .update(JSON.stringify([projectDir, agent, toolName, input]))
    .digest('hex')
    .slice(0, 16)
  return join(dataRoot(), 'advice', `${key}.json`)
}

/**
 * Leaves a note for the call about to run.
 *
 * @param {string} projectDir - The project root.
 * @param {{agent: string, tool: string, input: object}} call - The call the note is about.
 * @param {string} note - The text the model reads once the call has run.
 * @returns {void}
 */
export function stash(projectDir, call, note) {
  const path = notePath(projectDir, call.agent, call.tool, call.input)
  mkdirSync(join(dataRoot(), 'advice'), { recursive: true })
  writeFileSync(path, JSON.stringify({ note, at: Date.now() }))
}

/**
 * Takes the note left for this call, if there is a current one.
 *
 * Removing it is part of taking it: a note is delivered once, to the call it was
 * computed for, and a repeat of that call gets whatever the gate decides about
 * the repeat.
 *
 * @param {string} projectDir - The project root.
 * @param {{agent: string, tool: string, input: object}} call - The call that just ran.
 * @returns {string|undefined} The note, or `undefined` when there is none to deliver.
 */
export function drain(projectDir, call) {
  const path = notePath(projectDir, call.agent, call.tool, call.input)
  let stashed
  try {
    stashed = JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    return undefined
  }
  rmSync(path, { force: true })
  return Date.now() - stashed.at <= TTL_MS ? stashed.note : undefined
}
