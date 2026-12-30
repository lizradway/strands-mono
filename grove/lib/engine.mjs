/**
 * The decision engine: compile the rules, replay the group diary, and decide one
 * tool call against it.
 *
 * **A rule's `@scope` selects the event schema it is compiled under**, which is
 * what decides whose past it can see.
 *
 * - `agent` and `team` use Dogwood's default, which pins every temporal match to
 *   the deciding principal. Scope then lives in the replay principal rather than
 *   in the rule: `team` replays under one shared identity so a rule sees the
 *   whole team's past, `agent` replays under the acting one.
 * - `open` uses the unpinned schema, where a match sees the whole trace and the
 *   rule names the principals it means. That is the only scope in which a rule
 *   can say "somebody other than me," which is the whole of consent.
 *
 * Each scope gets its own authorizer and a call is allowed only when every scope
 * allows it, so the three compose without any rule knowing about the others.
 *
 * **A rule's `@status` selects which set of authorizers it compiles into**, and
 * only one of the two sets can refuse anything. Advice rules are ordinary
 * forbids over the same base permit, validated against the same schema, decided
 * the same way — their verdict is simply discarded, which is what lets a
 * advice name *this* call's arguments without blocking it.
 *
 * **The two halves read their verdicts differently, and it follows from that.** An
 * enforced refusal stops the call, so the first one is the whole answer. A rule of
 * advice stops nothing, so every one that fires is part of the answer, and
 * `decide` returns the advice half as a list rather than as the first hit.
 *
 * **One compiled set serves the whole team.** Replay files each event under its
 * own author and the pinned schema filters by the deciding principal, so who is
 * acting is an argument to `decide` rather than a property of the engine — which
 * is what lets a resident process hold it across calls and agents.
 */
import { DogwoodAuthorizer, validate } from '@aws/dogwood-wasm'
import { cachedText, checkedOnce } from './cache.mjs'
import { ACTOR, CATALOG, RESOURCE_REF, TOOL_SPECS, actionSchema } from './catalog.mjs'
import { entities } from './roster.mjs'
import { taskState } from './tasks.mjs'
import { ADVICE, AGENT, BASE_PERMIT, TEAM, byScope, eventSchemaFor, loadRules } from './rules.mjs'

/** Principal id every team-scoped decision is made under, so the scope sees one shared history. */
const TEAM_PRINCIPAL = 'team'

/** Declared input fields per tool, so an event carries exactly what the schema admits. */
const FIELDS = new Map(TOOL_SPECS.map((spec) => [spec.name, Object.keys(spec.inputSchema.json.properties)]))

/**
 * Compiles the rules and replays the diary into one authorizer per scope, for
 * each of the two halves the rules partition into.
 *
 * @param {string} rulesDir - Directory of `.dw` rule files.
 * @param {ReturnType<import('./diary.mjs').read>} diary - Events to replay, oldest first.
 * @returns {{decide: Function, append: Function, rules: ReturnType<typeof loadRules>}} The compiled engine.
 * @throws {Error} When a rule fails to parse or does not type-check against the catalog.
 */
export function compile(rulesDir, diary) {
  // Keyed on the generator's source as well as the catalog: the schema depends
  // on the post-processing too, so a catalog that has not changed is not enough
  // to make a cached schema current.
  const schema = cachedText(`${JSON.stringify(TOOL_SPECS)}\n${actionSchema}`, actionSchema)
  const rules = loadRules(rulesDir)
  // The partition is the whole of the feature. Both halves are built by the same
  // function from the same base permit and the same schema, so an advice rule is
  // type-checked exactly as strictly as an enforced one — the only difference is
  // which list its verdict is read from.
  const enforced = authorizers(
    rules.filter((rule) => rule.status !== ADVICE),
    schema
  )
  const advised = authorizers(
    rules.filter((rule) => rule.status === ADVICE),
    schema
  )

  const actionsByTool = new Map(
    ([...enforced, ...advised][0]?.authorizer.actions ?? []).map((action) => [
      action.slice(action.lastIndexOf('::') + 2),
      action,
    ])
  )
  // Retained for the task construct, which is folded per decision rather than
  // replayed: a state read needs the whole record for the task it names, and the
  // authorizers keep only what their own rules can see.
  const history = []

  /** Replays events into every scope that can see them, dropping what cannot change a verdict. */
  function append(events) {
    history.push(...events)
    const now = Math.floor(Date.now() / 1000)
    for (const entry of [...enforced, ...advised]) {
      replay(entry, events.filter((event) => entry.observes.has(event.tool) && event.ts >= now - entry.window), actionsByTool)
    }
  }

  append(diary)

  return {
    rules,
    append,
    /**
     * Decides one tool call.
     *
     * Returns the enforced rule that denies it, and separately **every** rule of
     * advice the call goes against. Only `denial` can stop the call; `advice`
     * rides along with it.
     *
     * The two halves are asymmetric on purpose. One denial ends the call, so
     * naming a second reason is wasted — but advice refuses nothing, so an agent
     * that is shown the first of three applicable statements acts on a third of
     * what the team knows and has no way to ask for the rest.
     *
     * A tool outside the catalog gets no decision: the rules are forbid-shaped
     * over a base permit, so a tool no rule can name has nothing to enforce.
     * Inside the catalog, any failure to reach a verdict denies.
     *
     * @returns {{denial: object|undefined, advice: object[]}} The verdict, and every note it carries.
     */
    decide(toolName, input, agentId) {
      if (!CATALOG.has(toolName)) {
        return { denial: undefined, advice: [] }
      }
      const task = taskState(history, input?.taskId)
      const denial = refusedBy(enforced, toolName, input, agentId, actionsByTool, task)
      // A denied call already carries a statement telling the model what to fix.
      // Advice alongside it is noise against the one thing that matters.
      if (denial) {
        return { denial, advice: [] }
      }
      return { denial: undefined, advice: everyRefusal(advised, toolName, input, agentId, actionsByTool, task) }
    },
  }
}

/**
 * One verdict for a command that lowered to several acts.
 *
 * The first denial is the whole answer: one refused write refuses the command
 * that would have made it, and the notes the other acts carry go with the call.
 *
 * Advice is accumulated across the acts and **deduplicated by rule id**, because
 * one rule firing on each of three writes in a single command is one thing the
 * team knows, not three.
 *
 * @param {{denial: object|undefined, advice: object[]}[]} answers - One per act.
 * @returns {{denial: object|undefined, advice: object[]}} The command's verdict.
 */
export function verdict(answers) {
  const denial = answers.map((answer) => answer.denial).find(Boolean)
  if (denial) {
    return { denial, advice: [] }
  }
  const advice = answers.flatMap((answer) => answer.advice)
  return {
    denial: undefined,
    advice: advice.filter((entry, at) => advice.findIndex((seen) => seen.id === entry.id) === at),
  }
}

/**
 * One authorizer per scope for one half of the rules.
 *
 * @param {ReturnType<typeof loadRules>} rules - The rules in this half.
 * @param {string} schema - The Cedar action schema both halves compile against.
 * @returns {object[]} One entry per non-empty scope.
 */
function authorizers(rules, schema) {
  const scopes = []
  for (const [scope, scoped] of byScope(rules)) {
    if (scoped.length === 0) {
      continue
    }
    const policies = [BASE_PERMIT, ...scoped.map((rule) => rule.policy)].join('\n\n')
    const events = eventSchemaFor(scope)
    try {
      checkedOnce(`${schema}\n${events ?? ''}\n${policies}`, () =>
        validate(policies, schema, events).errors.map((error) => error.message)
      )
    } catch (error) {
      throw new Error(`${scope} rules failed validation: ${error.message}`)
    }
    scopes.push({
      scope,
      rules: scoped,
      authorizer: new DogwoodAuthorizer(policies, schema, events),
      // Replaying an event no rule in this scope reads, or one older than its
      // widest window, cannot change a verdict — and every replayed event costs
      // a wasm call, so the diary is pruned to what the scope can actually see.
      observes: new Set(scoped.flatMap((rule) => rule.observes)),
      window: Math.max(...scoped.map((rule) => rule.window)),
    })
  }
  return scopes
}

/**
 * The first scope that refuses this call, as one entry, or `undefined`.
 *
 * Several unmet preconditions on one verb is the normal case, so the scope's
 * rules are merged into a single statement: the model fixes them in one turn
 * instead of one per retry, and a denial is one event however many rules agree.
 */
function refusedBy(scopes, toolName, input, agentId, actionsByTool, task) {
  for (const entry of scopes) {
    const refusals = decideIn(entry, toolName, input, agentId, actionsByTool, task)
    if (refusals.length > 0) {
      return {
        id: refusals.map((rule) => rule.id).join(', '),
        statement: refusals.map((rule) => rule.statement).join(' '),
        scope: entry.scope,
      }
    }
  }
  return undefined
}

/**
 * Every rule in one half that refuses this call, one entry per rule.
 *
 * Unmerged, unlike a denial, because the caller is accumulating a list rather
 * than composing one reason: each statement keeps its own id, which is the only
 * handle an agent has for asking why a particular one applies to it, and the only
 * key a caller can deduplicate or suppress a single statement by.
 */
function everyRefusal(scopes, toolName, input, agentId, actionsByTool, task) {
  return scopes.flatMap((entry) => decideIn(entry, toolName, input, agentId, actionsByTool, task))
}

/** Replays the diary into one scope's authorizer under that scope's principal. */
function replay(entry, diary, actionsByTool) {
  for (const event of diary) {
    const action = actionsByTool.get(event.tool)
    if (!action) {
      continue
    }
    // A temporal match reads `logged.input.*` and never a context record, so no
    // replayed event can be matched on task state. An untouched one is supplied
    // to satisfy conformance, not to be read.
    try {
      entry.authorizer.isAuthorized({
        action,
        kind: event.kind,
        // The authorizer rejects a timestamp before the previous event's, and
        // concurrent teammates can append out of order.
        timestamp: Math.max(event.ts, entry.authorizer.lastTimestamp ?? 0),
        principal: principalFor(entry.scope, event.agent),
        resource: RESOURCE_REF,
        logged: { input: project(event.tool, event.input, event.agent) },
        context: { input: project(event.tool, event.input, event.agent), task: taskState([], '') },
        entities: entities(event.agent),
      })
    } catch {
      // A record the current catalog can no longer conform is skipped: a rule
      // keyed on it will not fire, which is weaker than refusing to decide at all.
    }
  }
}

/**
 * Decides one call in one scope, returning the rules that refused it.
 *
 * An empty array is an allow. Every other outcome — a scope that could not
 * decide, one that refused with no rule named, or one that refused with several
 * — is an array of entries, so a caller can join them into one reason or keep
 * them apart without knowing which case it got.
 */
function decideIn(entry, toolName, input, agentId, actionsByTool, task) {
  const action = actionsByTool.get(toolName)
  if (!action) {
    return []
  }
  const fields = { input: project(toolName, input, agentId) }
  let decision
  try {
    decision = entry.authorizer.isAuthorized({
      action,
      kind: 'request',
      timestamp: Math.max(Math.floor(Date.now() / 1000), entry.authorizer.lastTimestamp ?? 0),
      principal: principalFor(entry.scope, agentId),
      resource: RESOURCE_REF,
      logged: fields,
      context: { ...fields, task },
      entities: entities(agentId),
    })
  } catch (error) {
    return [{ id: `${entry.scope}:error`, statement: `could not decide: ${error.message}`, scope: entry.scope }]
  }
  if (!decision) {
    return [{ id: `${entry.scope}:no-decision`, statement: 'no decision returned', scope: entry.scope }]
  }
  if (decision.allowed) {
    return []
  }
  // `determining_rules` indexes the policy list, which is the base permit
  // followed by this scope's rules in load order.
  const determining = (decision.determining_rules ?? [])
    .map((index) => entry.rules[index - 1])
    .filter(Boolean)
  if (determining.length === 0) {
    // Neutral on purpose: the same refusal is rendered as a block or as a note
    // depending on which half it came from, so it cannot say "denied".
    return [{ id: `${entry.scope}:unknown`, statement: 'a coordination rule applies to this call.', scope: entry.scope }]
  }
  return determining.map((rule) => ({ id: rule.id, statement: rule.statement, scope: entry.scope }))
}

/** The principal a scope decides under: one shared team identity, or the named agent. */
function principalFor(scope, agent) {
  return { type: 'User', id: (scope === TEAM ? TEAM_PRINCIPAL : agent) || AGENT }
}

/**
 * The tool input reduced to the fields the schema declares, with every declared
 * field present, plus the actor stamped over whatever the call supplied.
 *
 * Every field a rule reads is declared required, because an optional attribute
 * cannot be matched inside a temporal event match. A call that omits one is
 * normal, so the field is filled with an empty string rather than failing
 * conformance and denying.
 *
 * The actor is stamped last and unconditionally: a call that names someone else
 * in it is naming itself.
 */
function project(toolName, input, agent) {
  const declared = FIELDS.get(toolName) ?? []
  const fields = Object.fromEntries(
    declared.map((field) => {
      const value = input?.[field]
      return [field, typeof value === 'string' ? value : value === undefined ? '' : String(value)]
    })
  )
  return { ...fields, [ACTOR]: agent }
}
