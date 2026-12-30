#!/usr/bin/env node
/**
 * Turns a correction into an enforced rule: takes a drafted policy, type-checks
 * it against the live tool catalog beside the rules already loaded, and writes it
 * where the next decision will compile it.
 *
 * The drafting model here is the session's own — the `/teach` command hands this
 * script what the agent wrote — so the plugin makes no model call of its own. The
 * gate is the same one the construct uses: a rule that does not type-check is
 * never stored active, and a second failure is parked in quarantine for a human
 * rather than retried forever.
 *
 * Usage:
 *   node scripts/teach.mjs --statement "<sentence the model reads on denial>" \
 *     --scope agent|team|open [--status active|advice] [--id <slug>] \
 *     [--instruction "<original correction>"] [--by <who taught it>] \
 *     [--agent <who drafted it>] [--quarantine] < policy.dw
 *
 * Exit codes: 0 stored or quarantined, 2 rejected with errors to retry from,
 * 1 unusable arguments.
 */
import { validate } from '@aws/dogwood-wasm'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cachedText } from '../../lib/cache.mjs'
import { TOOL_SPECS, actionSchema } from '../../lib/catalog.mjs'
import { ACTIVE, ADVICE, BASE_PERMIT, SCOPES, STATUSES, directoriesOf, eventSchemaFor, loadRules } from '../../lib/rules.mjs'
import { loweredHeads, principalUnderTeam } from '../../lib/matchers.mjs'
import { STATIC, describe, obstructions } from '../../lib/obstruction.mjs'
import { rulesDir } from './lib/host.mjs'
import { roster } from '../../lib/roster.mjs'

const options = parseArgs(process.argv.slice(2))
const policy = readFileSync(typeof options.policy === 'string' ? options.policy : 0, 'utf-8').trim()
// A taught rule is checked against every loaded set but stored in the first, so
// a session that enables several sets does not have to say which one owns a correction.
const loadedFrom = rulesDir()
const directory = directoriesOf(loadedFrom)[0]
const id = options.id || slug(options.statement)

if (!options.statement || !policy) {
  fail('--statement and a policy on stdin are both required')
}
if (!SCOPES.includes(options.scope)) {
  fail(`--scope must be one of ${SCOPES.map((scope) => `"${scope}"`).join(', ')}, got "${options.scope ?? ''}"`)
}
// A correction is enforced unless it is taught as advice. Defaulting the
// other way would let a rule the user meant as a rule be quietly unenforced.
options.status = options.status === true ? '' : (options.status ?? ACTIVE)
if (!STATUSES.includes(options.status)) {
  fail(`--status must be one of ${STATUSES.map((status) => `"${status}"`).join(', ')}, got "${options.status}"`)
}

const existing = directoriesOf(loadedFrom).every(existsSync) ? loadRules(loadedFrom) : []
const errors = problems(policy, id, options.scope, existing)
if (errors.length > 0) {
  report(errors)
  process.exit(options.quarantine ? park(directory, id, assemble(policy, id, options), errors) : 2)
}

mkdirSync(directory, { recursive: true })
const file = join(directory, `${prefix(directory)}-${id}.dw`)
writeFileSync(file, assemble(policy, id, options))
const tier =
  options.status === ADVICE
    ? 'advice: a call that breaks it runs, and comes back carrying the statement'
    : 'enforced: a call that breaks it is blocked before it runs'
console.log(`stored ${id} (${options.scope} scope, ${options.status}) in ${file}`)
console.log(`${tier.charAt(0).toUpperCase()}${tier.slice(1)}.`)
console.log('The next tool call compiles it — no restart, and no other rule changes.')

// Reported rather than rejected: a quorum the roster is too small to reach is
// wrong about today's configuration, not about the rule.
const unreachable = obstructed(id, policy, existing)
if (unreachable.length > 0) {
  console.log(`\nwarning: ${unreachable.length} obstruction(s) under the current roster`)
  console.log(describe(unreachable))
}

/**
 * Everything wrong with the draft, in the order a retry should address it.
 *
 * The last check is the real gate: the policy is validated *composed with the
 * rules already in its scope*, because that is the set a decision compiles, and
 * a rule that only type-checks alone is not a rule that can be enforced.
 */
function problems(source, ruleId, scope, rules) {
  const found = []
  if (rules.some((rule) => rule.id === ruleId)) {
    found.push(`a rule with id "${ruleId}" already exists — choose another --id, or supersede the old one by hand`)
  }
  if (/^\s*permit\b/m.test(source)) {
    found.push('a taught rule may only forbid: rules compose over a base permit, so a permit here would widen nothing and mean nothing')
  }
  if (!source.trimEnd().endsWith(';')) {
    found.push('a Dogwood policy ends with a semicolon')
  }
  // A rule deciding over `claim` or `complete` type-checks and never fires: the
  // gate replaces both with the host's task act before any decision. Caught here
  // rather than left to `scripts/check.mjs`, because the draft can still be fixed.
  found.push(...loweredHeads([{ id: ruleId, actions: headActions(source) }]).map((finding) => `${finding.tool} ${finding.message}`))
  // And a condition on `principal` under team scope asks about the group, so the
  // rule denies the act to every member. The fix is the scope, not the policy.
  found.push(...principalUnderTeam([{ id: ruleId, scope, policy: source }]).map((finding) => `${finding.tool} ${finding.message}`))
  if (found.length > 0) {
    return found
  }
  const scoped = [BASE_PERMIT, ...rules.filter((rule) => rule.scope === scope).map((rule) => rule.policy), source]
  const invalid = validate(
    scoped.join('\n\n'),
    cachedText(`${JSON.stringify(TOOL_SPECS)}\n${actionSchema}`, actionSchema),
    eventSchemaFor(scope)
  ).errors.map((error) => error.message)
  if (invalid.length > 0) {
    return invalid
  }
  // A rule that names a group the gate never mints is not a membership test, it
  // is a permanent prohibition — well-formed, so only this check sees it.
  return obstructed(ruleId, source, rules)
    .filter((finding) => finding.kind === STATIC)
    .map((finding) => finding.message)
}

/** The actions the policy decides over, read from its head — the same parse `loadRules` does. */
function headActions(source) {
  return [...source.split(/\b(?:when|unless)\b/)[0].matchAll(/Action::"(\w+)"/g)].map((match) => match[1])
}

/** What the draft obstructs, once it is loaded beside the rules already there. */
function obstructed(ruleId, source, rules) {
  return obstructions([...rules, { id: ruleId, policy: source }], roster()).filter(
    (finding) => finding.rule === ruleId
  )
}

/**
 * The stored artifact: the policy, plus what the policy has no room for.
 *
 * `@instruction` is the correction the rule was drafted from, kept so the rule
 * can be re-drafted when tool names drift — the policy is derived, this is the
 * genome. `@principal` and `@agent` are who taught it and who wrote it.
 */
function assemble(source, ruleId, { statement, scope, status, instruction, by, agent }) {
  const annotations = [
    ['id', ruleId],
    ['statement', statement],
    ['scope', scope],
    ['status', status || ACTIVE],
    ['instruction', instruction || statement],
    ['principal', by || 'user'],
    ['agent', agent || 'lead'],
  ]
  return `${annotations.map(([name, value]) => `@${name}("${escape(value)}")`).join('\n')}\n${source}\n`
}

/** Parks a draft that failed twice where no decision will load it, and says so. */
function park(dir, ruleId, artifact, errors) {
  const quarantine = join(dir, 'quarantine')
  mkdirSync(quarantine, { recursive: true })
  const file = join(quarantine, `${ruleId}.dw.rejected`)
  writeFileSync(file, `${errors.map((error) => `// ${error}`).join('\n')}\n${artifact}`)
  console.log(`\nquarantined in ${file} — not loaded, not enforced. A human can fix it and move it up a directory.`)
  return 0
}

/** `--flag value` pairs and bare `--flag` switches. */
function parseArgs(argv) {
  const parsed = {}
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index].replace(/^--/, '')
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) {
      parsed[name] = true
      continue
    }
    parsed[name] = value
    index += 1
  }
  return parsed
}

/** The next numeric prefix, so rules load in the order they were taught. */
function prefix(dir) {
  const used = existsSync(dir)
    ? readdirSync(dir).flatMap((name) => (/^(\d+)-.*\.dw$/.test(name) ? [Number(name.split('-')[0])] : []))
    : []
  return String(Math.max(0, ...used) + 1).padStart(2, '0')
}

/** A rule id from its statement: lowercase words, hyphenated, first five. */
function slug(statement) {
  return (statement ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 5)
    .join('-')
}

/** Annotation values are quoted, so quotes and backslashes in a correction have to survive the round trip. */
function escape(value) {
  return String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

function report(errors) {
  console.log(`rejected: ${errors.length} problem(s) with the draft`)
  errors.forEach((error, index) => console.log(`  ${index + 1}. ${error}`))
}

function fail(message) {
  console.error(message)
  process.exit(1)
}
