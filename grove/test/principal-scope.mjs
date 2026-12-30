/**
 * A condition on `principal` is meaningless under `team` scope, and loudly wrong.
 *
 * `@scope("team")` binds `principal` to the **group**, which is the whole point —
 * it is how one rule reads every teammate's history at once. The cost is that any
 * predicate about who the principal *is* now asks about the group entity, and the
 * group is on no roster. `principal in Roster::"approvers"` is therefore false for
 * every member, so the rule denies the act to the rostered and unrostered alike.
 *
 * This is a **static obstruction**: no configuration rescues it. Adding approvers
 * does not help, because the thing being tested for membership is never a member.
 *
 * It surfaced from the authoring A/B rather than from review. Told that a roster
 * rule "does not need `open`" — true, since membership is not temporal — a drafting
 * session reasonably chose `team` for a rule about everybody and produced the
 * reference policy verbatim under a scope that inverts it. The guidance was the
 * bug; the draft was not.
 *
 * Run from the plugin root: `node test/principal-scope.mjs`
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
process.env.CLAUDE_PLUGIN_ROOT = join(root, 'claude-code')
process.env.CLAUDE_PLUGIN_OPTION_ROSTER = 'alice,bob,carol'

const { compile } = await import(join(root, 'lib', 'engine.mjs'))
const { principalUnderTeam } = await import(join(root, 'lib', 'matchers.mjs'))

const ROSTER_RULE = `forbid(principal, action == Action::"approve", resource)
unless { principal in Roster::"approvers" };`

let failures = 0

function report(ok, what, detail) {
  failures += ok ? 0 : 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `  (${detail})` : ''}`)
}

/** How one scope decides the same roster rule, for a member on and off the roster. */
function decides(scope) {
  const dir = mkdtempSync(join(tmpdir(), 'principal-scope-'))
  writeFileSync(join(dir, '01-r.dw'), `@id("r")\n@statement("s")\n@scope("${scope}")\n${ROSTER_RULE}\n`)
  try {
    const engine = compile(dir, [])
    const denied = (who) =>
      Boolean(engine.decide('approve', { target: 'src/a.ts', for_agent: 'bob', agent: who }, who).denial)
    return { rostered: denied('alice'), stranger: denied('mallory') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('— the same roster rule, one scope at a time')
for (const scope of ['agent', 'open']) {
  const { rostered, stranger } = decides(scope)
  report(!rostered && stranger, `${scope}: the roster decides who may approve`, `alice ${rostered ? 'DENIED' : 'allowed'}, mallory ${stranger ? 'denied' : 'ALLOWED'}`)
}
const team = decides('team')
report(team.rostered && team.stranger, 'team: it denies everyone, rostered or not', 'the group is on no roster')

// The rule the plugin ships is `open` for exactly this reason. If it ever moves to
// `team`, every approval in the system is refused and the consent rules deadlock
// behind it — a quiet total outage dressed as a working rule.
console.log('\n— which is why the shipped rule is not team-scoped')
const shipped = `${root}/rules/roster/01-approver-must-be-rostered.dw`
const scope = (await import('node:fs')).readFileSync(shipped, 'utf-8').match(/@scope\("([a-z]+)"\)/)?.[1]
report(scope !== 'team', `rules/roster is ${scope}`, 'team scope would refuse every approval')

console.log('\n— and the authoring gate rejects the combination')
const flagged = principalUnderTeam([{ id: 'r', scope: 'team', policy: ROSTER_RULE }])
report(flagged.length === 1, 'a principal predicate under team scope is reported', flagged[0]?.message ?? 'nothing reported')
report(
  principalUnderTeam([{ id: 'r', scope: 'open', policy: ROSTER_RULE }]).length === 0,
  'and the same rule under open is not'
)
// `principal` in the head is how every rule is written and says nothing about who
// the principal is, so flagging it would reject the entire rule set.
report(
  principalUnderTeam([{ id: 'r', scope: 'team', policy: 'forbid(principal, action == Action::"approve", resource);' }]).length === 0,
  'the bare head is not a predicate and is left alone'
)

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
