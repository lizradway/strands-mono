/**
 * The seam between the acts the rules can decide and the calls the host sends to
 * a hook at all.
 *
 * A hook only runs for a tool its `matcher` matches, so a verb the catalog knows
 * and the matcher does not is governed on paper and ungoverned in a session —
 * the rule compiles, the harnesses pass, and the call never reaches the gate.
 * Every harness here invokes the hook script directly, which is exactly why no
 * test that exists can see it. This is the same shape as `options.mjs` and the
 * fourth seam of its kind.
 *
 * Only the undeclared direction is a finding. A matcher alternative the catalog
 * does not name costs one hook invocation that decides nothing, which is waste
 * rather than a hole — and `mcp__.*__` forms are deliberately broader than any
 * one name.
 *
 * The second seam is the other end of the same wire. `claim` and `complete` reach
 * the gate and are then *replaced* by the host's task act, so a rule written about
 * either names an action the engine is never asked to decide. That rule compiles,
 * type-checks, loads, and refuses nothing — the only failure in the set that looks
 * exactly like a working rule from every angle but the verdict.
 *
 * The third is the scope seam, and it fails the other way: a condition on
 * `principal` under `team` scope asks about the group rather than the member, so
 * instead of refusing nothing the rule refuses everyone. Found by a drafting
 * session, not by review — see `principalUnderTeam`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CATALOG } from './catalog.mjs'
import { taskAct } from './acts.mjs'

export const UNMATCHED = 'unmatched'
export const LOWERED = 'lowered'
export const PRINCIPAL_SCOPE = 'principal-scope'

/**
 * Catalog tools no hook matcher would route to the gate.
 *
 * @param {string} pluginRoot - The plugin directory.
 * @returns {{kind: string, tool: string, message: string}[]} One finding per unreachable tool.
 */
export function matcherGaps(pluginRoot) {
  const matchers = toolMatchers(pluginRoot)
  return [...CATALOG]
    .filter((tool) => !matchers.some((matcher) => matches(matcher, tool)))
    .map((tool) => ({
      kind: UNMATCHED,
      tool,
      message: `is in the catalog, so rules can be written about it, but no hook matcher routes it to the gate`,
    }))
}

/**
 * Rules whose head names a verb the gate lowers before deciding.
 *
 * @param {{id: string, actions: string[]}[]} rules - Loaded rules.
 * @returns {{kind: string, tool: string, rule: string, message: string}[]} One finding per dead head.
 */
export function loweredHeads(rules) {
  return rules.flatMap((rule) =>
    rule.actions
      .filter((action) => taskAct(action, {}))
      .map((action) => ({
        kind: LOWERED,
        tool: action,
        rule: rule.id,
        message:
          `is lowered to the host's task act before any decision, so a rule deciding over it never fires — ` +
          `write it about TaskUpdate with status "${taskAct(action, {})[1].status}" instead`,
      }))
  )
}

/**
 * Rules whose condition asks who the principal is, under the scope where it is the
 * group rather than the member.
 *
 * `@scope("team")` binds `principal` to the group principal — that is how one rule
 * reads every teammate's history at once. The cost is that a predicate about who
 * the principal *is* now asks about the group, and the group is on no roster, so
 * `principal in Roster::"approvers"` is false for every member and the rule denies
 * the act to the rostered and unrostered alike.
 *
 * A **static obstruction**, by the definition: adding approvers does not rescue it,
 * because the entity being tested for membership is never a member. Rejected rather
 * than warned, and the rewrite is a scope change with the policy untouched.
 *
 * The head is not a predicate. `forbid(principal, …)` is how every rule in the set
 * is written and says nothing about who the principal is, so only `principal` in a
 * `when`/`unless` condition counts.
 *
 * @param {{id: string, scope: string, policy: string}[]} rules - Loaded rules.
 * @returns {{kind: string, tool: string, rule: string, message: string}[]} One finding per rule.
 */
export function principalUnderTeam(rules) {
  return rules
    .filter((rule) => rule.scope === 'team' && conditions(rule.policy).some((clause) => /\bprincipal\b/.test(clause)))
    .map((rule) => ({
      kind: PRINCIPAL_SCOPE,
      tool: 'principal',
      rule: rule.id,
      message:
        'is the group under team scope, not the teammate being decided, so a condition about who it is ' +
        'is false for every member and the rule denies the act to everyone — use scope agent or open',
    }))
}

/** Every `when`/`unless` clause body in a policy, non-temporal ones included. */
function conditions(policy) {
  return [...(policy ?? '').matchAll(/\b(?:when|unless)\b(?:\s+temporal)?\s*\{([\s\S]*?)\}/g)].map((match) => match[1])
}

/** @param {{kind: string, tool: string, message: string}[]} findings */
export function describeMatchers(findings) {
  return findings.map((finding) => `  [${finding.kind}] ${finding.tool}: ${finding.message}`).join('\n')
}

/**
 * Whether one matcher routes one tool name.
 *
 * Anchored at both ends, because the host matches the whole tool name: an
 * unanchored `approve` would appear to cover `mcp__…__approve`, which is the
 * mistake this check exists to catch rather than to make.
 */
function matches(matcher, tool) {
  try {
    return new RegExp(`^(?:${matcher})$`).test(tool)
  } catch {
    return false
  }
}

/** Every `matcher` declared on a tool-call hook, across every event in the hooks file. */
function toolMatchers(pluginRoot) {
  const hooks = JSON.parse(readFileSync(join(pluginRoot, 'hooks', 'hooks.json'), 'utf-8')).hooks ?? {}
  return Object.entries(hooks)
    .filter(([event]) => event === 'PreToolUse' || event === 'PostToolUse')
    .flatMap(([, entries]) => entries.map((entry) => entry.matcher).filter(Boolean))
}
