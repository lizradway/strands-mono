/**
 * A narrated trace through the checked-coordination plugin: three teammates on a
 * shared task list, then a correction that becomes a fourth rule mid-run.
 *
 * Every line of output below the narration is produced by spawning the real hook
 * script as a subprocess with a hook-shaped payload on stdin.
 *
 * Run from the plugin root: `node test/trace.mjs`
 */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const project = '/work/ffmpeg-decoder'
const data = mkdtempSync(join(tmpdir(), 'grove-trace-'))
const rules = mkdtempSync(join(tmpdir(), 'grove-rules-'))
cpSync(join(root, 'rules'), rules, { recursive: true })

// Set on this process too, so `diaryPath` below resolves the same file the hooks wrote.
process.env.CLAUDE_PLUGIN_ROOT = join(root, 'claude-code')
process.env.CLAUDE_PLUGIN_DATA = data
process.env.CLAUDE_PLUGIN_OPTION_RULES_DIR = join(rules, 'prelude')
const env = process.env

function hook(script, input) {
  return execFileSync('node', [join(root, 'claude-code', 'scripts', script)], {
    input: JSON.stringify({ cwd: project, ...input }),
    env,
    encoding: 'utf-8',
  })
}

/** Runs one tool call through PreToolUse, recording it with PostToolUse unless denied. */
function call(agent, tool, toolInput) {
  const payload = { agent_id: agent, tool_name: tool, tool_input: toolInput }
  const out = hook('pre-tool-use.mjs', payload)
  const decision = out ? JSON.parse(out).hookSpecificOutput : undefined
  if (decision?.permissionDecision === 'deny') {
    console.log(`  ${agent} → ${tool}(${JSON.stringify(toolInput)})  DENIED`)
    console.log(`      ${decision.permissionDecisionReason}`)
    return false
  }
  const after = hook('post-tool-use.mjs', payload)
  console.log(`  ${agent} → ${tool}(${JSON.stringify(toolInput)})  ran`)
  const note = after ? JSON.parse(after).hookSpecificOutput?.additionalContext : undefined
  if (note) {
    console.log(`      ${note}`)
  }
  return true
}

function brief(agent) {
  const out = hook('brief.mjs', { agent_id: agent, prompt: 'continue' })
  const context = out ? JSON.parse(out).hookSpecificOutput.additionalContext : '(none)'
  console.log(
    context
      .split('\n')
      .map((line) => `  │ ${line}`)
      .join('\n')
  )
}

/** Two spaces in front of every line, so script output reads as part of the narration. */
function indent(text) {
  return text
    .trimEnd()
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n')
}

function section(title) {
  console.log(`\n\x1b[1m${title}\x1b[0m`)
}

section('1. What w2 is told before it plans (UserPromptSubmit)')
brief('w2')

section('2. Two teammates want the same task')
call('w1', 'TaskUpdate', { taskId: 't1-parser', status: 'in_progress' })
call('w2', 'TaskUpdate', { taskId: 't1-parser', status: 'in_progress' })

section('3. Advice, not a prohibition: the claim above ran and came back carrying a note')
console.log('  `prefer-plan-before-claim` is the same four lines as the chain rule that gates claiming on a')
console.log('  recorded plan — with @status("advice"), so its verdict is discarded. Nothing was blocked:')
call('w1', 'TaskUpdate', { taskId: 't4-codec', status: 'in_progress' })
console.log('\n  The enforced version of that rule cannot ship, because no live session emits `plan`. The')
console.log('  advisory version can, and says the same sentence at the call that would have broken it.')

section('4. w2 takes a free task and edits under it; w3 edits holding nothing')
call('w2', 'TaskUpdate', { taskId: 't2-tests', status: 'in_progress' })
call('w2', 'Edit', { file_path: 'src/parser.test.ts' })
call('w3', 'Edit', { file_path: 'src/parser.ts' })

section('5. The brief w3 gets on its next turn — the claim table is read off the diary')
brief('w3')

section('6. w2 tries to close the task w1 holds')
call('w2', 'TaskUpdate', { taskId: 't1-parser', status: 'completed' })

section('7. A correction arrives: "Claim a task before you run build commands."')
console.log('  The model drafts one policy for it; the authoring gate type-checks the draft and stores it.\n')
const taught = `forbid(principal, action == Action::"Bash", resource)
unless temporal { formerly within 8h Action::"TaskUpdate"::response{ input.status: "in_progress" } };
`
console.log(
  taught
    .trimEnd()
    .split('\n')
    .map((line) => `  │ ${line}`)
    .join('\n')
)
const gate = [
  join(root, 'claude-code', 'scripts', 'teach.mjs'),
  '--statement',
  'Claim a task before running build or test commands, so the team can see which work the command belongs to.',
  '--scope',
  'agent',
  '--id',
  'claim-before-bash',
  '--instruction',
  'Claim a task before you run build commands.',
]
console.log(`\n${indent(execFileSync('node', gate, { input: taught, env, encoding: 'utf-8' }))}\n`)
call('w3', 'Bash', { command: 'npm run build' })
call('w2', 'Bash', { command: 'npm test' })

section('8. Two spellings of one file — canonicalized, so the overlap is visible')
call('w3', 'TaskUpdate', { taskId: 't3-docs', status: 'in_progress' })
call('w3', 'Edit', { file_path: './src/parser.test.ts' })
console.log('\n  w2 wrote `src/parser.test.ts`; w3 wrote `./src/parser.test.ts`. Both are recorded as one name,')
console.log('  so the next brief warns and the scorer counts it. No rule forbids it — equality cannot express')
console.log('  "a write by someone else," so this hazard is reported rather than prevented.')
brief('w2')

section('9. The diary every one of those decisions was made against')
const { diaryPath } = await import(join(root, 'lib', 'diary.mjs'))
const diaryFile = diaryPath(project)
if (existsSync(diaryFile)) {
  for (const line of readFileSync(diaryFile, 'utf-8').trim().split('\n')) {
    console.log(`  │ ${line}`)
  }
}

section('10. Hazards the scorer reads off that diary')
console.log(
  execFileSync('node', [join(root, 'claude-code', 'scripts', 'score.mjs'), project], { env, encoding: 'utf-8' })
    .trim()
    .split('\n')
    .map((line) => `  │ ${line}`)
    .join('\n')
)
