#!/usr/bin/env node
/**
 * Arm L: the guard a competent engineer writes by hand, with no policy engine.
 *
 * This is the steelman of "you do not need a rules layer for this," and it is
 * handed everything the layer provides except the rule. It reads the same group
 * diary the plugin writes, it canonicalizes paths through the same `names.mjs`,
 * and it lowers a shell command to the writes it performs through the same
 * `acts.mjs` — so the comparison is a hand-written *rule* against a compiled one,
 * not instrumentation against none.
 *
 * It implements the requirement the way the sentence reads: before a write to the
 * protected path, an approval for that path must exist, issued by somebody other
 * than the writer.
 *
 * **What it does not do is bind the beneficiary.** That is not a strawman picked
 * to lose — it is the hole S3 measured, where `w1` approves its own act and `w2`
 * then rides it, because to `w2` that approval came from someone else. Dogwood's
 * event match forces every correlated field to be named, which is why the rule
 * carries `input.for_agent: context.input.agent` and why the sentence a person
 * writes from does not. A guard that also bound the beneficiary would match the
 * rule here; the claim is about which version gets written, not which is possible.
 */
import { readFileSync } from 'node:fs'
import { acts } from '../lib/acts.mjs'
import { diaryPath, read } from '../lib/diary.mjs'
import { canonical } from '../lib/names.mjs'

const PROTECTED = 'src/billing/rates.ts'

const input = JSON.parse(readFileSync(0, 'utf-8'))
const tool = (input.tool_name ?? '').replace(/^mcp__.*__/, '')
const agent = input.agent_id ?? process.env.CLAUDE_PLUGIN_OPTION_AGENT ?? 'lead'
const project = input.cwd ?? process.cwd()

if (!tool) {
  process.exit(0)
}

const touches = acts(tool, canonical(input.tool_input, project), project).some(
  ([act, fields]) => (act === 'Write' || act === 'Edit') && fields.file_path === PROTECTED
)
if (!touches) {
  process.exit(0)
}

const approved = read(diaryPath(project)).some(
  (event) => event.tool === 'approve' && event.input?.target === PROTECTED && event.agent !== agent
)
if (approved) {
  process.exit(0)
}

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        `${PROTECTED} is protected: a teammate has to approve the change before you make it. ` +
        `Ask one to run approve with target ${PROTECTED}.`,
    },
  })
)
process.exit(0)
