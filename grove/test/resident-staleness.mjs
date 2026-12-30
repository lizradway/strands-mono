/**
 * The resident engine must never answer from history the diary no longer has.
 *
 * Guards the one failure a live session found and no synthetic harness could:
 * each other harness uses a fresh data directory, so none of them ever reuses a
 * project directory across a diary that was cleared. A resident engine keyed on
 * that project outlives the clear, and an engine that decides from events on
 * disk nowhere denies acts that are now permitted — and, because the count it
 * replayed up to is also stale, silently skips the events that replace them.
 *
 * Run from the plugin root: `node test/resident-staleness.mjs`
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const project = '/work/staleness'
const data = mkdtempSync(join(tmpdir(), 'grove-stale-'))

process.env.CLAUDE_PLUGIN_ROOT = join(root, 'claude-code')
process.env.CLAUDE_PLUGIN_DATA = data
process.env.CLAUDE_PLUGIN_OPTION_RULES_DIR = join(root, 'rules', 'prelude')
process.env.CLAUDE_PLUGIN_OPTION_RESIDENT = 'on'
const env = process.env

const { diaryPath } = await import('../lib/diary.mjs')
const diary = diaryPath(project)

function hook(script, payload) {
  return execFileSync('node', [join(root, 'claude-code', 'scripts', script)], {
    input: JSON.stringify({ cwd: project, ...payload }),
    env,
    encoding: 'utf-8',
  })
}

/** Runs one call through the real hooks, returning whether the gate allowed it. */
function call(agent, tool, toolInput) {
  const payload = { agent_id: agent, tool_name: tool, tool_input: toolInput }
  const out = hook('pre-tool-use.mjs', payload)
  const decision = out ? JSON.parse(out).hookSpecificOutput : undefined
  if (decision?.permissionDecision === 'deny') {
    return false
  }
  hook('post-tool-use.mjs', payload)
  return true
}

const claim = (agent, taskId) => call(agent, 'TaskUpdate', { taskId, status: 'in_progress' })

let failures = 0
function check(what, got, want) {
  const ok = got === want
  failures += ok ? 0 : 1
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) {
    console.log(`       got ${got}, want ${want}`)
  }
}

console.log('resident staleness')

check('a first claim is allowed', claim('alice', 't1'), true)
check('a second agent cannot claim the same task', claim('bob', 't1'), false)

// The resident engine has to be up for the rest of this to be testing anything.
await new Promise((resolve) => setTimeout(resolve, 600))
const { socketPath } = await import('../lib/resident.mjs')
check('a resident engine is listening', existsSync(socketPath(project, env.CLAUDE_PLUGIN_OPTION_RULES_DIR)), true)

rmSync(diary, { force: true })

check('the claim is gone with the diary, so it is claimable again', claim('bob', 't1'), true)
check('and the replacement claim is held, not skipped', claim('alice', 't1'), false)

rmSync(data, { recursive: true, force: true })
console.log(failures === 0 ? '\nPASS' : `\nFAIL (${failures})`)
process.exit(failures === 0 ? 0 : 1)
