#!/usr/bin/env node
/**
 * The MCP server that mints the plugin's own verbs, so a real session can produce
 * the events the rules read.
 *
 * A verb belongs here when **calling it is the whole of it**. `approve` grants a
 * teammate one governed act; `release` hands a claimed task back;
 * `record_finding` puts something a member learned where a peer can find it.
 * None writes a file, moves a task, or notifies anyone — the record is the act.
 * Every other name in the catalog is a tool the host already ships, which this
 * server must not shadow.
 *
 * **The tools perform nothing, and that is the design.** They write no file, hold
 * no state, and do not touch the group diary. Their entire effect is that calling
 * them is a tool call: the `PreToolUse` hook decides it against the rules, and the
 * `PostToolUse` hook records it. An approval therefore exists in the history if
 * and only if the gate permitted it — which is why the server must not append the
 * event itself. A server that recorded its own calls would let an off-roster agent
 * manufacture an approval the gate had just refused, or let an agent put down a
 * claim it was never holding.
 *
 * So this file is deliberately almost empty. The verbs are speech acts; the policy
 * layer is what gives them force.
 *
 * It also cannot establish who is speaking. `callerPrincipal` comes from the hook
 * payload's `agent_id`, which the host writes — the stamping law, and the reason
 * no verb takes an actor argument. `approve` names *what* is approved and *who
 * may do it*, never who approved; `release` names only the task; a finding names
 * its subject and never its author.
 *
 * Written against the low-level `Server` rather than `McpServer` so the catalog's
 * own JSON Schema goes on the wire verbatim: `registerTool` takes a Zod shape,
 * which would mean a second spelling of the arguments that could drift from the
 * one the Cedar action schema is generated from.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { published } from '../../lib/catalog.mjs'

/**
 * The verbs this server mints, each with the title a host shows and the reply the
 * caller reads.
 *
 * `reply` states what was said, never that it was recorded: the record is the
 * post-tool-use hook's to make, and these handlers run before it.
 */
const VERBS = {
  approve: {
    title: 'Approve a teammate’s governed act',
    required: ['target', 'for_agent'],
    missing: 'approve needs both target (what is approved) and for_agent (who may do it).',
    reply: ({ target, for_agent: forAgent }) => `Approved: ${forAgent} may change ${target}. Tell them to retry the act.`,
  },
  claim: {
    title: 'Take up a task from the shared list',
    required: ['taskId'],
    missing: 'claim needs taskId (the task you are taking up).',
    reply: ({ taskId }) =>
      `Claimed ${taskId}. It is yours until you complete or release it, and the team can see that you hold it.`,
  },
  complete: {
    title: 'Close a task you are holding',
    required: ['taskId'],
    missing: 'complete needs taskId (the task you are closing).',
    reply: ({ taskId }) => `Completed ${taskId}. Say what landed, because the team reads this as the work being done.`,
  },
  record_finding: {
    title: 'Put something you found out on the team’s board',
    required: ['subject', 'claim', 'evidence'],
    missing:
      'record_finding needs subject (the file or task id it is about), claim (the finding in one line), and ' +
      'evidence (one act of your own that backs it).',
    // Says it was recorded and nothing more, because nothing more happened: the
    // board does not notify, and the teammate it reaches is the one whose own
    // work reaches the subject.
    reply: ({ subject }) =>
      `Recorded against ${subject}. A teammate whose work reaches it will be shown this; nobody is told now, and ` +
      'nobody is bound by it.',
  },
  release: {
    title: 'Hand a claimed task back to the team',
    required: ['taskId'],
    missing: 'release needs taskId (the task you are handing back).',
    reply: ({ taskId }) =>
      `Released ${taskId}. It is open for a teammate to claim. Say what is left, because releasing a task is ` +
      'not completing it.',
  },
}

const server = new Server({ name: 'checked-coordination-verbs', version: '0.1.0' }, { capabilities: { tools: {} } })

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: Object.entries(VERBS).map(([name, verb]) => ({
    name,
    title: verb.title,
    description: published(name).description,
    inputSchema: published(name).inputSchema.json,
    // Declared so a host can route them without a confirmation prompt of its own:
    // the act is a record, and the gate is what decides whether it may be made.
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  })),
}))

server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
  const verb = VERBS[params.name]
  const args = params.arguments ?? {}
  if (!verb) {
    return { isError: true, content: [{ type: 'text', text: `${params.name} is not a verb this server mints.` }] }
  }
  if (verb.required.some((field) => !args[field])) {
    return { isError: true, content: [{ type: 'text', text: verb.missing }] }
  }
  return { content: [{ type: 'text', text: verb.reply(args) }] }
})

await server.connect(new StdioServerTransport())
