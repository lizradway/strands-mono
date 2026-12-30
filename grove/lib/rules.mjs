/**
 * Loading and partitioning the coordination rules.
 *
 * A rule is a `.dw` file: `@`-annotations followed by one Dogwood policy. The
 * annotations carry what the policy itself cannot — the plain-language statement
 * shown to the model, and the principal scope the rule is decided under.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Rules decided under one shared team principal, so a rule can see a teammate's past action. */
export const TEAM = 'team'

/** Rules decided under the acting agent's own principal, so a rule sees only that agent's past. */
export const AGENT = 'agent'

/**
 * Rules compiled against the unpinned event schema, where a match sees the whole
 * trace and names the principal it means.
 *
 * The only scope in which a rule can require that someone *other than the actor*
 * acted, which is what makes consent a rule rather than a convention.
 */
export const OPEN = 'open'

/** Every scope a rule may declare, in the order a decision compiles them. */
export const SCOPES = [TEAM, AGENT, OPEN]

/** A rule that is enforced: its denial blocks the call. */
export const ACTIVE = 'active'

/**
 * Advice: an ordinary `forbid` whose verdict is discarded.
 *
 * The rule is the same rule — same shape, same schema, same `validate()`. Only
 * which authorizer it compiles into differs, so the call it would deny runs and
 * comes back carrying its `@statement`. Drop the annotation and the same lines
 * block instead.
 */
export const ADVICE = 'advice'

/** Every status a rule may declare. */
export const STATUSES = [ACTIVE, ADVICE]

/** A permit the rules compose over, so every rule can only ever restrict. */
export const BASE_PERMIT = 'permit(principal, action, resource);'

/**
 * The event schema a scope compiles under, or `undefined` for Dogwood's pinned
 * default.
 *
 * It belongs beside the scope constants rather than in the engine, because the
 * authoring gate has to compile a draft under the same schema the decision will:
 * an `open`-scope rule naming `callerPrincipal` does not type-check under the
 * pinned default, and would be rejected as malformed rather than stored.
 *
 * @param {string} scope - The rule's declared scope.
 * @returns {string|undefined} The event schema source, when the scope needs one.
 */
export function eventSchemaFor(scope) {
  return scope === OPEN ? readFileSync(new URL('../schemas/unpinned.dwschema', import.meta.url), 'utf-8') : undefined
}

/**
 * Every rule in one or more directories of `.dw` files.
 *
 * Several directories compose because the rule set is forbid-only: their union
 * denies the union of what each denies, whatever the order. That is what makes
 * an A/B arm a choice of directories rather than a build of its own.
 *
 * Load order — directory order, then file name — is load-bearing: a denial is
 * attributed by the index the engine reports into this list.
 *
 * @param {string|string[]} directories - Directories, or one comma-separated list of them.
 * @returns {{id: string, statement: string, scope: string, policy: string, actions: string[]}[]} The loaded rules.
 */
export function loadRules(directories) {
  return directoriesOf(directories).flatMap((directory) =>
    readdirSync(directory)
      .filter((name) => name.endsWith('.dw'))
      .sort()
      .map((name) => parseRule(readFileSync(join(directory, name), 'utf-8'), name))
  )
}

/**
 * One rule-directory setting as the list of directories it names.
 *
 * @param {string|string[]} directories - Directories, or one comma-separated list of them.
 * @returns {string[]} The directories, in load order.
 */
export function directoriesOf(directories) {
  const each = Array.isArray(directories) ? directories : String(directories).split(',')
  return each.map((directory) => directory.trim()).filter(Boolean)
}

/**
 * Splits rules by the principal scope they are decided under.
 *
 * @param {ReturnType<typeof loadRules>} rules - The rules to split.
 * @returns {Map<string, ReturnType<typeof loadRules>>} Rules keyed by scope.
 */
export function byScope(rules) {
  const scopes = new Map(SCOPES.map((scope) => [scope, []]))
  for (const rule of rules) {
    scopes.get(rule.scope)?.push(rule)
  }
  return scopes
}

/** One rule's annotations plus its policy text. */
function parseRule(source, fileName) {
  const annotations = new Map(
    [...source.matchAll(/^@(\w+)\("((?:[^"\\]|\\.)*)"\)\s*$/gm)].map((match) => [match[1], match[2].replaceAll('\\"', '"')])
  )
  const policy = source
    .split('\n')
    .filter((line) => !/^@\w+\(/.test(line))
    .join('\n')
    .trim()
  const scope = annotations.get('scope') ?? AGENT
  if (!SCOPES.includes(scope)) {
    throw new Error(`${fileName}: @scope must be one of ${SCOPES.join(', ')}, got "${scope}"`)
  }
  const status = annotations.get('status') ?? ACTIVE
  if (!STATUSES.includes(status)) {
    throw new Error(`${fileName}: @status must be one of ${STATUSES.join(', ')}, got "${status}"`)
  }
  return {
    id: annotations.get('id') ?? fileName.replace(/\.dw$/, ''),
    statement: annotations.get('statement') ?? '(no statement)',
    scope,
    status,
    policy,
    // The tools the policy *decides over*, read from its head only: an action id
    // inside a `when`/`unless` names a past event, not the call being decided.
    actions: [...policy.split(/\b(?:when|unless)\b/)[0].matchAll(/Action::"(\w+)"/g)].map((match) => match[1]),

    // The tools whose past the policy reads, and how far back it looks. A
    // decision has to replay only these, over only this window: no other
    // recorded event can change the verdict.
    observes: [...policy.matchAll(/Action::"(\w+)"::/g)].map((match) => match[1]),
    window: longestWindow(policy),
  }
}

/** Seconds covered by the policy's widest `within` window, or 0 when it reads no past. */
function longestWindow(policy) {
  const units = { s: 1, m: 60, h: 3600, d: 86_400 }
  const windows = [...policy.matchAll(/within\s+(\d+)([smhd])\b/g)].map(
    (match) => Number(match[1]) * units[match[2]]
  )
  return windows.length > 0 ? Math.max(...windows) : 0
}
