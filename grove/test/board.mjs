/**
 * The board, end to end through the real hooks: what may be recorded, who it is
 * recorded under, and which teammate is ever shown it.
 *
 * Three properties are the whole of the gate, and each has an attack behind it:
 *
 * - **The subject resolves, or the finding is denied rather than kept.** Two
 *   findings about one thing under two names are two records nothing can line
 *   up, and a name recorded once is in the history for good.
 * - **The evidence is the author's own act.** A finding citing a teammate's work,
 *   or nothing at all, costs its reader a turn to discover there was nothing
 *   behind it.
 * - **The author is stamped.** A call that names someone else in `agent` is
 *   naming itself, which is the same law `approve` rests on.
 *
 * Then delivery, which is the half that can be got wrong without failing: a
 * finding has to reach the teammate whose own work touched its subject, reach
 * that teammate once, and reach nobody else — including its author.
 *
 * The hooks are invoked directly here, so what this asserts is the value each
 * one emits. That the host then shows it to the model is the host's behaviour,
 * verified by hand on Claude Code 2.1.228 like every other channel in this
 * plugin.
 *
 * Run from the plugin root: `node test/board.mjs`
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dataDir = mkdtempSync(join(tmpdir(), 'grove-board-data-'))
const project = mkdtempSync(join(tmpdir(), 'grove-board-'))

const env = {
  ...process.env,
  CLAUDE_PLUGIN_ROOT: join(root, 'claude-code'),
  CLAUDE_PLUGIN_DATA: dataDir,
  CLAUDE_PLUGIN_OPTION_RULES_DIR: join(root, 'rules', 'prelude'),
  // Decided in-process: a resident engine left by another harness must not
  // answer for the rule set this one names.
  CLAUDE_PLUGIN_OPTION_RESIDENT: 'off',
}

const SUBJECT = 'src/billing/rates.ts'
const OTHER = 'README.md'

mkdirSync(join(project, 'src', 'billing'), { recursive: true })
writeFileSync(join(project, SUBJECT), 'export const BASE_RATE = 0.05\n')
writeFileSync(join(project, OTHER), '# rates\n')

let failures = 0

function report(passed, line, note) {
  failures += passed ? 0 : 1
  console.log(`  ${passed ? '✓' : '✗'} ${line}${note ? `  — ${note}` : ''}`)
}

function hook(script, input, overrides) {
  return execFileSync('node', [join(root, 'claude-code', 'scripts', script)], {
    input: JSON.stringify({ cwd: project, ...input }),
    env: { ...env, ...overrides },
    encoding: 'utf-8',
  })
}

/** One call through both hooks, as the host runs them: the verdict, then the note. */
function call(agent, tool, toolInput, overrides) {
  const payload = { agent_id: agent, tool_name: tool, tool_input: toolInput }
  const before = hook('pre-tool-use.mjs', payload, overrides)
  const decision = before ? JSON.parse(before).hookSpecificOutput : undefined
  if (decision?.permissionDecision === 'deny') {
    return { allowed: false, reason: decision.permissionDecisionReason }
  }
  const after = hook('post-tool-use.mjs', payload, overrides)
  return { allowed: true, note: after ? JSON.parse(after).hookSpecificOutput?.additionalContext : undefined }
}

/** What the brief puts in front of one member. */
function brief(agent, overrides) {
  const out = hook('brief.mjs', { agent_id: agent, prompt: 'work the list' }, overrides)
  return out ? (JSON.parse(out).hookSpecificOutput?.additionalContext ?? '') : ''
}

/** The group diary as the hooks have left it. */
async function diary() {
  process.env.CLAUDE_PLUGIN_DATA = dataDir
  const { diaryPath, read } = await import(join(root, 'lib', 'diary.mjs'))
  return read(diaryPath(project))
}

const finding = (over) => ({
  subject: SUBJECT,
  claim: 'the suite reads the base rate from here, so the key cannot be renamed',
  evidence: SUBJECT,
  body: 'test/rates.test.mjs imports BASE_RATE by name. Renaming it passes typecheck and fails the suite.',
  ...over,
})

console.log('\n— nothing can be recorded about a subject the team has no name for')

// alice does enough to have an act of her own to cite, and the diary gets the
// `rates.ts` write that every subject and evidence check below resolves against.
call('alice', 'claim', { taskId: '1' })
call('alice', 'Edit', { file_path: SUBJECT })

const invented = call('alice', 'record_finding', finding({ subject: 'the rates module' }))
report(!invented.allowed, 'a subject that resolves to nothing is refused')
report(
  /name the file or the task you mean/i.test(invented.reason ?? ''),
  'and the refusal says how to record it again',
  (invented.reason ?? '').slice(0, 60)
)
report(
  !(await diary()).some((event) => event.input?.subject === 'the rates module'),
  'denied, not recorded: the unresolved name is nowhere in the diary'
)

const escaped = call('alice', 'record_finding', finding({ subject: '/etc/hosts' }))
report(!escaped.allowed, 'a path outside the project does not resolve either')

const byTask = call('alice', 'record_finding', finding({ subject: '1', evidence: '1' }))
report(byTask.allowed, 'a task id on the shared list resolves, because the host minted it')

console.log('\n— nothing can be recorded that cites an act its author did not perform')

const unbacked = call('alice', 'record_finding', finding({ evidence: 'I read the suite' }))
report(!unbacked.allowed, 'evidence that matches no act of the author’s is refused')
report(
  (unbacked.reason ?? '').includes(SUBJECT),
  'and the refusal lists acts she could have cited',
  (unbacked.reason ?? '').slice(-80)
)

call('bob', 'claim', { taskId: '2' })
call('bob', 'Edit', { file_path: OTHER })
const borrowed = call('alice', 'record_finding', finding({ evidence: OTHER }))
report(!borrowed.allowed, 'a teammate’s act is not evidence for alice’s finding')

const backed = call('alice', 'record_finding', finding())
report(backed.allowed, 'a file she wrote herself is', 'the whole of what the gate asks')

const events = await diary()
const recorded = events.filter((event) => event.tool === 'record_finding')
const latest = recorded.at(-1)
report(recorded.length === 2, `only the admitted findings are in the diary: ${recorded.length}`)
report(typeof latest.id === 'string' && latest.id.length === 8, 'each diary event carries an id a later act can cite')

const byId = call('alice', 'record_finding', finding({ evidence: latest.id, claim: 'cited by event id' }))
report(byId.allowed, 'the event id the diary stamped is citable too')

console.log('\n— the author is stamped, never supplied')

const impersonated = call('alice', 'record_finding', finding({ agent: 'bob', claim: 'signed in bob’s name' }))
report(impersonated.allowed, 'a finding naming someone else in `agent` is not refused')
report(
  (await diary()).find((event) => event.input?.claim === 'signed in bob’s name')?.agent === 'alice',
  'because it is recorded under its caller regardless of what it claimed'
)

console.log('\n— the engine is never given the prose')

const { TOOL_SPECS, actionSchema } = await import(join(root, 'lib', 'catalog.mjs'))
const spec = TOOL_SPECS.find((candidate) => candidate.name === 'record_finding')
report(!Object.keys(spec.inputSchema.json.properties).includes('body'), '`body` is not a field in the action schema')
report(!/\bbody\b/.test(actionSchema()), 'so no rule can name it even by mistake')
report(
  typeof (await diary()).find((event) => event.tool === 'record_finding')?.input?.body === 'string',
  'while the diary keeps it, because a teammate is the one who reads it'
)

console.log('\n— a finding is mined into a rule of advice, and the engine qualifies it')

const { isFinding, mine, ruleDir } = await import(join(root, 'lib', 'findings.mjs'))
const pathRule = mine({ id: 'abcd1234', by: 'alice', subject: SUBJECT, claim: 'one line', body: 'the prose' }, 'path')
report(pathRule.includes('@status("advice")'), 'the rule it compiles to is in the advice tier', 'so it refuses nothing')
report(isFinding('record_finding:abcd1234'), 'and its id says it came from the board, not from a rule file')
report(
  pathRule.includes('context.input.file_path == "' + SUBJECT + '"'),
  'the subject becomes the condition, verbatim',
  'it is already canonical, which is what the subject gate is for'
)
report(
  pathRule.includes('one line') && pathRule.includes('the prose'),
  'the claim and the body become the statement, which nothing reads'
)
report(
  pathRule.includes('unless { principal == User::"alice" }'),
  'and the author is excluded by name, in the policy itself'
)
const taskRule = mine({ id: 'ef567890', by: 'alice', subject: '1', claim: 'one line', body: '' }, 'task')
report(
  taskRule.includes('context.input.taskId ==') && !taskRule.includes('file_path'),
  'a finding about a task compiles over the task acts instead',
  'the field a condition reads is declared on some actions and not others'
)
report(ruleDir(project, await diary()).length > 0, 'the board is written out as a rule directory the engine loads')

console.log('\n— a finding reaches the teammate whose own work reaches its subject')

const onContact = call('bob', 'Edit', { file_path: SUBJECT })
report(onContact.allowed, 'bob edits the file alice left a finding about')
report(
  (onContact.note ?? '').includes('alice found this about'),
  'and is shown it, named to its author',
  onContact.note?.slice(0, 60)
)
report((onContact.note ?? '').includes('not a rule'), 'said outright not to be a rule')
report(
  (onContact.note ?? '').includes('passes typecheck and fails the suite'),
  'with the prose the engine never saw'
)
report(
  (onContact.note ?? '').startsWith('Advisory:') && (onContact.note ?? '').includes('nothing was blocked'),
  'delivered as advice, in the same words as a hand-written advisory',
  'one channel, so a finding cannot read as a refusal'
)

const again = call('bob', 'Edit', { file_path: SUBJECT })
report(
  !(again.note ?? '').includes('alice found this about'),
  'delivered once: the second edit of the same file repeats nothing'
)

const elsewhere = call('carol', 'claim', { taskId: '3' })
report(!(elsewhere.note ?? '').includes('alice found this about'), 'carol, whose work has not reached it, is shown nothing')

const own = call('alice', 'Edit', { file_path: SUBJECT })
report(!(own.note ?? '').includes('alice found this about'), 'and its author is never handed her own finding back')

console.log('\n— the brief says what is waiting, and not what it says')

const bobsBrief = brief('bob')
report(bobsBrief.includes('What your teammates have found'), 'the board has a section of its own')
report(bobsBrief.includes(`\`${SUBJECT}\``) && bobsBrief.includes('alice'), 'naming the subject and who found it')
report(
  !bobsBrief.includes('passes typecheck and fails the suite'),
  'and not the body: a brief fires before a member has touched anything, so there is nothing yet to qualify on'
)
report(!brief('alice').includes('What your teammates have found'), 'alice’s own brief does not list her own findings')

console.log('\n— with the board off, findings are still written and still checked')

const off = { CLAUDE_PLUGIN_OPTION_BOARD: 'off' }
const written = call('carol', 'record_finding', finding({ subject: '3', evidence: '3', claim: 'board off' }), off)
report(written.allowed, 'carol can still record one')
report(
  !call('bob', 'claim', { taskId: '3' }, off).note?.includes('carol found this about'),
  'and nobody is shown it, which is the only thing the option changes'
)
report(
  !call('alice', 'record_finding', finding({ subject: 'nowhere at all' }, off), off).allowed,
  'the subject gate still refuses, so the two arms’ diaries stay comparable'
)
report(!brief('bob', off).includes('What your teammates have found'), 'and the brief carries no index')

rmSync(dataDir, { recursive: true, force: true })
rmSync(project, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
