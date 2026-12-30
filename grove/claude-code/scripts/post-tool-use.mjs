#!/usr/bin/env node
/**
 * Records a completed call in the group diary, which is what makes it visible to
 * every teammate's later decisions, and delivers the notes the rules of advice left
 * for it — a teammate's finding among them, since a finding is mined into one.
 *
 * Only catalog tools are recorded: a tool no rule can name contributes nothing a
 * temporal predicate could read, and the diary is replayed on every decision.
 *
 * A failure to record is never fatal. The call has already run, so failing the
 * turn over an unwritten history entry is worse than the weaker enforcement that
 * a missing entry causes.
 *
 * `additionalContext` on `PostToolUse` is the channel a permitted call carries
 * text on. It works: in Claude Code 2.1.228 the note arrives verbatim and is read
 * as non-blocking — the model reports it, keeps the result, and offers the change
 * rather than undoing the call. This hook is still tested on the value it emits,
 * because the host's behaviour is the host's to change.
 */
import { taskAct } from '../../lib/acts.mjs'
import { CATALOG } from '../../lib/catalog.mjs'
import { heldNow } from '../../lib/claims.mjs'
import { append, diaryPath, ledgerPath, read } from '../../lib/diary.mjs'
import { actorId, agentId, enforcing, payload, projectDir, respond, toolName } from './lib/host.mjs'
import { canonical } from '../../lib/names.mjs'
import { drain } from './lib/stash.mjs'

const input = await payload()
const tool = toolName(input)
if (!CATALOG.has(tool)) {
  process.exit(0)
}

const project = projectDir(input)
const agent = agentId(input)
// Recorded canonically, so a rule, the scorer, and the stash key all compare one
// spelling per thing.
const fields = canonical(input.tool_input, project, tool)

// A claim verb is recorded as the act it stands for, so one claim has one
// spelling in the diary however the teammate was able to express it.
const [recorded, recordedFields] = taskAct(tool, fields) ?? [tool, fields]

try {
  // `actor` is carried for observation only: no rule reads it, and the engine
  // never sees it. It is what makes one name worn by two spawns detectable.
  append(diaryPath(project), { kind: 'response', tool: recorded, agent, actor: actorId(input), input: recordedFields })
} catch (error) {
  process.stderr.write(`could not record ${tool} in the group diary: ${error.message}\n`)
}

/**
 * Who holds what, told to a member on every task call it makes — including this one,
 * since the diary was written above.
 *
 * The other channel for this is a refusal, and a refusal costs a whole turn at full
 * context; this rides a turn that has already happened for about thirty tokens. The
 * member that knows the state before it picks does not need to be told after. Only
 * task calls get it: a member editing a file is not choosing between tasks.
 *
 * **Gated on enforcement, unlike the recording above it.** This hook records in both
 * modes, because an observe-only run is scored from the same diary. Speaking is a
 * different matter: a team told who holds what is a coordinated team, so saying this
 * with enforcement off would hand the observe-only arm half the intervention and
 * leave the comparison measuring nothing.
 */
const taskCall = recorded === 'TaskUpdate' || tool === 'release'
// Same ledger read as the denial path, for the same reason: the ids this member
// has been refused live nowhere else, and the `dealt` pick order should not offer
// one back on the turn after a successful claim either.
const refused = taskCall
  ? read(ledgerPath(project))
      .filter((entry) => entry.kind === 'denial' && entry.agent === agent && entry.input?.taskId)
      .map((entry) => entry.input.taskId)
  : []
const state = taskCall && enforcing() ? heldNow(read(diaryPath(project)), agent, refused) : ''

// The note already names its tier and says the call ran, so it is passed through
// unprefixed: a second label in front of it would be the one thing that could
// make an advisory read as a refusal.
const note = drain(project, { agent, tool, input: fields })
const context = [note, state].filter(Boolean).join(' ')
if (context) {
  respond({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: context } })
}
process.exit(0)
