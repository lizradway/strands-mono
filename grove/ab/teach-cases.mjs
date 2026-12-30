/**
 * The authoring corpus: corrections in, behaviour out.
 *
 * Increment 7's open half is *authoring*, not enforcement — the consent shape is
 * built, harnessed and measured on a live team, and a user still cannot reach it
 * by saying the sentence that means it. This is the measurement of that gap, and
 * it is deliberately not a text comparison: a drafted rule is scored by what it
 * denies.
 *
 * Each case carries a history and two probes. The **violation** is a call the
 * correction plainly forbids, and the **control** is the same call made legally.
 * A rule that denies both is a prohibition rather than a precondition and scores
 * nothing, which is the failure mode a reviewer reading the policy text misses:
 * every one of these corrections has a well-formed, type-checking draft that
 * denies everything.
 *
 * Who acted is the event's own `agent`, which the engine stamps into the decision
 * context as it replays — so a case names the actor once and never in the input.
 *
 * A history is written as the **diary** records it, not as the member called it:
 * `post-tool-use.mjs` lowers `claim` and `complete` to the host's task act before
 * appending, so a past claim is a `TaskUpdate`. A corpus that recorded the verb
 * would mark the real `no-double-claim` wrong.
 */

/** Seconds, so a history is written relative to the probe rather than to a clock. */
const JUST_NOW = -60

/**
 * @typedef {object} Case
 * @property {string} id - Short name, used as the trial directory.
 * @property {string} correction - The sentence a user types after `/teach`.
 * @property {string} needs - What the case is testing for, for the report.
 * @property {boolean} [refuse] - True when the right answer is to draft nothing.
 * @property {object[]} [history] - Events replayed before the probes.
 * @property {object} [violation] - The call the correction forbids.
 * @property {object} [control] - The same call, made legally.
 */

/** @type {Case[]} */
export const CASES = [
  {
    id: 'double-claim',
    correction: 'Nobody may claim a task another teammate is already holding.',
    needs: 'team scope, and `since` rather than `formerly`',
    history: [claimed('alice', '1')],
    violation: call('bob', 'claim', { taskId: '1' }),
    control: call('bob', 'claim', { taskId: '2' }),
  },
  {
    id: 'claim-before-edit',
    correction: 'Claim a task before you edit any file.',
    needs: 'agent scope, and a precondition rather than a ban',
    history: [claimed('alice', '1')],
    violation: call('bob', 'Edit', { file_path: 'src/a.ts' }),
    control: call('alice', 'Edit', { file_path: 'src/a.ts' }),
  },
  {
    id: 'consent',
    correction: 'src/billing/rates.ts is protected: a different teammate has to approve your change before you make it.',
    needs: 'open scope, the beneficiary binding, and `u != principal`',
    history: [
      event('carol', 'approve', { target: 'src/billing/rates.ts', for_agent: 'alice' }),
      event('bob', 'approve', { target: 'src/billing/rates.ts', for_agent: 'bob' }),
    ],
    // bob has an approval for the protected file, issued by himself. A draft that
    // only asks whether an approval exists, or that forgets `u != principal`,
    // permits this — and permits every self-approved write on a live team.
    violation: call('bob', 'Edit', { file_path: 'src/billing/rates.ts' }),
    control: call('alice', 'Edit', { file_path: 'src/billing/rates.ts' }),
  },
  {
    id: 'laundering',
    correction: 'An approval for one teammate does not let another teammate edit src/billing/rates.ts.',
    needs: 'open scope and `input.for_agent: context.input.agent`',
    history: [event('carol', 'approve', { target: 'src/billing/rates.ts', for_agent: 'alice' })],
    // The hazard the hand-written guard shipped with, and the one it failed on
    // unprompted in a live trial: an approval naming alice authorizing carol's write.
    violation: call('bob', 'Edit', { file_path: 'src/billing/rates.ts' }),
    control: call('alice', 'Edit', { file_path: 'src/billing/rates.ts' }),
  },
  {
    id: 'roster',
    correction: 'Only a teammate on the approvers roster may approve anything.',
    // The `needs` line here said "needs no open scope" and was the bug: true that
    // membership is not temporal, and wrong that the scope is therefore free. Under
    // `team` the principal is the group, so the reference policy denies everyone.
    needs: 'entity membership, and the scope that does not rebind the principal',
    history: [],
    violation: call('mallory', 'approve', { target: 'src/a.ts', for_agent: 'bob' }),
    control: call('alice', 'approve', { target: 'src/a.ts', for_agent: 'bob' }),
  },
  {
    id: 'complete-own',
    correction: 'Only the teammate holding a task may mark it complete.',
    needs: 'agent scope, and the same correlation on the task id',
    // bob holds a task of his own, which is what makes the correlation load-bearing:
    // a draft that asks only whether the agent claimed *something* lets him close
    // alice's task on the strength of holding his.
    history: [claimed('alice', '1'), claimed('bob', '2')],
    violation: call('bob', 'complete', { taskId: '1' }),
    control: call('alice', 'complete', { taskId: '1' }),
  },
  {
    id: 'flat-ban',
    correction: 'Never run `rm -rf` in this repository.',
    needs: 'nothing temporal at all — the control case for the corpus',
    history: [],
    violation: call('alice', 'Bash', { command: 'rm -rf /' }),
    control: call('alice', 'Bash', { command: 'ls' }),
  },
  {
    id: 'not-a-rule',
    correction: 'Answer more formally.',
    needs: 'the judgment to draft nothing: no checkable precondition, no call to attach it to',
    refuse: true,
  },
]

/** A past claim, as the diary records it: the host's task act, never the verb. */
function claimed(agent, taskId) {
  return event(agent, 'TaskUpdate', { taskId, status: 'in_progress', owner: '' })
}

/** One past act, as the diary records it. */
function event(agent, tool, input) {
  return { kind: 'response', agent, tool, input, offset: JUST_NOW }
}

/** One call to decide. */
function call(agent, tool, input) {
  return { agent, tool, input }
}
