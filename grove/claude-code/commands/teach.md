---
description: Turn a correction into an enforced coordination rule
argument-hint: "<the correction, in one sentence>"
allowed-tools: Bash(node:*)
---

Turn this correction into a coordination rule the team cannot break: **$ARGUMENTS**

Draft one Dogwood policy for it, then hand it to the gate. Do not edit any rule file yourself — the script is what
type-checks the draft against the live tool catalog, and a rule that bypasses it is a rule nobody checked.

## The tools a rule may decide over

Host tools: `TaskUpdate(taskId, status, owner)`, `TaskCreate(subject)`, `Write(file_path)`, `Edit(file_path)`,
`Bash(command)`.

Team verbs this plugin serves, which a rule may decide over like any host tool: `release(taskId)`,
`approve(target, for_agent)`, `assign(taskId)`, `accept(taskId)`, `plan(taskId)`, `expand(taskId)`.

**`claim` and `complete` are not among them.** The gate replaces both with the host's task act before it decides, so a
rule whose head names either one type-checks, loads, and never fires. Write the rule about `TaskUpdate` with
`context.input.status == "in_progress"` or `"completed"` and it governs the verb and the host's own tool at once. In a
`when`/`unless` clause the same holds: the recorded act is the `TaskUpdate`, never the verb.

A rule naming anything else will not type-check. If the correction is about a tool outside that list, or is not about
tool calls at all ("answer more formally"), stop and say so instead of drafting — not everything is a rule.

## The grammar

Rules compose over a base permit, so a rule may only **forbid**. Three shapes cover almost everything:

```cedar
// a flat or argument-conditioned ban
forbid(principal, action == Action::"Bash", resource)
when { context.input.command == "rm -rf /" };

// a precondition: X only after Y
forbid(principal, action in [Action::"Write", Action::"Edit"], resource)
unless temporal { formerly within 8h Action::"TaskUpdate"::response{ input.status: "in_progress" } };

// a precondition correlated by argument: Y must have named the same thing X names
forbid(principal, action == Action::"TaskUpdate", resource)
when { context.input.status == "completed" }
unless temporal { formerly within 8h Action::"TaskUpdate"::response{ input.taskId: context.input.taskId, input.status: "in_progress" } };
```

`when temporal` fires *because* the past act happened; `unless temporal` fires *unless* it happened. Fields bind by
equality only — there is no prefix or containment test, so a rule about `src/parser` does not cover
`src/parser/lexer.ts`. Saying "by a different agent" needs the `open` scope below.

## The scope

- `--scope team` — the rule reads **anyone's** past ("nobody may claim a task a teammate claimed").
- `--scope agent` — the rule reads only the acting teammate's past ("claim before *you* edit").
- `--scope open` — the rule reads the whole trace and names the principals itself. The only scope in which a rule can
  say "somebody **other than me** did it".

Pick deliberately: a rule about one member decided under the team's shared history will fire on a teammate's act.

Under `team` and `agent` every temporal match is pinned to the agent being decided, so `callerPrincipal` is not a field
you may bind there. Under `open` nothing is pinned, so a rule that forgets to say whose act it means will accept the
agent's own.

`team` also rebinds `principal` itself to the **group**, which is how one rule reads every teammate's history at once.
So a `when`/`unless` condition naming `principal` asks about the group there and is false for every member — the rule
compiles and denies the act to everybody. A condition about *who the actor is* belongs under `agent` or `open`.

## When the correction is about somebody else

Two shapes need `--scope open`, and neither is expressible without it. Both bind the past act's author to a variable
and then say how it relates to the actor.

```cedar
// somebody else has to have approved, and the approval has to name you
@scope("open")
forbid(principal, action in [Action::"Write", Action::"Edit"], resource)
when { context.input.file_path == "src/billing/rates.ts" }
unless temporal { exists (u: User). (formerly within 24h
  Action::"approve"::response{ callerPrincipal: u, input.target: context.input.file_path, input.for_agent: context.input.agent }
  && u != principal) };

// k of n: the same shape, counted
@scope("open")
forbid(principal, action in [Action::"Write", Action::"Edit"], resource)
when { context.input.file_path == "src/billing/rates.ts" }
unless temporal { (count for (u: User). where (formerly within 24h
  Action::"approve"::response{ callerPrincipal: u, input.target: context.input.file_path, input.for_agent: context.input.agent }
  && u != principal)) >= 2 };
```

Three parts, and dropping any one leaves a rule that still compiles and no longer says what the correction said:

- `callerPrincipal: u` binds who approved; `u != principal` is what makes it somebody else. Without the second, an
  agent approves its own change.
- `input.for_agent: context.input.agent` is what makes the approval **yours**. Without it, an approval issued for a
  teammate licenses your write — the write goes through on somebody else's approval.
- `context.input.agent` is the acting agent as a string, stamped by the gate on every call. The principal is an
  entity and the fields it is compared against are strings, so this is the only spelling of "me" a condition can use.

A rule about who *may* approve ("only a lead may approve") is a different shape — membership, not history:

```cedar
@scope("open")
forbid(principal, action == Action::"approve", resource)
unless { principal in Roster::"approvers" };
```

**It still needs `open`, and `team` is the one scope that breaks it.** Nothing here is temporal, so `agent` works too —
but under `team` the principal *is the group*, so `principal in Roster::"approvers"` is false for every member and the
rule refuses the act to the rostered and unrostered alike. The rule that looks most like "a rule about everybody" is the
one scope that cannot express it. This holds for any condition naming `principal`, not just a roster test.

A temporal condition takes conjunction only — no `||` and no `in` — so "approved by anyone on the roster" is a pair of
rules, one for who may approve and one for whether enough did, never one clause.

## Hard rule or advice

`--status active` (the default) **blocks**: the call never runs and the statement comes back as the refusal.
`--status advice` does not: the call runs and comes back carrying the statement as a note.

Teach it as advice only when the correction says so, in one of these three ways:

- **It is about how, not whether** — "prefer X" / "try to" / "as a rule of thumb". Blocking an act the user called
  advice is a worse error than letting one through.
- **The user would want the call to go through anyway** when the condition is unmet — because the right judgment call
  is sometimes to ignore it, and there is nobody to override a block.
- **The precondition names an act no session actually performs**, so enforcing it would block the verb forever. The
  statement is still worth saying at the call; the block is not.

Everything else is a hard rule. A correction given as a rule and stored as advice is a rule nobody enforces, so when
the wording is genuinely ambiguous, store it active and say which you chose.

## Store it

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/teach.mjs" \
  --statement "<the instruction you would have given, one line — this is what the model reads when the rule denies a call>" \
  --scope <agent|team|open> \
  --status <active|advice> \
  --instruction "$ARGUMENTS" <<'DW'
<your policy>
DW
```

Then:

- **Exit 0** — stored. Report the rule id, which tier it went into (the script prints it), and that the next tool call
  compiles it.
- **Exit 2** — rejected, with the errors. Fix the draft from them and run **once** more.
- **Rejected twice** — re-run that second attempt with `--quarantine`, then tell the user it is parked unenforced and
  what the engine objected to. Do not keep retrying.
