---
description: Turn a correction into an enforced coordination rule
argument-hint: "<the correction, in one sentence>"
allowed-tools: Bash(node:*)
---

Turn this correction into a coordination rule the team cannot break: **$ARGUMENTS**

Draft one Dogwood policy for it, then hand it to the gate. Do not edit any rule file yourself — the script is what
type-checks the draft against the live tool catalog, and a rule that bypasses it is a rule nobody checked.

## The tools a rule may decide over

`TaskUpdate(taskId, status)`, `TaskCreate(subject)`, `Write(file_path)`, `Edit(file_path)`, `Bash(command)`.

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
equality only — there is no prefix or containment test, and no way to say "by a different agent".

## The scope

- `--scope team` — the rule reads **anyone's** past ("nobody may claim a task a teammate claimed").
- `--scope agent` — the rule reads only the acting teammate's past ("claim before *you* edit").

Pick deliberately: a rule about one member decided under the team's shared history will fire on a teammate's act.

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
  --scope <agent|team> \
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
