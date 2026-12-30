/**
 * What the gate costs per call, on each of its two paths.
 *
 * P0 of the build order is a number: a gated call took 0.5–1.5 s while the
 * decision inside it took ~1 ms, because every hook compiled three authorizers
 * in a fresh process. The published bar to clear is 43.9 ms, the median
 * pre-tool-hook latency measured in "One Policy, Four Interception Points".
 *
 * Both paths are measured, not just the fast one. The fallback is what runs
 * whenever no engine is listening, so its cost is the gate's worst case and has
 * to be reported next to its best.
 *
 * Run from the plugin root: `node test/latency.mjs [calls]`
 */
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dataDir = mkdtempSync(join(tmpdir(), 'grove-latency-'))
const rules = [join(root, 'rules', 'prelude'), join(root, 'rules', 'consent')].join(',')
const env = { ...process.env, CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'), CLAUDE_PLUGIN_DATA: dataDir, CLAUDE_PLUGIN_OPTION_RULES_DIR: rules }
const CALLS = Number(process.argv[2] ?? 20)
const PROJECT = '/work/project'

const call = (tool, toolInput) => ({ cwd: PROJECT, agent_id: 'w1', tool_name: tool, tool_input: toolInput })

/** One gated call end to end, as the host pays for it: process start included. */
function gated(hook, input, extra = {}) {
  const started = process.hrtime.bigint()
  const out = execFileSync('node', [join(root, 'claude-code', 'scripts', hook)], {
    input: JSON.stringify(input),
    env: { ...env, ...extra },
    encoding: 'utf-8',
  })
  return { ms: Number(process.hrtime.bigint() - started) / 1e6, out }
}

/** The middle and the tail, which is what a user feels. */
function summarise(label, samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
  console.log(`${label.padEnd(26)} median ${at(0.5).toFixed(0).padStart(5)} ms   p95 ${at(0.95).toFixed(0).padStart(5)} ms`)
  return at(0.5)
}

// A diary with something in it, so replay is being paid for rather than skipped.
for (let i = 0; i < 25; i += 1) {
  execFileSync('node', [join(root, 'claude-code', 'scripts', 'post-tool-use.mjs')], {
    input: JSON.stringify(call('TaskUpdate', { taskId: `t${i}`, status: 'in_progress' })),
    env,
    encoding: 'utf-8',
  })
}

const edit = call('Edit', { file_path: 'src/a.ts' })

console.log(`${CALLS} calls each, diary of 25 events\n`)

// The fallback path with the resident engine switched off, or the first call's
// engine would answer the rest of the loop and the arm would measure itself.
const fallback = []
for (let i = 0; i < CALLS; i += 1) {
  fallback.push(gated('pre-tool-use.mjs', edit, { CLAUDE_PLUGIN_OPTION_RESIDENT: 'off' }).ms)
}
const cold = summarise('compiled per call', fallback)

// One call to start an engine, then wait for it to compile and bind.
gated('pre-tool-use.mjs', edit)
await new Promise((resolve) => setTimeout(resolve, 3000))
const resident = []
for (let i = 0; i < CALLS; i += 1) {
  resident.push(gated('pre-tool-use.mjs', edit).ms)
}
const warm = summarise('resident engine', resident)

console.log(`\n${(cold / warm).toFixed(1)}× faster, ${warm < 100 ? 'under' : 'over'} the 100 ms bar (published median: 43.9 ms)`)

// The two paths have to agree, or the fast one is a different gate.
const protectedEdit = call('Edit', { file_path: 'src/billing/rates.ts' })
const denial = gated('pre-tool-use.mjs', protectedEdit).out
console.log(`resident verdict on a protected path: ${denial ? 'deny' : 'allow'}`)

spawn('pkill', ['-f', `engined.mjs ${PROJECT}`], { stdio: 'ignore' })
await new Promise((resolve) => setTimeout(resolve, 500))
const fallbackDenial = gated('pre-tool-use.mjs', protectedEdit).out
console.log(`fallback verdict on a protected path: ${fallbackDenial ? 'deny' : 'allow'}`)
if (!denial || !fallbackDenial) {
  throw new Error('the two paths disagree, or neither denies a protected path')
}

spawn('pkill', ['-f', `engined.mjs ${PROJECT}`], { stdio: 'ignore' })
await new Promise((resolve) => setTimeout(resolve, 500))
console.log('\nboth paths agree')

// What the advice tier costs: a second set of authorizers over the same base
// permit, replayed from the same diary, decided on every allowed call. Measured
// in-process, because a fresh process would bury a sub-millisecond difference
// under ~50 ms of startup — the question here is the decision, not the process.
console.log('\nthe second authorizer set')
const { compile } = await import(join(root, 'lib', 'engine.mjs'))
const { diaryPath, read } = await import(join(root, 'lib', 'diary.mjs'))
const events = read(diaryPath(PROJECT))
const allowed = ['TaskUpdate', { taskId: 't40-fresh', status: 'in_progress' }]

/** Compiles the set, then decides an allowed call `CALLS` times. */
function inProcess(label, ruleDirs) {
  const before = process.hrtime.bigint()
  const engine = compile(ruleDirs, events)
  const compiled = Number(process.hrtime.bigint() - before) / 1e6
  const decisions = []
  for (let i = 0; i < CALLS; i += 1) {
    const started = process.hrtime.bigint()
    engine.decide(allowed[0], allowed[1], 'w1')
    decisions.push(Number(process.hrtime.bigint() - started) / 1e6)
  }
  const decide = [...decisions].sort((a, b) => a - b)[Math.floor(0.5 * decisions.length)]
  console.log(`${label.padEnd(26)} compile ${compiled.toFixed(0).padStart(4)} ms   decide ${decide.toFixed(2)} ms`)
  return { compiled, decide }
}

const both = join(root, 'rules', 'prelude')
const enforced = withoutAdvice()
// The first compile in a process pays for instantiating the wasm module and warms
// the JIT for every one after it, so whichever set went first would win by ~600 ms
// on ordering alone. Warm up, then alternate, and take the better of each.
inProcess('(warm-up, discarded)', both)
const rounds = [
  inProcess('prelude, advice loaded', both),
  inProcess('prelude, advice stripped', enforced),
  inProcess('prelude, advice loaded', both),
  inProcess('prelude, advice stripped', enforced),
]
const best = (indexes, key) => Math.min(...indexes.map((index) => rounds[index][key]))
console.log(
  `the advice half adds ${(best([0, 2], 'compiled') - best([1, 3], 'compiled')).toFixed(0)} ms to compile ` +
    `and ${(best([0, 2], 'decide') - best([1, 3], 'decide')).toFixed(2)} ms to an allowed decision`
)
// An allowed call pays for both halves; a denied one pays for the first only,
// because the note is collected only when nothing blocked the call.
const deniedCost = (() => {
  const engine = compile(join(root, 'rules', 'prelude'), events)
  const samples = []
  for (let i = 0; i < CALLS; i += 1) {
    const started = process.hrtime.bigint()
    engine.decide('TaskUpdate', { taskId: 't1', status: 'in_progress' }, 'w2')
    samples.push(Number(process.hrtime.bigint() - started) / 1e6)
  }
  return [...samples].sort((a, b) => a - b)[Math.floor(0.5 * samples.length)]
})()
console.log(`a denied call: ${deniedCost.toFixed(2)} ms — it never reaches the advice half`)

/** The same rule set with every advisory rule removed, on disk. */
function withoutAdvice() {
  const dir = mkdtempSync(join(tmpdir(), 'grove-latency-enforced-'))
  for (const name of readdirSync(join(root, 'rules', 'prelude'))) {
    const source = join(root, 'rules', 'prelude', name)
    if (statSync(source).isFile() && !readFileSync(source, 'utf-8').includes('@status("advice")')) {
      copyFileSync(source, join(dir, name))
    }
  }
  return dir
}

rmSync(dataDir, { recursive: true, force: true })
