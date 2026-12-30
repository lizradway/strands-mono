/**
 * What `since` costs on the act that evaluates it, against `formerly`.
 *
 * The two arms are interleaved call-by-call, not run as blocks. Run as blocks,
 * whichever arm goes second is ~50 ms faster whichever rule it holds — the first
 * engine to start pays for the Dogwood wasm coming off disk and the second reads
 * it from the page cache. That artifact is larger than the difference being
 * measured, so a block design cannot see the operator at all.
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const CALLS = Number(process.argv[2] ?? 40)

const FORMERLY = `@id("no-double-claim")
@statement("This task id is already claimed.")
@scope("team")
forbid(principal, action == Action::"TaskUpdate", resource)
when { context.input.status == "in_progress" }
when temporal { formerly within 8h Action::"TaskUpdate"::response{ input.taskId: context.input.taskId, input.status: "in_progress" } };
`

const payload = (project, tool, input) =>
  JSON.stringify({ cwd: project, agent_id: 'w1', tool_name: tool, tool_input: input })

/** An arm is its own project, so the two resident engines do not share one. */
function arm(label, project, rewrite) {
  const dataDir = mkdtempSync(join(tmpdir(), 'since-cost-'))
  const rulesDir = mkdtempSync(join(tmpdir(), 'since-rules-'))
  cpSync(join(root, 'rules', 'prelude'), rulesDir, { recursive: true })
  if (rewrite) writeFileSync(join(rulesDir, '01-no-double-claim.dw'), rewrite)
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'), CLAUDE_PLUGIN_DATA: dataDir,
    CLAUDE_PLUGIN_OPTION_RULES_DIR: rulesDir, CLAUDE_PLUGIN_OPTION_RESIDENT: 'on' }
  for (let i = 0; i < 25; i += 1) {
    execFileSync('node', [join(root, 'claude-code', 'scripts', 'post-tool-use.mjs')],
      { input: payload(project, 'TaskUpdate', { taskId: `t${i}`, status: 'in_progress' }), env, encoding: 'utf-8' })
  }
  return { label, project, env, dataDir, rulesDir, claim: payload(project, 'TaskUpdate', { taskId: 'fresh', status: 'in_progress' }), ms: [] }
}

const decide = (a) => {
  const t = process.hrtime.bigint()
  execFileSync('node', [join(root, 'claude-code', 'scripts', 'pre-tool-use.mjs')], { input: a.claim, env: a.env, encoding: 'utf-8' })
  return Number(process.hrtime.bigint() - t) / 1e6
}

const arms = [arm('since', '/work/since-arm', null), arm('formerly', '/work/formerly-arm', FORMERLY)]
for (const a of arms) decide(a)
await new Promise((r) => setTimeout(r, 3000))

for (let i = 0; i < CALLS; i += 1) {
  for (const a of i % 2 === 0 ? arms : [...arms].reverse()) a.ms.push(decide(a))
}

console.log(`a claim decided against a 25-claim diary, resident, arms interleaved, ${CALLS} calls each\n`)
const medians = {}
for (const a of arms) {
  const sorted = a.ms.sort((x, y) => x - y)
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
  medians[a.label] = at(0.5)
  console.log(`${a.label.padEnd(10)} median ${at(0.5).toFixed(0).padStart(4)} ms   p95 ${at(0.95).toFixed(0).padStart(4)} ms   min ${at(0).toFixed(0).padStart(4)} ms`)
  spawn('pkill', ['-f', `engined.mjs ${a.project}`], { stdio: 'ignore' })
  rmSync(a.dataDir, { recursive: true, force: true })
  rmSync(a.rulesDir, { recursive: true, force: true })
}
const delta = medians.since - medians.formerly
console.log(`\nsince ${delta >= 0 ? 'costs' : 'saves'} ${Math.abs(delta).toFixed(0)} ms at the median (${((medians.since / medians.formerly - 1) * 100).toFixed(0)}%)`)
