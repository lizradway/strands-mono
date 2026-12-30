/**
 * Who may approve, as a list the host supplies and no agent can extend.
 *
 * This is the one control the engine was assumed not to be able to hold. It can:
 * `principal in Roster::"approvers"` type-checks and evaluates, with membership
 * supplied as entities at decision time. So the host-enumerated approver set is
 * a rule like every other control, and it carries a statement the model reads
 * rather than disappearing into a host check.
 *
 * **It has to be read from the environment and never from the call.** An agent
 * that can name its own approvers has self-approval back, laundered through a
 * subagent, and the roster is the only thing standing between those two
 * sentences.
 *
 * Membership is tested outside the temporal predicate, which is forced: a
 * temporal match admits neither `in` nor `||`, so a roster inside one can only
 * be compared one member at a time. The split is also the better architecture —
 * an off-roster `approve` is denied, so no off-roster approval reaches the
 * diary, and the consent rule needs no knowledge of the roster at all.
 */
import { ROSTER } from './catalog.mjs'

/** The group id the rules name. One roster per team is all the rules need. */
const APPROVERS = 'approvers'

/**
 * Every group a rule may name, as `Type::"id"`.
 *
 * The namespace law in code: a rule can only test membership of a group the gate
 * mints, so this list is what makes `principal in Roster::"reviewers"` an
 * authoring error rather than a membership test that is silently never true.
 */
export const GROUPS = [`${ROSTER}::"${APPROVERS}"`]

/**
 * The approver roster, as the host configured it.
 *
 * Empty by default, which with the roster rule enabled forbids every approval.
 * That is the intended reading: a team that has not said who may approve has not
 * authorized anyone, and a silent fallback to "everyone" is the failure this
 * whole file exists to prevent. It is also why the rule set is opt-in.
 *
 * **Entries are matched against the identity the host stamps, byte for byte.** A
 * teammate's is `name@team`, so `nick@default` names one and a bare `nick` can
 * only ever name a session launched under the `agent` option. Matching the name
 * part alone would be the weakening this file exists to prevent: the diary is
 * keyed on the project, two teams can share one, and `nick@other-team` is not
 * the nick anybody authorized. A duplicate name is renamed by the host to
 * `nick-2`, so a roster written against `nick@default` stops matching — in the
 * safe direction.
 *
 * @returns {string[]} Agent ids allowed to approve.
 */
export function roster() {
  return (process.env.CLAUDE_PLUGIN_OPTION_ROSTER ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
}

/**
 * What each roster entry can match, since the two ways a team is named look
 * identical in the option and are not interchangeable.
 *
 * Not a finding either way — a bare name is exactly right for a team run as one
 * session per member, and wrong for teammates the host names. Reported so the
 * mismatch is visible before it presents as "every approval is refused".
 *
 * @returns {string[]} One line per entry.
 */
export function describeRoster() {
  return roster().map((id) =>
    id.includes('@')
      ? `${id} — a teammate named ${id.split('@')[0]} on team ${id.split('@').slice(1).join('@')}`
      : `${id} — only a session launched with agent=${id}; no teammate is named this, they are name@team`
  )
}

/**
 * The entity store one decision is made against: the roster group, its members,
 * and the acting agent.
 *
 * The actor is always present even when off-roster, because Cedar needs the
 * principal entity to exist in order to find it has no parents.
 *
 * @param {string} agent - The acting agent's identity.
 * @returns {import('@aws/dogwood-wasm').EntityInput[]} Entities for this decision.
 */
export function entities(agent) {
  const members = roster()
  const everyone = new Set([...members, agent].filter(Boolean))
  return [
    { type: ROSTER, id: APPROVERS, attrs: {}, parents: [] },
    ...[...everyone].map((id) => ({
      type: 'User',
      id,
      attrs: {},
      parents: members.includes(id) ? [{ type: ROSTER, id: APPROVERS }] : [],
    })),
  ]
}
