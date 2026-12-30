/**
 * The Claude Code tools the coordination rules decide over, as MCP-shaped specs,
 * and the Cedar action schema generated from them.
 *
 * Only tools listed here are decided. A tool absent from the catalog gets no
 * decision rather than a denial: the rule set is forbid-shaped over a base
 * permit, so a tool no rule can mention has nothing to enforce, and denying it
 * would turn a coordination layer into an allowlist.
 *
 * Every field a rule reads is declared `required`. An optional attribute fails
 * Dogwood's access-safety check inside a temporal event match, so a field that
 * is optional here cannot be matched on at all.
 */
import { mcpToCedarSchema } from '@aws/dogwood-wasm'
import { TASK } from './tasks.mjs'

/** Resource entity name, matching the one the Strands Dogwood handler uses. */
const RESOURCE = 'Resource'
const GENERATED_RESOURCE = 'Gateway'
const GENERATED_NAMESPACE = 'Drupe'

/**
 * The group a rule names to ask whether an agent is on a host-minted list.
 *
 * Membership is an entity-hierarchy test — `principal in Roster::"approvers"` —
 * which is the only way a rule can read a *set* rather than one name: a temporal
 * predicate admits neither `in` nor `||`, so inside one, a roster can only be
 * compared one member at a time.
 */
export const ROSTER = 'Roster'

const string = { type: 'string' }

/** @type {{name: string, description: string, inputSchema: {json: object}}[]} */
const TOOLS = [
  {
    name: 'TaskUpdate',
    description: 'Update a shared task: claim it, complete it, or change its description',
    inputSchema: {
      json: {
        type: 'object',
        // `owner` is optional on the host's tool and absent from most calls, which
        // `project` fills with an empty string. Declaring it is what separates the
        // two things `TaskUpdate` does: setting `status` to in_progress on an
        // unowned task is a claim and the host stamps the owner itself, while
        // writing `owner` is an assignment the host checks nothing about.
        properties: { taskId: string, status: string, owner: string },
        required: ['taskId', 'status', 'owner'],
      },
    },
  },
  {
    name: 'assign',
    description: 'Offer a task to a teammate. Recorded under the assignee, so a rule can read "assigned to me".',
    inputSchema: {
      json: { type: 'object', properties: { taskId: string }, required: ['taskId'] },
    },
  },
  {
    name: 'accept',
    description: 'Take up a task that was offered to you',
    inputSchema: {
      json: { type: 'object', properties: { taskId: string }, required: ['taskId'] },
    },
  },
  {
    name: 'claim',
    description:
      'Take up a task on the shared list so the team can see who owns the work. Use this when the host has given ' +
      'you no task tools of your own.',
    inputSchema: {
      json: { type: 'object', properties: { taskId: string }, required: ['taskId'] },
    },
  },
  {
    name: 'complete',
    description: 'Close a task you are holding, once the work is actually done',
    inputSchema: {
      json: { type: 'object', properties: { taskId: string }, required: ['taskId'] },
    },
  },
  {
    name: 'release',
    description:
      'Hand back a task you claimed so a teammate can take it up. Records that you no longer hold it — it does not ' +
      'complete it and does not say the work is done.',
    inputSchema: {
      json: { type: 'object', properties: { taskId: string }, required: ['taskId'] },
    },
  },
  {
    name: 'plan',
    description: 'Record how a task will be done, before taking it up',
    inputSchema: {
      json: { type: 'object', properties: { taskId: string }, required: ['taskId'] },
    },
  },
  {
    name: 'expand',
    description: 'Elaborate a composite task into its child tasks',
    inputSchema: {
      json: { type: 'object', properties: { taskId: string }, required: ['taskId'] },
    },
  },
  {
    name: 'approve',
    description:
      'Consent to a teammate performing one governed act. Names what is approved and which teammate may do it; who ' +
      'approved is taken from your own identity, so an approval cannot be issued in someone else’s name.',
    inputSchema: {
      json: {
        type: 'object',
        properties: { target: string, for_agent: string },
        required: ['target', 'for_agent'],
      },
    },
  },
  {
    name: 'TaskCreate',
    description: 'Create a task on the shared task list',
    inputSchema: {
      json: { type: 'object', properties: { subject: string }, required: ['subject'] },
    },
  },
  {
    // The board. `body` is prose, so it is published to the model and withheld
    // from the schema: who said it, about what, and citing which act is
    // checkable, and whether the claim is true is not.
    prose: ['body'],
    name: 'record_finding',
    description:
      'Record something you found out that a teammate could not work out for themselves — a constraint the code ' +
      'actually has, a trap, a thing that is not where it looks like it is. subject names what it is about: a file ' +
      'path in this project, or a task id on the shared list. claim is the finding in one line. evidence names one ' +
      'act of your own that backs it — a file you wrote, a command you ran, or a task you claimed. body is the ' +
      'prose, and nothing reads it but your teammates. Who found it is taken from your own identity. It binds ' +
      'nobody: a teammate whose work reaches the subject is shown it and decides for itself.',
    inputSchema: {
      json: {
        type: 'object',
        properties: { subject: string, claim: string, evidence: string, body: string },
        required: ['subject', 'claim', 'evidence'],
      },
    },
  },
  {
    name: 'Write',
    description: 'Write a file',
    inputSchema: {
      json: { type: 'object', properties: { file_path: string }, required: ['file_path'] },
    },
  },
  {
    name: 'Edit',
    description: 'Edit a file in place',
    inputSchema: {
      json: { type: 'object', properties: { file_path: string }, required: ['file_path'] },
    },
  },
  {
    name: 'Bash',
    description: 'Run a shell command',
    inputSchema: {
      json: { type: 'object', properties: { command: string }, required: ['command'] },
    },
  },
]

/**
 * The field every tool carries, stamped by the gate from authenticated identity.
 *
 * A rule can name the principal of a past event, but only as an entity, while
 * the fields it correlates are strings — so "the approval was for *me*" has no
 * spelling unless the actor's identity is also a string in the decision context.
 * Declared on every tool rather than on `approve` alone, because the correlation
 * is read off the act being decided, not off the approval.
 *
 * It is stamped, never read from the call: see `project` in `engine.mjs`.
 */
export const ACTOR = 'agent'

/**
 * The catalog as the schema generator sees it, with the stamped field declared
 * and every prose field removed.
 *
 * Prose is the exact mirror of `ACTOR`. That field is in the schema because a
 * rule reads it and off the wire because it is stamped; a prose field is on the
 * wire because the model writes it and out of the schema because no rule may
 * judge it. Removing it here is what makes "a field the engine never reads" a
 * property of the schema rather than a convention: `FIELDS` in `engine.mjs` is
 * built from this list, so the text is never projected into a decision context
 * and no policy can name it even by mistake.
 */
export const TOOL_SPECS = TOOLS.map(({ prose = [], ...spec }) => ({
  ...spec,
  inputSchema: {
    json: {
      ...spec.inputSchema.json,
      properties: { ...omit(spec.inputSchema.json.properties, prose), [ACTOR]: string },
      required: [...spec.inputSchema.json.required.filter((field) => !prose.includes(field)), ACTOR],
    },
  },
}))

/** One object without the named keys. */
function omit(properties, fields) {
  return Object.fromEntries(Object.entries(properties).filter(([field]) => !fields.includes(field)))
}

/** Tool names in the catalog, for the hook matcher and for out-of-catalog checks. */
export const CATALOG = new Set(TOOL_SPECS.map((spec) => spec.name))

/**
 * The catalog's spec for one tool as a server publishes it on the wire.
 *
 * Deliberately the *unstamped* spec. `ACTOR` is in `TOOL_SPECS` because a rule
 * reads it, but it is stamped from authenticated identity — so a server that
 * published it would be offering the model the one field it must not supply.
 *
 * @param {string} name - A catalog tool name.
 * @returns {{name: string, description: string, inputSchema: {json: object}}|undefined} The spec, if the catalog has it.
 */
export function published(name) {
  return TOOLS.find((spec) => spec.name === name)
}

/**
 * The task construct, as the record declaration a rule reads state through.
 *
 * Fields are required rather than optional, and the gate supplies the record on
 * every decision — including calls that name no task, which resolve to an
 * untouched one. A rule can then say `context.task.owner` with no `has` guard,
 * which is the difference between a one-line ownership rule and a two-clause
 * one.
 */
const TASK_TYPE = `type ${TASK} = { owner: String, status: String, offeredTo: String, acceptedBy: String, planned: Bool };`

/**
 * The Cedar action schema for the catalog, declared at the top level.
 *
 * Generation hardcodes its own namespace and resource entity, so both are
 * rewritten after the fact to match what the rules are written against. `User`
 * is additionally made a member of `Roster`, which is what lets a rule ask
 * whether an agent is on a host-minted list. Every action's context gains
 * `task`, which is what lets a rule read ownership as state rather than replay
 * it as history.
 *
 * @returns {string} Cedar schema source.
 */
export function actionSchema() {
  return `entity ${ROSTER};\n${TASK_TYPE}\n${mcpToCedarSchema(JSON.stringify(TOOL_SPECS))
    .replace(`entity ${GENERATED_RESOURCE};`, `entity ${RESOURCE};`)
    .replace('entity User;', `entity User in [${ROSTER}];`)
    .replaceAll(`resource: [${GENERATED_RESOURCE}]`, `resource: [${RESOURCE}]`)
    .replaceAll('system: SystemContext', `system: SystemContext, task: ${TASK}`)
    .replaceAll(`${GENERATED_NAMESPACE}::`, '')
    .replace(`namespace ${GENERATED_NAMESPACE} {`, '')
    .replace(/\}\s*$/, '')}`
}

/** The resource every decision is made against. */
export const RESOURCE_REF = { type: RESOURCE, id: 'agent' }
