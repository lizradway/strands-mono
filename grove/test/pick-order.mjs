/**
 * The pick-order hint, and why the shipped one made things worse.
 *
 * `pick_order=on` names the lowest free task to whoever is reading. It was added to
 * remove first collisions and over 7 paired trials it added claim refusals instead
 * (5.57 vs 3.57 per trial against the same arm without it, p = 0.035 — the only row
 * in that comparison that moved).
 *
 * The mechanism is **lockstep**, and this harness is where it is visible: three
 * members at one diary state all read the same id. The loser of that race records a
 * denial in the ledger and nothing in the diary, so the only thing that moves the
 * free list is the winner's claim — which moves every loser to the same next id
 * together. The collision recurs at each step rather than resolving.
 *
 * `pick_order=dealt` offsets the free list by the member's seat on the roster and
 * drops what that member was already refused. The assertions below are the two
 * properties that distinguish it, stated as what the team would observe:
 *
 * - at one diary state, no two rostered members are sent at the same task while
 *   there are enough free to go round,
 * - and a member is not sent back at a task it was already refused.
 *
 * It asserts the *hint*, not the outcome. Whether a dealt hint beats no hint at all
 * on a live team is arm `P` in `ab/team-run.mjs`, and nothing here predicts it.
 *
 * Run from the plugin root: `node test/pick-order.mjs`
 */
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const { heldNow } = await import(join(root, 'lib', 'claims.mjs'))

const TEAM = ['w1', 'w2', 'w3']
process.env.CLAUDE_PLUGIN_OPTION_ROSTER = TEAM.join(',')

let failures = 0

function report(ok, what, detail) {
  failures += ok ? 0 : 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `  (${detail})` : ''}`)
}

/** A diary with `created` tasks minted and `claims` of them taken. */
function diaryOf(created, claims) {
  const events = Array.from({ length: created }, (_unused, index) => ({
    kind: 'response',
    agent: 'lead',
    tool: 'TaskCreate',
    input: { subject: `task ${index + 1}` },
    ts: index + 1,
  }))
  return [
    ...events,
    ...claims.map(([agent, taskId], index) => ({
      kind: 'response',
      agent,
      tool: 'TaskUpdate',
      input: { taskId, status: 'in_progress', owner: '' },
      ts: created + index + 1,
    })),
  ]
}

/** The id the hint names this member, or '' when it names none. Both phrasings. */
function pick(diary, agent, refused = []) {
  return heldNow(diary, agent, refused).match(/Take (?:the lowest-numbered free task, which is )?([^,.]+)/)?.[1] ?? ''
}

console.log('— the shipped hint sends every member at one task')
process.env.CLAUDE_PLUGIN_OPTION_PICK_ORDER = 'on'
const shared = diaryOf(5, [['w1', '1']])
const sharedPicks = TEAM.map((agent) => pick(shared, agent))
report(new Set(sharedPicks).size === 1, 'all three read the same id', sharedPicks.join(' '))

console.log('\n— dealt sends them at different ones, from the same diary')
process.env.CLAUDE_PLUGIN_OPTION_PICK_ORDER = 'dealt'
const dealtPicks = TEAM.map((agent) => pick(shared, agent))
report(new Set(dealtPicks).size === TEAM.length, 'three members, three tasks', dealtPicks.join(' '))
report(
  dealtPicks.every((id) => !['1'].includes(id)),
  'and none of them at the task w1 holds',
  dealtPicks.join(' ')
)

console.log('\n— and it does not run out of answers when the list is short')
for (const [free, want] of [[2, 2], [1, 1]]) {
  const taken = Array.from({ length: 5 - free }, (_unused, index) => ['w1', String(index + 1)])
  const picks = TEAM.map((agent) => pick(diaryOf(5, taken), agent))
  report(
    picks.every(Boolean) && new Set(picks).size === want,
    `${free} free task(s) -> ${want} distinct, everyone answered`,
    picks.join(' ')
  )
}

console.log('\n— a refused task is not offered back to the member it was refused to')
const contested = diaryOf(5, [['w1', '1']])
const first = pick(contested, 'w2')
const second = pick(contested, 'w2', [first])
report(second !== '' && second !== first, 'the second answer differs from the refused one', `${first} then ${second}`)
// Nothing was recorded, so every teammate's answer is unchanged — which is exactly
// what makes `on` lockstep and what the seat offset, not the refused list, fixes.
report(pick(contested, 'w3') === pick(contested, 'w3', []), 'and no teammate’s answer moved', 'a denial is not a diary event')

console.log('\n— an unrostered member still gets an answer, in range')
for (const stranger of ['mallory', 'nick', 'teammate-7']) {
  const got = pick(diaryOf(5, [['w1', '1']]), stranger)
  report(['2', '3', '4', '5'].includes(got), `${stranger} -> ${got || 'nothing'}`)
}

console.log('\n— off says nothing at all')
process.env.CLAUDE_PLUGIN_OPTION_PICK_ORDER = 'off'
report(pick(diaryOf(5, [['w1', '1']]), 'w2') === '', 'no pick named with the hint off')

// The id universe is `1..n` for `n` creates, so a task id outside that range means
// the host is not numbering in creation order and the hint is withheld rather than
// guessed. A hint naming a task nobody minted is worse than no hint.
console.log('\n— and withholds the hint when the diary cannot support it')
process.env.CLAUDE_PLUGIN_OPTION_PICK_ORDER = 'dealt'
report(pick(diaryOf(5, [['w1', 'feature-x']]), 'w2') === '', 'a non-numeric task id withholds the hint')
report(pick(diaryOf(2, [['w1', '9']]), 'w2') === '', 'an id past the creates withholds it too')

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
