/**
 * The acts one tool call performs, as the rules are written about them.
 *
 * A rule names a resource through the field the tool declares, so a rule about
 * `file_path` is blind to a shell command that writes the same file — which is
 * the one evasion `canonical` cannot close, because the path is inside a command
 * string and matching is equality. The gate closes it by lowering a command to
 * the writes it performs, and deciding each one as a `Write`. A rule written
 * about `Write` then governs `Bash` with no change to the rule.
 *
 * **Over-approximate on purpose.** Shell is not parseable by pattern, so this
 * reads paths it should not and misses forms it does not know. An extra path
 * costs a denial against a file that was not touched; a missed path costs an
 * ungoverned write. Only the first is recoverable, so every ambiguity resolves
 * toward more acts.
 *
 * **Decisions only, never records.** The same over-approximation that is safe in
 * the deny direction is unsafe in the grant direction: a write this invents, if
 * recorded, would satisfy some later rule's `unless` and license an act nobody
 * performed. The diary records what the host observed; this says only what to
 * ask about.
 */
import { canonical } from './names.mjs'

/**
 * Shell forms that name a file the command writes, as the capture that holds it.
 *
 * Each pattern is anchored on the operator or the utility rather than on the
 * path, because the path is the unconstrained part.
 */
const WRITES = [
  /(?:^|[|;&])\s*(?:[^|;&]*\s)?>>?\s*([^\s|;&<>]+)/g, // a redirect, appending or truncating
  /\btee\s+(?:-\S+\s+)*([^\s|;&<>]+)/g, // tee, which writes its argument and passes the stream on
  /\b(?:mv|cp|install)\s+(?:-\S+\s+)*\S+\s+([^\s|;&<>]+)/g, // the destination of a move or copy
  /\bsed\s+(?:-\S+\s+)*-\S*i\S*\s+(?:-\S+\s+)*\S+\s+([^\s|;&<>]+)/g, // sed editing in place
  /\b(?:rm|truncate|shred)\s+(?:-\S+\s+)*([^\s|;&<>]+)/g, // removing or emptying it is writing it
  /\bdd\s+[^|;&]*\bof=([^\s|;&<>]+)/g, // dd's output file
  /\b(?:python3?|node|ruby)\s+\S+\s*>\s*([^\s|;&<>]+)/g, // a script whose output is redirected
]

/** The plugin's own claim verbs, as the status the host's task act would carry. */
const CLAIM_VERBS = { claim: 'in_progress', complete: 'completed' }

/**
 * The plugin's claim verb as the `TaskUpdate` it stands for, if it is one.
 *
 * The layer mints `claim` and `complete` because the host does not reliably hand
 * a teammate its task tools: across ten host-team trials every teammate received
 * the plugin's MCP verbs and only two received `TaskUpdate`, so a rule keyed on
 * `TaskUpdate` alone has no satisfiable route from a teammate's side and denies
 * honest work. Both routes lower to one act, so the rules, the brief, the
 * task construct, and the scorer go on reading a single shape and no rule changed.
 *
 * **Safe to record, unlike the shell lowering.** This is an exact restatement of
 * a call the host did make, not a guess about what a command might touch, so the
 * objection in this file's header does not apply to it.
 *
 * `owner` is empty because claiming is not assignment: the status is the claim,
 * and the actor is stamped from authenticated identity rather than named here.
 *
 * @param {string} toolName - The tool the host ran or is about to run.
 * @param {object} fields - Its canonicalized input.
 * @returns {[string, object]|undefined} The act it stands for, or nothing.
 */
export function taskAct(toolName, fields) {
  const status = CLAIM_VERBS[toolName]
  return status ? ['TaskUpdate', { taskId: fields?.taskId ?? '', status, owner: '' }] : undefined
}

/**
 * Every act a call performs, as `[tool, input]` pairs for the engine to decide.
 *
 * The call itself is always first, so a rule written about the tool's own fields
 * still applies; lowered writes follow.
 *
 * A claim verb is the exception: it is replaced rather than accompanied, because
 * it exists only to stand in for the host's task act and no rule names it.
 *
 * @param {string} toolName - The tool the host is about to run.
 * @param {object} fields - Its canonicalized input.
 * @param {string} projectDir - The project root paths are named relative to.
 * @returns {Array<[string, object]>} The call, then one `Write` per path it reaches.
 */
export function acts(toolName, fields, projectDir) {
  const task = taskAct(toolName, fields)
  if (task) {
    return [task]
  }
  if (toolName !== 'Bash' || typeof fields?.command !== 'string') {
    return [[toolName, fields]]
  }
  return [
    [toolName, fields],
    ...pathsWritten(fields.command).map((path) => ['Write', canonical({ ...fields, file_path: path }, projectDir)]),
  ]
}

/** Every path the command appears to write, deduplicated and in command order. */
function pathsWritten(command) {
  const found = WRITES.flatMap((pattern) => [...command.matchAll(pattern)].map((match) => match[1]))
  return [...new Set(found.filter((path) => path && !path.startsWith('-')))]
}
