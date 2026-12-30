/**
 * The board: what a teammate records about something it found out, and which
 * peer is shown it.
 *
 * Most of what a team learns is not a rule. *"The suite reads the base rate from
 * here"*, *"this file is append-only in practice"* — nothing can check whether
 * those are true, and nothing here tries. **Who said it, about what, and citing
 * which act is checkable**, so a finding is an ordinary tool call whose prose
 * sits in a field the action schema does not declare (`prose` in `catalog.mjs`).
 *
 * Two gates, and both are about the envelope rather than the claim:
 *
 * - **The subject has to resolve.** A finding about "the AAC decoder" and one
 *   about "audio" are two records nobody can line up, and the diary's whole
 *   promise is one thing with one name (`names.mjs`). An unresolved subject is
 *   therefore denied rather than recorded — recording it would put a name in the
 *   history that matches nothing, forever.
 * - **The evidence has to be the author's own act.** An assertion with nothing
 *   behind it costs a reader a turn to find out there was nothing behind it.
 *
 * The author is stamped by the gate from the payload and never read from the
 * call, which is the same law `approve` rests on: `agent` is not a field the
 * model may fill. So a finding cannot be signed with a teammate's name.
 *
 * **Nothing here binds anyone.** A finding refuses no call, and that is what
 * keeps it cheap: there is no corroboration threshold, no promotion, and no
 * acknowledgement step, because influence is the whole of the authority it
 * carries. A member that ignores one is not in breach of anything.
 *
 * Delivery is a mailbox the receiver reads, never a channel the sender writes
 * into. A brief says what is waiting and whom it is from; the prose arrives when
 * the reader's own work reaches the subject. No member writes into another's
 * context, which is the line this stays on the right side of.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { dataRoot } from './diary.mjs'

/** The verb a finding is recorded with. */
export const FINDING = 'record_finding'

/** Most citable acts a refusal names back, newest first. */
const CITED = 8

/** Most findings one brief lists; the rest are counted. */
const INDEX_LIMIT = 12

/**
 * Which namespace a subject resolves in, or `''` when it resolves in neither.
 *
 * Two namespaces, because those are the two kinds of thing this team's rules are
 * written about: a file in the project, and a task id on the shared list. A file
 * resolves if it is there now *or* if the diary says a teammate touched it, so a
 * finding about something since moved or deleted is still recordable.
 *
 * Which one it is decides the rule the finding compiles to, since the field a
 * condition reads is declared on some actions and not others (`mine`).
 *
 * A path outside the project does not resolve. Canonicalization leaves such a
 * path absolute because there is no relative spelling two teammates would both
 * derive, and a subject nobody else can name is a subject no peer can be matched
 * against.
 */
function namespaceOf(subject, projectDir, diary) {
  if (!subject || isAbsolute(subject)) {
    return ''
  }
  if (existsSync(join(projectDir, subject))) {
    return 'path'
  }
  const named = diary.find(
    (event) => event.input?.file_path === subject || event.input?.target === subject || event.input?.taskId === subject
  )
  if (!named) {
    return ''
  }
  return named.input?.taskId === subject ? 'task' : 'path'
}

/**
 * Every handle the author could cite, newest first.
 *
 * Four forms, all compared by equality: the id the diary stamped on the event, a
 * file the author wrote, a command it ran, and a task it claimed or closed. The
 * id is the precise form; the other three are the ones an agent can remember
 * having done without being told, which is why a refusal lists those back and
 * not ids — an agent handed a list of hashes copies one in and has cited nothing
 * it knows anything about.
 */
function citable(diary, agent) {
  const mine = diary.filter((event) => event.kind === 'response' && event.agent === agent).reverse()
  const readable = mine.flatMap((event) => [event.input?.file_path, event.input?.command, event.input?.taskId])
  return {
    accepted: [...mine.map((event) => event.id), ...readable].filter(Boolean),
    readable: [...new Set(readable.filter(Boolean))].slice(0, CITED),
  }
}

/**
 * Whether a finding may be recorded at all, and why not when it may not.
 *
 * @param {object} fields - The canonicalized call input.
 * @param {string} agent - The author, as the gate stamped it.
 * @param {string} projectDir - The project root.
 * @param {ReturnType<import('./diary.mjs').read>} diary - The group diary.
 * @returns {string} The reason to refuse, or `''` to record it.
 */
export function admit(fields, agent, projectDir, diary) {
  const subject = fields?.subject ?? ''
  if (!namespaceOf(subject, projectDir, diary)) {
    return (
      `a finding's subject has to name something this team already has a name for — a file in this project or a ` +
      `task id on the shared list — and "${subject}" is neither, so it was not recorded. Two findings about one ` +
      'thing under two names cannot be lined up by anything, which is why this is refused rather than kept. Name ' +
      'the file or the task you mean and record it again.'
    )
  }
  const evidence = fields?.evidence ?? ''
  const { accepted, readable } = citable(diary, agent)
  if (!accepted.includes(evidence)) {
    return (
      `a finding has to cite one of your own acts as evidence, and "${evidence}" is not one of them, so it was ` +
      'not recorded. Cite a file you wrote, a command you ran, or a task you claimed' +
      `${readable.length > 0 ? `: ${readable.map((handle) => `"${handle}"`).join(', ')}` : ' — and you have made none yet'}.`
    )
  }
  return ''
}

/**
 * Every finding on the board a member did not write itself.
 *
 * @param {ReturnType<import('./diary.mjs').read>} diary - The group diary.
 * @param {string} [me] - The member reading; omitted when the whole board is wanted.
 * @returns {{id: string, by: string, subject: string, claim: string, body: string, ts: number}[]} Findings, oldest first.
 */
export function board(diary, me) {
  return diary
    .filter((event) => event.kind === 'response' && event.tool === FINDING && event.agent !== me)
    .map((event) => ({
      id: event.id,
      by: event.agent,
      subject: event.input?.subject ?? '',
      claim: event.input?.claim ?? '',
      body: event.input?.body ?? '',
      ts: event.ts,
    }))
}

/**
 * What is waiting, from whom, about what — and deliberately not the prose.
 *
 * A brief fires once for a teammate, before it has done anything, so there is
 * nothing yet to match a finding against: every member's history is empty and
 * every member's task list is the same list. Rendering every body at that moment
 * would be the failure the pick-order arms already measured — a brief that tells
 * everyone the same thing it could have told nobody. So the brief is an index,
 * and the body arrives when the reader's own work reaches the subject.
 *
 * @param {{by: string, subject: string, claim: string}[]} findings - The board, as `board` returns it.
 * @returns {string[]} Brief lines, or an empty array when the board is empty.
 */
export function index(findings) {
  if (findings.length === 0) {
    return []
  }
  const listed = findings
    .slice(-INDEX_LIMIT)
    .map((finding) => `- \`${finding.subject}\` — ${finding.by}: ${finding.claim}`)
  return [
    '',
    '## What your teammates have found',
    'Each line is a teammate telling you something it found out, not a rule. None of it is enforced and none of it ' +
      'binds you. You get the whole of one when your own work reaches what it is about.',
    ...listed,
    ...(findings.length > listed.length ? [`- …and ${findings.length - listed.length} earlier`] : []),
  ]
}

/**
 * Which acts a subject can be reached through, by the namespace it resolved in.
 *
 * A subject is a path or a task id and never both, which is what lets one finding
 * compile to one policy: the field a condition reads has to be declared on every
 * action the policy names, and `file_path` and `taskId` are declared on disjoint
 * sets of them.
 *
 * Both sets are the acts that *take up or change* the subject. A finding is for
 * whoever is about to do the work, so an act naming the same subject on somebody
 * else's behalf — `approve`, `assign` — is deliberately not a contact.
 *
 * `claim` and `complete` are absent from the task set because `acts` replaces
 * them with the `TaskUpdate` they stand for before anything is decided.
 */
const REACHED_BY = {
  path: { field: 'file_path', actions: ['Write', 'Edit'] },
  task: { field: 'taskId', actions: ['TaskUpdate', 'accept', 'plan', 'release'] },
}

/** A string as a Cedar annotation value: one line, with the quotes escaped. */
function quoted(text) {
  return String(text).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll(/\s*\n\s*/g, ' ')
}

/**
 * One finding as the advisory rule that delivers it.
 *
 * **This is the whole of the mining step, and it is substitution rather than
 * inference.** The subject becomes the condition — it is already canonical, which
 * is what the subject gate is for — and the claim and the body become the
 * `@statement`, verbatim. Nothing reads the prose: an annotation is not a
 * condition, so the engine carries the text without ever deciding on it, exactly
 * as it carries a hand-written rule's statement.
 *
 * `@scope("agent")` so the policy can exclude the author by name: in team scope
 * every decision is made under one shared principal, and `principal` would not
 * be the member reading.
 *
 * What a generated rule buys over matching the subject by hand is everything the
 * condition could say and a string comparison cannot — a window, an act, a
 * principal. A finding that applies only after the suite has run is a temporal
 * clause here and is inexpressible in the matcher this replaces.
 *
 * @param {{id: string, by: string, subject: string, claim: string, body: string}} finding - One board entry.
 * @param {'path'|'task'} namespace - Which namespace the subject resolved in.
 * @returns {string} The rule source.
 */
export function mine(finding, namespace) {
  const { field, actions } = REACHED_BY[namespace]
  const statement =
    `${finding.by} found this about ${finding.subject}: ${finding.claim}` +
    `${finding.body ? ` — ${finding.body}` : ''}. A teammate’s finding, not a rule: nothing checked whether it is ` +
    'true, and nothing requires you to act on it.'
  return [
    `@id("${FINDING}:${finding.id}")`,
    `@statement("${quoted(statement)}")`,
    '@scope("agent")',
    '@status("advice")',
    `forbid(principal, action in [${actions.map((action) => `Action::"${action}"`).join(', ')}], resource)`,
    `when { context.input.${field} == "${quoted(finding.subject)}" }`,
    // The author already knows: a finding handed back to whoever recorded it is
    // the one delivery that is certainly worth nothing.
    `unless { principal == User::"${quoted(finding.by)}" };`,
    '',
  ].join('\n')
}

/** Whether a rule id names a mined finding rather than a hand-written rule. */
export function isFinding(id) {
  return String(id).startsWith(`${FINDING}:`)
}

/**
 * The board as a rule directory the engine can load, or `''` when it is empty.
 *
 * Written to disk rather than passed in memory because that is what makes the
 * mined half *the same kind of thing* as the hand-written half: it is loaded by
 * `loadRules`, validated against the same schema, decided by the same
 * authorizers, and — the part that cannot be faked — it invalidates a resident
 * engine through the same rule-file mtime check that an edited rule does.
 *
 * One file per finding, named by the event id, so a finding recorded during a
 * run is a new file rather than a rewritten one and an engine already holding
 * the others recompiles exactly once.
 *
 * A finding whose subject no longer resolves is skipped rather than compiled
 * against nothing: the subject gate ran when it was recorded, and a file deleted
 * since does not retroactively make the record malformed.
 *
 * @param {string} projectDir - The project root.
 * @param {ReturnType<import('./diary.mjs').read>} diary - The group diary.
 * @returns {string} The directory, or `''` when the board has nothing to compile.
 */
export function ruleDir(projectDir, diary) {
  const findings = board(diary)
  if (findings.length === 0) {
    return ''
  }
  const directory = join(dataRoot(), 'findings', createHash('sha256').update(projectDir).digest('hex').slice(0, 16))
  mkdirSync(directory, { recursive: true })
  for (const finding of findings) {
    const namespace = namespaceOf(finding.subject, projectDir, diary)
    const file = join(directory, `${finding.id}.dw`)
    if (!namespace || existsSync(file)) {
      continue
    }
    writeFileSync(file, mine(finding, namespace))
  }
  // Empty when every finding on the board was skipped: an empty directory passed
  // to the engine is a rule set that compiles to nothing, and the engine keys its
  // cache on the directory list, so naming one costs a recompile for no rules.
  return readdirSync(directory).some((name) => name.endsWith('.dw')) ? directory : ''
}
