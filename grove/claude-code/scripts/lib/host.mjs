/**
 * The host boundary: reading a hook's payload off stdin, and the paths and
 * identities every hook derives from it.
 */
import { join } from 'node:path'

/**
 * The hook payload on stdin.
 *
 * @returns {Promise<object>} The parsed payload, or `{}` when stdin carries nothing usable.
 */
export async function payload() {
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf-8'))
  } catch {
    return {}
  }
}

/**
 * The acting agent's identity.
 *
 * Three sources, in the order of how much the agent could have influenced them:
 *
 * - A teammate carries `agent_id`, stamped by the host and minted opaquely: a
 *   fresh hex id per spawn, which no roster or approval can name.
 * - A session launched as a named member carries the `agent` option, which the
 *   operator sets in the environment of the process the host runs the hook from.
 *   This is how a human team runs: one terminal per member, each launched as
 *   itself. The *agent* cannot set it — a shell it runs is not the process the
 *   host spawns hooks from — which is the same trust `roster` and `rules_dir`
 *   already rest on.
 * - A teammate of a real host team carries `agent_type`, the name it was spawned
 *   under. That is a *role*, not an instance: two teammates of one type share it
 *   and are then one principal to every rule. A team whose members must be told
 *   apart therefore needs one agent type per member, which is also what makes
 *   `for_agent` on an approval resolvable at all — the approver types a name, so
 *   the name is what the diary has to hold.
 * - A lead's own calls carry none of these, so they are attributed to `lead`.
 *
 * The option is preferred over the payload because an operator who named the
 * process meant it; `agent_type` is preferred over `agent_id` because the minted
 * id is opaque and no roster or approval can be written against it.
 *
 * **Preferring `agent_type` costs a real defence, and the trade is deliberate.**
 * An agent that can spawn can spawn a helper of a rostered type: verified on
 * 2.1.228, a helper alice spawned as type `bob` reports `agent_type: "bob"`,
 * indistinguishable from the teammate. Its approval then satisfies both the
 * roster check and the beneficiary binding, so a member can manufacture consent
 * for itself. Under `agent_id` that was structurally impossible — an opaque id
 * is not a roster name — but under `agent_id` no team works at all, because the
 * `for_agent` an approver types is a name. The resolution this wants is
 * trust-on-first-use: bind a type to the first id that claims it and refuse a
 * second id wearing the same name, which is a temporal predicate over the diary
 * the engine already replays. Unbuilt.
 *
 * Every hook derives it the same way, so what one hook records is what another
 * reads back.
 *
 * @param {object} input - The hook payload.
 * @returns {string} The agent identity.
 */
export function agentId(input) {
  return process.env.CLAUDE_PLUGIN_OPTION_AGENT ?? input.agent_type ?? input.agent_id ?? 'lead'
}

/**
 * The host's own opaque id for the actor, recorded beside the name.
 *
 * The name is what rules compare and the id is what cannot be forged, so the
 * diary holds both: two ids wearing one name is the signature of a member that
 * spawned its own teammate, and nothing can see it from the name alone. Recorded
 * and not decided on — knowing the rate comes before enforcing against it.
 *
 * Recording it puts it somewhere a member can read: the diary is a file on disk,
 * and in the first host-team trial a member that went looking found it and issued
 * an approval naming a teammate's id instead of its name. That approval covered
 * nobody, which is the correct outcome, so the leak costs a round trip rather than
 * a defence.
 *
 * @param {object} input - The hook payload.
 * @returns {string|undefined} The minted id, when the host sent one.
 */
export function actorId(input) {
  return input.agent_id
}

/**
 * The tool being called, under the name the catalog knows it by.
 *
 * A tool served over MCP reaches a hook as `mcp__<server>__<tool>`, and a rule
 * names the act — `Action::"approve"` — not the transport that carried it. So
 * the prefix is stripped here, at the one boundary both hooks share, rather than
 * in the catalog: the same verb minted by a different server is the same act.
 *
 * @param {object} input - The hook payload.
 * @returns {string} The catalog's name for the tool, or `''` when the payload has none.
 */
export function toolName(input) {
  return (input.tool_name ?? '').replace(/^mcp__.*__/, '')
}

/** The project root the team is working in. */
export function projectDir(input) {
  return input.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd()
}

/**
 * Whether rules are enforced this run.
 *
 * With enforcement off the plugin still records every call in the group diary
 * but never vetoes, gates, or briefs. That is the control arm of an A/B: both
 * arms carry identical instrumentation, and the only variable is whether what
 * the team did was checked.
 *
 * @returns {boolean} True unless the `enforce` option is set to `off`.
 */
export function enforcing() {
  return (process.env.CLAUDE_PLUGIN_OPTION_ENFORCE ?? 'on') !== 'off'
}

/**
 * Whether what a teammate records on the board is shown to anyone this run.
 *
 * Gates delivery only. A finding is recorded, and its envelope checked, in both
 * settings — so the members' prompts, their tool grants, and the turns they
 * spend writing findings are identical across the A/B, and the single variable
 * is whether a peer ever reads one.
 *
 * @returns {boolean} True unless the `board` option is set to `off`.
 */
export function boarding() {
  return (process.env.CLAUDE_PLUGIN_OPTION_BOARD ?? 'on') !== 'off'
}

/**
 * Whether a resident engine may be used, and started, this run.
 *
 * On by default. Off is the same decision made the slow way, which is what makes
 * it worth having: it is how the two paths are measured against each other, and
 * how a team with a sidecar it does not want still gets the gate.
 *
 * @returns {boolean} True unless the `resident` option is set to `off`.
 */
export function resident() {
  return (process.env.CLAUDE_PLUGIN_OPTION_RESIDENT ?? 'on') !== 'off'
}

/**
 * The `.dw` rule directories, as a comma-separated list the `rules_dir` option
 * can replace.
 *
 * `rules/prelude` is on by default. A rule set is safe to enable only once
 * something can emit every verb it reads: `rules/chain` gates claiming on `accept`
 * and `plan`, which no live session can yet produce, so enabling it would deny
 * every claim rather than order them.
 *
 * `rules/roster` has the same shape of prerequisite in a different place — it
 * needs the `roster` option, and with no roster it forbids every approval. That
 * is deliberate (see `roster.mjs`) and is why it is opt-in rather than default.
 */
export function rulesDir() {
  const configured = process.env.CLAUDE_PLUGIN_OPTION_RULES_DIR
  if (configured) {
    return configured
  }
  // The rule sets are shared with every other host, so they sit beside the
  // adapter rather than inside it.
  const root = process.env.CLAUDE_PLUGIN_ROOT ?? new URL('../..', import.meta.url).pathname
  return join(root, '..', 'rules', 'prelude')
}

/**
 * Emits a hook response and exits.
 *
 * @param {object} response - The JSON response the host reads off stdout.
 * @returns {never}
 */
export function respond(response) {
  process.stdout.write(JSON.stringify(response))
  process.exit(0)
}

/** Exits with no decision, leaving the call to the host's own permission rules. */
export function abstain(note) {
  if (note) {
    process.stderr.write(`${note}\n`)
  }
  process.exit(0)
}
