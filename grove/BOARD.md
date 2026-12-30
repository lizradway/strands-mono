# The board: agent-to-agent advice

**Status: built in this prototype, unmeasured.** `test/board.mjs` covers it end to end through the real hooks; no
trial has run with it on.

## What it is

One verb a teammate records something it learned with, and two channels a peer reads it through. That is the whole of
it.

```text
record_finding(subject: "src/billing/rates.ts", claim: "the suite reads BASE_RATE by name", evidence: <event id>, body: "…prose…")
```

**Advice does not bind anyone.** A peer reads it and decides. Nothing on the board can refuse a call, and no rule in
the enforced set reads a finding.

**The envelope is gated; the advice is not.** The two gates below ask whether the call is well-formed — does the
subject resolve, is the evidence the caller's own act — and never whether the claim is true or whether a peer should
act on it. That distinction is the design: the engine never judges the claim, only that a named agent made it, about a
subject that resolves, citing an act it performed.

## The envelope, as built

| Field      | Gate                                                                            | Attack it closes                                           | Where                                        |
| ---------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------- |
| `subject`  | canonicalized against the host namespace; an unresolved subject is **denied, not recorded** | "the rates module" and `src/billing/rates.ts` as two things nobody notices | `lib/names.mjs`, `lib/findings.mjs: admit()` |
| `evidence` | must resolve to an event the asserter produced — a file it wrote, a command it ran, a task it claimed, or a diary event id | an assertion with nothing behind it                         | `lib/findings.mjs: admit()`                   |
| the author | stamped from `agent_id`, never supplied                                         | claiming to be someone else                                 | `pre-tool-use.mjs`, as for `approve`          |
| `body`     | none — it is published on the wire and stripped from `TOOL_SPECS`               | a rule written against prose the engine cannot check         | `lib/catalog.mjs: prose`                      |

`body` is the exact mirror of the stamped `agent`: `agent` is in the Cedar schema because a rule reads it and off the
wire because the gate supplies it; `body` is on the wire because a teammate reads it and out of the schema because no
rule may name it. Structural, not conventional — the generated action schema has no `body` in it at all.

Both envelope gates run in `pre-tool-use.mjs` **before** the engine, not as rules. Neither is a question about
history, which is the only question a forbid-only rule can ask: "does this name resolve" has no shape 3 to be written
in.

## Delivery: a mailbox the receiver reads

| Channel                               | Carries                                       | When                                                        |
| ------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------- |
| `brief.mjs` — "What your teammates have found" | the index: subject, author, the one-line claim | every turn start, capped at the last 12                       |
| the advisory channel — `PostToolUse` `additionalContext` | the whole finding, as one more statement in the advisory list | the engine decides the call against the finding's own rule and it fires |

**The brief is an index because a brief fires before its reader has touched anything.** There is nothing yet to
qualify on, so it says what is waiting, from whom, and about what — and withholds the body until the reader's own work
reaches the subject. Rendering every body to everyone is the failure mode the pick-order arms already measured:
`pick_order=on` **worse** (p = 0.035), `pick_order=dealt` level (every hazard row p = 1.000).

**A finding is delivered as a rule of advice, because it is compiled into one.** `lib/findings.mjs: mine()` writes each
admitted finding out as a `@status("advice")` policy whose condition is its subject and whose `@statement` is its prose
— so the engine qualifies it, the same authorizers decide it, and it arrives in the same words as a hand-written
advisory. The mining is substitution, not inference: the subject is already canonical (that is what the subject gate is
for) and an annotation is not a condition, so the engine carries the claim without ever deciding on it.

Delivery is once per member per finding. A hand-written advisory repeats, because it states a standing preference and
the call it names is the occasion for saying so; a finding is a fact asserted once. Suppression is in the ledger
(`kind: 'advice'`, keyed on the rule id) rather than in the rule, because no rule can read it — what a member has been
shown is not an act anybody performed. The author is excluded in the policy itself, by name.

**Honest limit: the per-call channel fires after the act, not before it.** `PreToolUse` can only allow or deny, so the
finding rides on `PostToolUse` — the teammate is shown it having already made the call it bears on. For a finding that
is enough (it informs the next call), and it is the same mis-timing the advisory half has; see below.

## What the option changes, and what it does not

`board: off` withholds **delivery alone**. Both arms publish the verb, grant it, gate it, and write findings to the
diary, so the turns spent writing are paid in both and the only variable is whether a peer is ever shown one.

`AB_BOARD=1` is the separate switch for the **prompt**: it adds the member clause and the tool grant. A run without it
is the 126-trial prompt unchanged. Each verdict records `board`, and `team-stats.mjs` refuses to pool trials that
differ on it — the same guard as the workload.

Arms: `F` (checked + board) against `N` (checked, delivery off). Enforcement is identical in both, so no rule file
changed for any of this.

## Explicitly out of scope

**Promotion to enforced policy.** Advice stays advice. No corroboration threshold, no human acknowledgement step, no
conflict resolution between mined policies, no authorship escalation.

**Dogwood as the *post* format.** A member writes NL. The design's "Dogwood or NL" option resolves to NL on the wire
and Dogwood underneath: the member never writes a policy, and the gate compiles one from what it wrote. What that buys
over matching the subject in a hook is everything a condition can say and a string comparison cannot — a window, a
required prior act, a principal. A finding that applies only after the suite has run is a temporal clause in the mined
rule and is inexpressible in a matcher.

`quarantine` keeps its current meaning — a draft *enforced* rule parked where nothing loads it. Unrelated.

## Still open

**The advisory half still fires at the wrong moment.** `pre-tool-use.mjs` evaluates advisory rules at tool-call time,
after the model has chosen, so an advisory can only say a committed action was suboptimal. **But that is not what the
156 measured firings show.** The one shipped advisory asks for a `plan` act, and `plan` is not one of the five verbs
`verbs-server.mjs` publishes — so across 5 team runs it fired on 100% of claims (5 claims, 5 firings, every trial in
`cc-team-v2`) and was complied with 0 times, because no member had a verb to comply with. Timing was never the binding
constraint, and re-timing it would not have moved one of those trials. (It no longer reports only the first applicable
statement: `decide` returns the advice half as a list, because advice refuses nothing and every rule that fires is part
of the answer. That was a bug, not a limit.) Re-wiring it to model-call time needs a probe against the candidate acts —
`generatedActionSchema()` in `strands-ts/src/vended-interventions/dogwood/dogwood.ts`, ~1 ms a decision, 8 tools × 5
advisories ≈ 40 ms per model call against a resident engine. Unstarted.

## How this gets measured

The board only pays if a teammate acts on something it **could not have derived**. The hard workload is the nearest
fit on disk — one shared record three members edit — but no part of it is knowledge one session holds and another
cannot reach, so a board arm on it tests delivery plumbing rather than value. A workload where one teammate hits a
constraint the others cannot see, and the suite passes only if it propagates, is still to be written.

At the measured $0.56 a trial, `F` and `N` at 7 trials each is about **$8**; the four-cell version with the weak-model
pair is about **$30**. Neither has run.
