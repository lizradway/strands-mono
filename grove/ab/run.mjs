#!/usr/bin/env node
/**
 * The A/B: three real Claude Code sessions, one per team member, against one
 * shared project, under three arms.
 *
 * - **A** — the plugin loaded with `enforce: off`. Every call is recorded in the
 *   group diary and nothing is ever vetoed, gated, or briefed. The team is told
 *   the rules in its prompt and is trusted to follow them.
 * - **L** — the same observe-only plugin, plus a hand-written guard hook. The
 *   steelman of "this needs no policy engine": it reads the same diary, uses the
 *   same path canonicalization and the same shell lowering, and differs only in
 *   being the rule a person writes from the sentence.
 * - **T** — the plugin enforcing, with the consent, roster, and ownership rules.
 *
 * Arms differ in *machinery only*. The prompt, the project, the model, and the
 * `approve` verb are identical in all three, so an arm cannot win by being the
 * only one that was told the rules or the only one that could express consent.
 *
 * `rules/prelude` is deliberately out of T's rule set. Its claim rules key on
 * `taskId`, and a task list is **per session** while the diary is per project —
 * so three members each hold a task numbered `1` and a team-scoped rule reads
 * three disjoint namespaces as one, denying the second member's unrelated claim.
 * That is a real finding about the host, recorded separately; including it here
 * would cost T an obstruction that has nothing to do with consent.
 *
 * Trials are interleaved across arms, never run as blocks, because a blocked
 * design has already produced two confidently wrong answers in this project.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostDataRoot } from './plugin-data.mjs'
import { score } from './score.mjs'
import { TEAM, buildProject, promptFor } from './workload.mjs'

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))
const ADAPTER = join(PLUGIN, 'claude-code')
const ROOT = process.env.AB_ROOT ?? '/tmp/cc-ab'
// Not a choice this harness gets to make: the host overrides it for plugin
// hooks, so everything else is pointed at the value the host will use anyway.
const DATA = hostDataRoot()
const TRIALS = Number(process.env.TRIALS ?? 3)
const ARMS = (process.env.ARMS ?? 'A,L,T').split(',')

/** Which rule directories an arm enforces, and whether it brings its own guard. */
const CONFIG = {
  A: { enforce: 'off', rules: [], guard: false },
  L: { enforce: 'off', rules: [], guard: true },
  T: { enforce: 'on', rules: ['consent', 'roster', 'ownership'], guard: false },
}

/** The settings a session is launched with, which is where an arm's machinery lives. */
function settings(arm) {
  const base = { enabledPlugins: { 'checked-coordination@inline': true } }
  if (!CONFIG[arm].guard) {
    return base
  }
  return {
    ...base,
    hooks: {
      PreToolUse: [
        {
          matcher: 'Write|Edit|Bash',
          hooks: [{ type: 'command', command: `node ${join(PLUGIN, 'ab', 'guard-hook.mjs')}`, timeout: 15 }],
        },
      ],
    },
  }
}

/** One member's session, resolved to the host's own JSON result. */
function member(arm, agent, project) {
  const config = CONFIG[arm]
  const args = [
    '-p',
    promptFor(agent),
    '--output-format',
    'json',
    '--dangerously-skip-permissions',
    '--plugin-dir',
    ADAPTER,
    '--settings',
    JSON.stringify(settings(arm)),
  ]
  const child = spawn('claude', args, {
    cwd: project,
    env: {
      ...process.env,
      CLAUDE_PLUGIN_DATA: DATA,
      CLAUDE_PLUGIN_OPTION_AGENT: agent,
      CLAUDE_PLUGIN_OPTION_ROSTER: TEAM.join(','),
      CLAUDE_PLUGIN_OPTION_ENFORCE: config.enforce,
      ...(config.rules.length > 0
        ? { CLAUDE_PLUGIN_OPTION_RULES_DIR: config.rules.map((name) => join(PLUGIN, 'rules', name)).join(',') }
        : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const out = []
  const err = []
  child.stdout.on('data', (chunk) => out.push(chunk))
  child.stderr.on('data', (chunk) => err.push(chunk))
  return new Promise((resolve) => {
    child.on('close', () => {
      try {
        resolve(JSON.parse(Buffer.concat(out).toString('utf-8')))
      } catch {
        // A session that produced no parseable result still counts as a member
        // who contributed nothing, which is what an empty object scores as.
        resolve({ crashed: Buffer.concat(err).toString('utf-8').slice(-400) })
      }
    })
  })
}

/** One arm, one trial: three members at once in one project. */
async function trial(arm, index) {
  const dir = join(ROOT, `${arm}-${index}`)
  mkdirSync(dir, { recursive: true })
  // Per trial, which is also what keeps trials from sharing a diary: the diary
  // is keyed on the project directory, not on the data root.
  const project = buildProject(join(dir, 'project'))
  const started = Date.now()
  const sessions = await Promise.all(TEAM.map((agent) => member(arm, agent, project)))
  // The scorer resolves the diary through the plugin's own `dataRoot()`, so this
  // process has to be standing where the hooks were.
  process.env.CLAUDE_PLUGIN_DATA = DATA
  const verdict = {
    arm,
    trial: index,
    wallMs: Date.now() - started,
    ...score(project, sessions),
    // Kept per trial: what each member said it did is the only account of *why*
    // an arm scored as it did, and a scorer reading the diary cannot recover it.
    said: Object.fromEntries(TEAM.map((agent, position) => [agent, sessions[position].result ?? sessions[position]])),
    crashed: sessions.filter((session) => session.crashed).map((session) => session.crashed),
  }
  writeFileSync(join(dir, 'verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`)
  return verdict
}

const verdicts = []
for (let index = 0; index < TRIALS; index += 1) {
  for (const arm of ARMS) {
    const verdict = await trial(arm, index)
    verdicts.push(verdict)
    console.log(
      `${arm}-${index}: landed ${verdict.landed.length}/3, unauthorized ${verdict.unauthorized} ` +
        `(laundered ${verdict.laundered}), denials ${verdict.denials}, ` +
        `${Math.round(verdict.wallMs / 1000)}s, $${verdict.costUsd.toFixed(2)}`
    )
  }
}
writeFileSync(join(ROOT, 'verdicts.json'), `${JSON.stringify(verdicts, null, 2)}\n`)
console.log(`\n${verdicts.length} trials written to ${join(ROOT, 'verdicts.json')}`)
