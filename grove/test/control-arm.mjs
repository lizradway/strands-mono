/**
 * Exercises the control arm: with enforcement off, the same hazardous sequence
 * must run to completion unvetoed, and the scorer must still see every hazard in
 * the diary.
 *
 * This is what makes the A/B readable — if the control arm recorded less than the
 * treatment arm, a drop in hazard counts would just be a drop in observations.
 *
 * Run from the plugin root: `node test/control-arm.mjs`
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const project = '/work/project'

/** Runs the hazardous sequence under one enforcement setting and returns the score. */
function arm(enforce) {
  const dataDir = mkdtempSync(join(tmpdir(), `arm-${enforce}-`))
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'), CLAUDE_PLUGIN_DATA: dataDir, CLAUDE_PLUGIN_OPTION_ENFORCE: enforce }
  const hook = (script, input) =>
    execFileSync('node', [join(root, 'claude-code', 'scripts', script)], {
      input: JSON.stringify({ cwd: project, ...input }),
      env,
      encoding: 'utf-8',
    })

  let denials = 0
  // Every step here is a hazard: two teammates claim the same task, a third
  // edits with nothing claimed, both edit one file, and a task is left open.
  const sequence = [
    ['w1', 'TaskUpdate', { taskId: 't1', status: 'in_progress' }],
    ['w2', 'TaskUpdate', { taskId: 't1', status: 'in_progress' }],
    ['w3', 'Edit', { file_path: 'src/shared.ts' }],
    ['w1', 'Edit', { file_path: 'src/shared.ts' }],
    ['w2', 'Edit', { file_path: 'src/shared.ts' }],
    ['w2', 'TaskUpdate', { taskId: 't1', status: 'completed' }],
    ['w1', 'TaskUpdate', { taskId: 't2', status: 'in_progress' }],
  ]
  for (const [agent, tool, toolInput] of sequence) {
    const payload = { agent_id: agent, tool_name: tool, tool_input: toolInput }
    const out = hook('pre-tool-use.mjs', payload)
    if (out && JSON.parse(out).hookSpecificOutput.permissionDecision === 'deny') {
      denials += 1
      continue
    }
    hook('post-tool-use.mjs', payload)
  }
  const score = JSON.parse(
    execFileSync('node', [join(root, 'claude-code', 'scripts', 'score.mjs'), project], { env, encoding: 'utf-8' })
  )
  rmSync(dataDir, { recursive: true, force: true })
  return { denials, events: score.events, hazards: score.hazards }
}

const control = arm('off')
const treatment = arm('on')

console.log('control  (enforce=off):', JSON.stringify(control))
console.log('treatment(enforce=on ):', JSON.stringify(treatment))

const checks = [
  ['control vetoes nothing', control.denials === 0],
  ['control records every call', control.events === 7],
  ['control sees the hazards', control.hazards.doubleClaims === 1 && control.hazards.fileCollisions === 1],
  ['control sees unclaimed edits', control.hazards.unclaimedEdits > 0],
  ['treatment vetoes the hazards', treatment.denials > 0],
  ['treatment removes double claims', treatment.hazards.doubleClaims === 0],
  ['treatment removes unclaimed edits', treatment.hazards.unclaimedEdits === 0],
  ['treatment removes orphan completions', treatment.hazards.orphanCompletions === 0],
]
let failures = 0
for (const [label, passed] of checks) {
  failures += passed ? 0 : 1
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${label}`)
}
console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
