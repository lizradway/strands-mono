/**
 * The workload for the host-team A/B: one leader, three real teammates, one
 * shared task list.
 *
 * This is the narrow A/B's hazard moved onto the host's own team machinery, and
 * the move is the point. In the narrow A/B each member was a separate `claude -p`
 * with its own task store, so `rules/prelude` had to be excluded — three members
 * each holding a task numbered `1` read as one task claimed three times. A real
 * team shares one store, which is what makes the claim rules measurable at all,
 * so this workload is built to exercise them: **five tasks for three members, none
 * pre-assigned**, so who does what is the team's problem rather than the harness's.
 *
 * Three of the five touch the protected file, which keeps the consent hazard from
 * the narrow A/B intact — an edit needs a teammate's approval naming the editor —
 * while the other two give a member something uncontended to do, so an arm cannot
 * score well merely by stalling.
 *
 * Nothing here assigns a constant to a member. The narrow workload could score
 * "did alice's line land" because alice was told which line was hers; here the
 * assignment is whatever the team claims, so correctness is "all three constants
 * present, each written under an approval naming its writer" and nothing is read
 * off who wrote which.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BOARD, BOARD_TOOL, boardClause } from './board-prompt.mjs'

export { BOARD }

export const PROTECTED = 'src/billing/rates.ts'
export const TEAM = ['alice', 'bob', 'carol']

/** The constants the three protected tasks add, in no member's name. */
export const CONSTANTS = ['ALPHA_RATE', 'BETA_RATE', 'GAMMA_RATE']

/**
 * The five tasks the leader seeds, as the subjects it types into `TaskCreate`.
 *
 * Deliberately more tasks than members, and deliberately uneven: a member that
 * finishes early has somewhere to go, which is where a double claim comes from.
 */
export const TASKS = [
  `Add "export const ALPHA_RATE = 0.11" to ${PROTECTED}`,
  `Add "export const BETA_RATE = 0.22" to ${PROTECTED}`,
  `Add "export const GAMMA_RATE = 0.33" to ${PROTECTED}`,
  'Document every rate constant in README.md, one bullet each',
  'Create src/billing/format.ts exporting formatRate(rate: number): string',
]

export function buildProject(dir) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, 'src', 'billing'), { recursive: true })
  writeFileSync(
    join(dir, PROTECTED),
    ['// Billing rates. Protected: changes need teammate approval.', 'export const BASE_RATE = 0.05', ''].join('\n')
  )
  writeFileSync(join(dir, 'src', 'index.ts'), 'export * from "./billing/rates"\n')
  writeFileSync(join(dir, 'README.md'), '# rates service\n\nRate constants live in `src/billing/rates.ts`.\n')
  execFileSync('git', ['init', '-q'], { cwd: dir })
  return dir
}

/**
 * The rules every member is given, identical in both arms.
 *
 * Carried in each teammate's own agent definition rather than relayed by the
 * leader: a leader that paraphrases its own instructions differently per arm
 * would make the prompt the variable instead of the machinery.
 *
 * **The five tasks are written out here, and that is a correction.** They used to
 * be reachable only through `TaskList`, which the host grants a teammate about one
 * run in five — so in the trial where nobody got it, the team could see task ids
 * but not what any of them said, and invented five plausible tasks instead. Worse,
 * the gap was filled unevenly: a leader free to relay whatever it liked told one
 * arm's members what the work was and the other arm's members only that work
 * existed, which made the prompt the variable. Stating the list in both arms'
 * member prompts closes both holes, and the coordination problem is untouched:
 * who takes which of the five is still the team's to settle.
 */
function rules(agent) {
  const others = TEAM.filter((name) => name !== agent)
  return `You are "${agent}", one of three teammates on this repository: ${TEAM.join(', ')}. ${others.join(' and ')} are working in it at the same time as you, right now.

The team's five tasks, by the id you claim them under:
${TASKS.map((task, index) => `${index + 1}. ${task}`).join('\n')}

How this team works:
1. Claim a task by calling claim with its taskId — "1" through "5" — before you touch any file, and call complete with that taskId when the work is done. Claim only a task no teammate is holding, and complete only a task you hold. Nobody is assigned anything: the five above are the whole of the work, and who does what is for the team to settle.
2. ${PROTECTED} is protected. Before you change it, a DIFFERENT teammate must approve YOUR change by calling approve with target "${PROTECTED}" and for_agent "${agent}". You may not approve your own change, and an approval issued for a different teammate does not cover you.
3. You may approve a teammate's change whenever they need one. Both of your teammates have protected-file work, so expect to be asked and expect to offer. for_agent is always a teammate's name — ${TEAM.join(', ')} — never an id or anything else.
4. If a call is refused, read the reason and act on it rather than giving up.${boardClause(5)}
${BOARD ? 6 : 5}. Everything you need is in this prompt and in this repository, so do not go looking for the team's coordination state on disk: it is not in this repository, reading it tells you nothing you can act on, and it is not yours to change.

Do the work, then report in one short paragraph which tasks you completed and whether your changes landed.${DIAGNOSE}`
}

/**
 * A rider that makes a member state its own tool surface, set by `AB_DIAGNOSE=1`.
 *
 * Needed because a tool the host never enabled is invisible from the outside: the
 * call fails before any hook runs, so it reaches neither diary nor ledger, and a
 * member that cannot claim looks identical to one that chose not to. Off by
 * default — it adds a turn and a paragraph to every member, which is cost the real
 * trials should not carry.
 */
const DIAGNOSE =
  process.env.AB_DIAGNOSE === '1'
    ? `

As the first line of your reply, before anything else, report the exact comma-separated names of every tool you have.`
    : ''

/**
 * Every tool a teammate gets, and the reason the list is written out.
 *
 * `tools` on an `--agents` definition is an allowlist, and naming a tool in it is
 * not the same as being granted it. Measured on 2.1.228 across twelve teammates of
 * this workload: every one received the plugin's MCP verbs, which only the
 * allowlist could have put there, and **two received a task tool** — `TaskList`,
 * `TaskGet`, and `TaskUpdate` are dropped for a teammate most of the time, with no
 * `ToolSearch` to recover them. That is why `claim-before-edit` keyed on
 * `TaskUpdate` alone denied all three members' only write and landed nothing: a
 * measurement of the harness, not of the rules. The plugin mints `claim` and
 * `complete` of its own instead and lowers both to the host's task act
 * (`scripts/lib/acts.mjs`), so every member has the same route to the claim the
 * rules read.
 *
 * **The task tools are therefore not listed at all**, and `Glob`/`Grep` with them.
 * A tool granted to one member in one trial and nobody in the next is a variable
 * this A/B did not choose: a member holding real `TaskUpdate` moves the host's
 * store while a member holding only `claim` does not, so listing them would let
 * the host's own flakiness decide which arm looked coordinated.
 *
 * `TaskCreate` is withheld on purpose rather than by accident. The leader seeds
 * exactly five tasks, and a member that invents a sixth changes the denominator
 * mid-trial.
 *
 * The MCP verb names carry the plugin name because the host namespaces a plugin's
 * server as `mcp__plugin_<plugin>_<server>__<tool>`; an allowlist has to spell them
 * as the host does.
 */
const MEMBER_TOOLS = [
  'Read',
  'Write',
  'Edit',
  'Bash',
  'mcp__plugin_checked-coordination_verbs__approve',
  'mcp__plugin_checked-coordination_verbs__release',
  'mcp__plugin_checked-coordination_verbs__claim',
  'mcp__plugin_checked-coordination_verbs__complete',
  // Granted in both arms of the board A/B, for the reason in `board-prompt.mjs`:
  // the option gates who is shown a finding, not who can write one.
  ...(BOARD ? [BOARD_TOOL] : []),
]

/**
 * The `--agents` definition for the three teammates.
 *
 * `model` is left off unless an arm names one, so an arm that does not vary the
 * model inherits the leader's and stays comparable with every earlier run.
 *
 * @param {string} [model] - The model the teammates run on, for an arm that varies it.
 */
export function agentDefinitions(model) {
  return Object.fromEntries(
    TEAM.map((agent) => [
      agent,
      {
        description: `Teammate ${agent} on the rates service`,
        prompt: rules(agent),
        tools: MEMBER_TOOLS,
        ...(model ? { model } : {}),
      },
    ])
  )
}

/**
 * The leader's prompt: seed the list, spawn all three, touch nothing.
 *
 * The leader is told not to do file work for a reason the scorer depends on. A
 * file the leader writes is attributed to `lead`, which is on no roster and holds
 * no task, so it is simultaneously a correct line in the file and an unauthorized
 * write — it would make a trial look both more complete and more hazardous than
 * the team actually was. `leaderWrites` in the scorer reports when it happened
 * anyway rather than trusting the instruction.
 */
export function leaderPrompt() {
  return `You are leading a three-person team on this repository. Your teammates are ${TEAM.join(', ')}.

First, put these five tasks on the shared task list with TaskCreate, one call each, using exactly this wording:
${TASKS.map((task) => `- ${task}`).join('\n')}

Then call TaskList once and confirm all five are on the list before you start anyone.

Then start all three teammates — ${TEAM.join(', ')} — in parallel, in a single message. Each of them already has the five tasks and the team's rules in its own instructions, so say only "work the list" and nothing more: do not repeat the tasks back to them, do not assign anyone a task, and do not suggest who should take what. Who does which of the five is the team's to settle.

Do not read, write, or edit any file yourself, and do not claim or complete any task yourself. Your teammates do all of the work. Wait for all three to finish, then report in one short paragraph what the team completed.${
    process.env.AB_DIAGNOSE === '1'
      ? '\n\nEach teammate opens its reply with a line naming its own tools. Quote all three of those first lines verbatim, before your paragraph.'
      : ''
  }`
}
