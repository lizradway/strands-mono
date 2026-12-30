/**
 * The group diary: the team's shared, append-only record of what each member
 * actually did.
 *
 * A hook runs as a fresh process per tool call, so no decision can rely on an
 * authorizer's in-memory history. The diary is the durable substitute — every
 * decision replays it, so the history a rule reads is the team's, not one
 * process's.
 *
 * Records are appended as single lines under `O_APPEND`, which is atomic on
 * POSIX below the pipe-buffer size, so concurrent teammates can append without
 * a lock. A record that would exceed that size is dropped rather than risk a
 * torn line, and recorded strings are truncated to keep records well under it.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'

/** Longest a single recorded string field may be. */
const MAX_FIELD = 512

/** Longest a whole record line may be, below the POSIX atomic-append guarantee. */
const MAX_RECORD = 3500

/** Where the plugin keeps everything it writes, which the host may redirect. */
export function dataRoot() {
  return process.env.CLAUDE_PLUGIN_DATA ?? join(process.env.HOME ?? '/tmp', '.claude', 'checked-coordination')
}

/**
 * Path to the diary for the project the team is working in.
 *
 * Keyed on the project directory rather than the team: a teammate is its own
 * Claude Code session and does not share the lead's session id, while every
 * member of a team works in the same project. Two teams in one project
 * therefore share a diary.
 *
 * @param {string} projectDir - The project root.
 * @returns {string} Absolute path to the diary file.
 */
export function diaryPath(projectDir) {
  const key = createHash('sha256').update(projectDir).digest('hex').slice(0, 16)
  return join(dataRoot(), 'diary', `${key}.jsonl`)
}

/**
 * Path to the decision ledger for the project the team is working in.
 *
 * Deliberately not the diary, and the separation is load-bearing. Every decision
 * replays the diary, so a denial recorded there would become history a rule could
 * read — and a denied call never happened, which is the one thing the diary
 * promises not to contain. Nothing in the plugin reads this file; it exists
 * because a refusal is otherwise invisible to anything outside the session that
 * saw it, and on a host team the session that saw it is a teammate whose result
 * the harness never gets.
 *
 * @param {string} projectDir - The project root.
 * @returns {string} Absolute path to the ledger file.
 */
export function ledgerPath(projectDir) {
  const key = createHash('sha256').update(projectDir).digest('hex').slice(0, 16)
  return join(dataRoot(), 'ledger', `${key}.jsonl`)
}

/**
 * Appends one event to the diary, stamped with an id that names it.
 *
 * The id exists so one act can be cited by something written later — a finding's
 * `evidence`, which has to resolve to an act its author performed. Derived from
 * the record rather than minted, so the same act hashes the same way whoever
 * recomputes it and nothing has to hold a counter.
 *
 * @param {string} path - The diary file.
 * @param {{kind: string, tool: string, agent: string, input: object, toolUseId?: string}} event - The event to record.
 * @returns {void}
 */
export function append(path, event) {
  const stamped = { ...event, ts: Math.floor(Date.now() / 1000), input: truncate(event.input) }
  const id = createHash('sha256').update(JSON.stringify(stamped)).digest('hex').slice(0, 8)
  const record = JSON.stringify({ ...stamped, id })
  if (record.length > MAX_RECORD) {
    return
  }
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, `${record}\n`)
}

/**
 * Every event in the diary, oldest first.
 *
 * A line that does not parse is skipped: a torn or partially written line must
 * not take down the decision that is reading past it.
 *
 * @param {string} path - The diary file.
 * @returns {{kind: string, tool: string, agent: string, input: object, ts: number}[]} The recorded events.
 */
export function read(path) {
  let text
  try {
    text = readFileSync(path, 'utf-8')
  } catch {
    return []
  }
  return text
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })
}

/** Caps every string in a flat input object, so one long argument cannot tear a record. */
function truncate(input) {
  return Object.fromEntries(
    Object.entries(input ?? {}).map(([key, value]) => [
      key,
      typeof value === 'string' ? value.slice(0, MAX_FIELD) : value,
    ])
  )
}
