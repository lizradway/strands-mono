/**
 * The verbs the plugin mints itself, end to end: published by a real MCP server
 * over real stdio, then decided by the real hooks under the names the host
 * actually delivers.
 *
 * Two things are under test, and the second is the one that was missing. The
 * server half checks that the catalog's own schema reaches the wire unaltered
 * and *without* the stamped `agent` field — a server that offered it would be
 * inviting the model to name its own approver, or to release on someone else's
 * behalf. The hook half checks that
 * `mcp__plugin_checked-coordination_verbs__approve` decides identically to bare
 * `approve`: the rules name the act, and the transport that carried it is the
 * host boundary's problem, not the rule author's.
 *
 * Run from the plugin root: `node test/verbs-server.mjs`
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { ACTOR } from '../lib/catalog.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

/** The name a plugin-provided MCP tool arrives under, as the host composes it. */
const SERVED = 'mcp__plugin_checked-coordination_verbs__approve'
const SERVED_RELEASE = 'mcp__plugin_checked-coordination_verbs__release'
const SERVED_CLAIM = 'mcp__plugin_checked-coordination_verbs__claim'
const SERVED_COMPLETE = 'mcp__plugin_checked-coordination_verbs__complete'

const PROTECTED = 'src/billing/rates.ts'

let failures = 0

function report(passed, line, note) {
  failures += passed ? 0 : 1
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${line}${note ? `  (${note})` : ''}`)
}

console.log('— the server publishes the catalog spec verbatim')

const client = new Client({ name: 'verbs-server-test', version: '0.1.0' })
await client.connect(
  new StdioClientTransport({ command: 'node', args: [join(root, 'claude-code', 'scripts', 'verbs-server.mjs')] })
)

const { tools } = await client.listTools()
const names = tools.map((candidate) => candidate.name).sort()
const tool = tools.find((candidate) => candidate.name === 'approve')
const releaseTool = tools.find((candidate) => candidate.name === 'release')
const claimTool = tools.find((candidate) => candidate.name === 'claim')
const findingTool = tools.find((candidate) => candidate.name === 'record_finding')
report(
  JSON.stringify(names) === JSON.stringify(['approve', 'claim', 'complete', 'record_finding', 'release']),
  `tools/list -> ${names.join(', ')}`,
  'only the verbs whose calling is the whole of them'
)
report(
  JSON.stringify(tool.inputSchema.required?.slice().sort()) === JSON.stringify(['for_agent', 'target']),
  `approve requires ${tool.inputSchema.required?.join(', ')}`,
  'what is approved, and who may do it'
)
report(
  JSON.stringify(releaseTool.inputSchema.required) === JSON.stringify(['taskId']),
  `release requires ${releaseTool.inputSchema.required?.join(', ')}`,
  'the task, and nothing about who is putting it down'
)
report(
  JSON.stringify(claimTool.inputSchema.required) === JSON.stringify(['taskId']),
  `claim requires ${claimTool.inputSchema.required?.join(', ')}`,
  'the task, and nothing about who is taking it up'
)
report(
  JSON.stringify(findingTool.inputSchema.required) === JSON.stringify(['subject', 'claim', 'evidence']),
  `record_finding requires ${findingTool.inputSchema.required?.join(', ')}`,
  'what it is about, what it says, and the act of its own that backs it'
)
// The prose field is the mirror of the stamped one: `body` is on the wire and in no
// rule's reach, `agent` is in a rule's reach and on no wire.
report(
  'body' in findingTool.inputSchema.properties && !findingTool.inputSchema.required.includes('body'),
  '`body` is published and optional',
  'a teammate reads it; the engine is never given it'
)
for (const published of [tool, releaseTool, claimTool, findingTool]) {
  report(
    !(ACTOR in published.inputSchema.properties),
    `${ACTOR} is absent from the published ${published.name} schema`,
    'the gate stamps it'
  )
  report(published.annotations?.readOnlyHint === true, `${published.name} declared read-only`, 'it performs nothing')
}

const called = await client.callTool({ name: 'approve', arguments: { target: PROTECTED, for_agent: 'w1' } })
report(!called.isError && /w1 may change/.test(called.content[0].text), `tools/call -> ${called.content[0].text}`)

const missing = await client.callTool({ name: 'approve', arguments: { target: PROTECTED } })
report(missing.isError === true, 'tools/call without for_agent -> isError', 'an approval names its beneficiary')

const released = await client.callTool({ name: 'release', arguments: { taskId: 't1' } })
report(
  !released.isError && /not completing it/.test(released.content[0].text),
  `tools/call -> ${released.content[0].text}`,
  'the reply says what a release is not'
)

const unminted = await client.callTool({ name: 'TaskUpdate', arguments: { taskId: 't1' } })
report(unminted.isError === true, 'tools/call TaskUpdate -> isError', 'the server does not shadow a host tool')

await client.close()

console.log('\n— the served name decides the same as the bare one')

const dataDir = mkdtempSync(join(tmpdir(), 'grove-served-'))
const env = {
  ...process.env,
  CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'),
  CLAUDE_PLUGIN_DATA: dataDir,
  // Prelude, consent, and roster together: the realistic install, and the one
  // where a served `approve` has to clear two rules rather than one.
  CLAUDE_PLUGIN_OPTION_RULES_DIR: [
    join(root, 'rules', 'prelude'),
    join(root, 'rules', 'consent'),
    join(root, 'rules', 'roster'),
  ].join(','),
  CLAUDE_PLUGIN_OPTION_ROSTER: 'nick,jimmy',
}
const project = '/work/project'

function hook(script, input) {
  return execFileSync('node', [join(root, 'claude-code', 'scripts', script)], {
    input: JSON.stringify({ cwd: project, ...input }),
    env,
    encoding: 'utf-8',
  })
}

function call(agent, toolName, toolInput, expected, note) {
  const payload = { agent_id: agent, tool_name: toolName, tool_input: toolInput }
  const out = hook('pre-tool-use.mjs', payload)
  const decision = out ? JSON.parse(out).hookSpecificOutput.permissionDecision : 'allow'
  report(decision === expected, `${agent} ${toolName} -> ${decision}`, note)
  if (decision === 'allow') {
    hook('post-tool-use.mjs', payload)
  }
}

call('w1', 'TaskUpdate', { taskId: 't1', status: 'in_progress' }, 'allow', 'w1 has work of its own')
call('w1', 'Edit', { file_path: PROTECTED }, 'deny', 'nobody has approved it')
call('nick', SERVED, { target: PROTECTED, for_agent: 'w1' }, 'allow', 'the served verb is gated as `approve`')
call('w1', 'Edit', { file_path: PROTECTED }, 'allow', 'and recorded as `approve`, so the rule reads it')

// The normalization is a rename, not a bypass: an off-roster agent calling the
// served name is refused exactly as it would be calling the bare one.
call('mallory', SERVED, { target: 'src/other.ts', for_agent: 'mallory' }, 'deny', 'mallory is not on the roster')
call('mallory', 'approve', { target: 'src/other.ts', for_agent: 'mallory' }, 'deny', 'and under either name')

// `release` arrives over the same transport and is normalized the same way, so a
// claim rule written about the bare verb governs the served one.
call('mallory', SERVED_RELEASE, { taskId: 't1' }, 'deny', 'mallory holds nothing to release')
call('w1', SERVED_RELEASE, { taskId: 't1' }, 'allow', 'w1 holds t1 and the served verb puts it down')
call('w2', 'TaskUpdate', { taskId: 't1', status: 'in_progress' }, 'allow', 'so a teammate can take it up')

console.log('\n— a minted claim is the host task act, for every rule that reads one')

// The claim verbs exist because a teammate is not reliably granted the host's
// task tools, so these decide against rules written only about `TaskUpdate` —
// which is the whole claim of the lowering.
call('w3', SERVED_CLAIM, { taskId: 't7' }, 'allow', 'a free task, taken up through the minted verb')
call('w4', SERVED_CLAIM, { taskId: 't7' }, 'deny', 'no-double-claim reads the lowered act')
call('w4', SERVED_COMPLETE, { taskId: 't7' }, 'deny', 'not w4’s claim to close')
call('w3', 'Write', { file_path: 'src/schedule.ts' }, 'allow', 'claim-before-edit is satisfied by a minted claim')
call('w3', SERVED_COMPLETE, { taskId: 't7' }, 'allow', 'w3 closes the claim it holds')
// Completing is not releasing: only `release` reopens a task id, so a finished
// task stays held rather than becoming claimable again.
call('w4', SERVED_CLAIM, { taskId: 't7' }, 'deny', 'a completed task is not a free one')
call('w3', SERVED_RELEASE, { taskId: 't7' }, 'allow', 'w3 can still put it down')
call('w4', SERVED_CLAIM, { taskId: 't7' }, 'allow', 'and then it is free')

rmSync(dataDir, { recursive: true, force: true })

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
