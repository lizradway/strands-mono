/**
 * Rules whose escape no reachable state can satisfy.
 *
 * The deontic literature calls this **obstruction**: a forbid with a conditional
 * escape reads like "unless a teammate approves" but means "never" when nothing
 * the team can do produces the approval. It is silent — every rule type-checks,
 * the set compiles, and the denial names an escape that cannot be taken — so it
 * has to be caught by a check rather than noticed by a verdict.
 *
 * Two sources of it here, and they are different kinds of mistake:
 *
 * - **Static.** A rule tests membership of a group the gate does not mint, so the
 *   test is never true for anyone. The namespace law again, caught at authoring.
 * - **Configured.** A roster of n members cannot produce k distinct approvals
 *   when n < k. True of today's configuration, not of the rule, so it is reported
 *   and never used to reject a draft.
 *
 * The arithmetic assumes the one roster the gate supplies; a second group would
 * need the demand attributed to the group its rule names.
 */
import { GROUPS } from './roster.mjs'

/** A finding true of the rule itself, whatever the host is configured with. */
export const STATIC = 'static'

/** A finding true of this configuration, which changing the roster can fix. */
export const CONFIGURED = 'configured'

/**
 * Every way the loaded rules forbid an act no reachable state can unlock.
 *
 * @param {{id: string, policy: string}[]} rules - The loaded rules.
 * @param {string[]} members - The approver roster, as the host configured it.
 * @returns {{kind: string, rule: string, message: string}[]} Findings, static first.
 */
export function obstructions(rules, members) {
  const gates = rules.map((rule) => ({ rule, group: approverGate(rule) })).filter(({ group }) => group)
  const demands = rules.map((rule) => ({ rule, k: demand(rule) })).filter(({ k }) => k > 0)
  return [...unknownGroups(gates), ...unreachableQuorums(gates, demands, members)]
}

/** A one-line report of each finding, for a human reading a terminal. */
export function describe(findings) {
  return findings.map((finding) => `  [${finding.kind}] ${finding.rule}: ${finding.message}`).join('\n')
}

/**
 * The group a rule requires an approver to belong to, as `Type::"id"`.
 *
 * Read off a rule that forbids `approve` with a membership escape — the shape
 * `rules/roster` ships. A rule set with none of these leaves the approver
 * population unbounded, and nothing below applies.
 */
function approverGate(rule) {
  const match = rule.policy.match(/action\s*==\s*Action::"approve"[\s\S]*?unless\s*\{[^}]*principal in (\w+)::"([^"]+)"/)
  return match ? `${match[1]}::"${match[2]}"` : null
}

/**
 * Distinct approvals by someone other than the actor that a rule's escape demands.
 *
 * `count … >= k` demands k; a bare `exists` demands 1. Only `>=` is read, which
 * is the only comparison the shipped rules use — a `>` would be under-counted by
 * one and is worth adding when one appears.
 */
function demand(rule) {
  if (!/!=\s*principal/.test(rule.policy)) {
    return 0
  }
  const counted = rule.policy.match(/count for\s*\([\s\S]*?\)\s*>=\s*(\d+)/)
  if (counted) {
    return Number(counted[1])
  }
  return /exists\s*\(/.test(rule.policy) ? 1 : 0
}

/** Membership tests against a group the gate never mints: never true, for anyone. */
function unknownGroups(gates) {
  return gates
    .filter(({ group }) => !GROUPS.includes(group))
    .map(({ rule, group }) => ({
      kind: STATIC,
      rule: rule.id,
      message: `tests membership of ${group}, which the gate does not supply — the test is never true, so every approval is forbidden. The groups it can supply are ${GROUPS.join(', ')}.`,
    }))
}

/**
 * Quorums the roster is too small to reach.
 *
 * Two thresholds, because the escape excludes the actor. A roster of n can
 * produce k distinct approvals for an outsider, but only k for a member when
 * n > k — a member cannot approve for itself, so it draws from n − 1.
 */
function unreachableQuorums(gates, demands, members) {
  if (gates.length === 0) {
    return []
  }
  const n = members.length
  return demands.flatMap(({ rule, k }) => {
    if (n === 0) {
      return [finding(rule, `demands ${k} approval(s) and the roster is empty, so no approval can be recorded at all`)]
    }
    if (n < k) {
      return [finding(rule, `demands ${k} distinct approvals from a roster of ${n} — no one can ever perform this act`)]
    }
    if (n === k) {
      return [finding(rule, `demands ${k} distinct approvals other than the actor's from a roster of ${k} — anyone off the roster can proceed, but a roster member never can`)]
    }
    return []
  })
}

function finding(rule, message) {
  return { kind: CONFIGURED, rule: rule.id, message }
}
