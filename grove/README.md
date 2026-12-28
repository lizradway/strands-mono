# Grove coordination macros

Three `def temporal` macros covering the four coordination rule shapes a model cannot draft reliably
from a sentence. They expand to policies that already run on stock Dogwood — **zero new semantics**,
so every rule written with them keeps `validate()`, `preview()`, the explainer, and the ~1 ms
decision.

This is a condensed Dogwood that expands, not a surface syntax beside it. Nothing here is a language
change, and nothing needs to be upstreamed: the macros name the host's own tool vocabulary
(`Action::"TaskUpdate"`, `Action::"release"`, `Action::"approve"`), so they are as host-specific as
the action schema they are checked against.

## The macros

| Macro | Is | Covers |
| --- | --- | --- |
| `held(?task, ?w)` | `?task` was claimed inside `?w` and not released since | mutual exclusion over a team's tasks |
| `owed(?task, ?w)` | the deciding agent claimed `?task` inside `?w` and nobody has closed it since | obligations — don't stop holding a claim |
| `approvers(?target, ?subject, ?w)` | the count of distinct principals, excluding the actor, who approved `?target` for `?subject` inside `?w` | consent at `>= 1`, quorum at `>= k` |

Three macros for four shapes, because consent and quorum are one predicate at two thresholds.

## Why each one exists

Each closes a trap where the wrong policy still compiles and still type-checks:

- **`held`** — `since` is load-bearing and `formerly` is the natural guess. A release anywhere in a
  `formerly` window excuses every later double-claim.
- **`owed`** — the two discharges are asymmetric. A release discharges the duty only for the agent
  that released; a completion discharges it whoever made it. One clause has to pin `callerPrincipal`
  and the other has to leave it free, which is also why a rule calling it needs an unpinned event
  schema.
- **`approvers`** — `$u != principal` is the entire content of consent, `for_agent` stops two agents
  under one roster laundering permission for each other, and counting over distinct bindings of `$u`
  is what makes a repeat approver not a second approver. Drop any of the three and it still compiles.

## Using it

`macros.dw` is text passed at call time — there is no registration and no build step.

- **CLI** — `dogwood validate --macros macros.dw …`, and the same flag on `explain`, `lower`, and
  `replay`.
- **Either host** — `@aws/dogwood-wasm@1.2.0` takes the library as a `macros` argument on `validate`,
  `explain`, `lower`, `replay`, and the `DogwoodAuthorizer` constructor.

Ship one `macros.dw` per host, next to that host's generated action schema. Both are generated from
the same tool list, so they belong in the same place.

## What's verified

`examples/verify.sh`, run against a `dogwood` CLI built from
[dogwood-policy/dogwood](https://github.com/dogwood-policy/dogwood) at `eea59a03` (the language 1.2.x
sync), using the action schema the `checked-coordination` eval generates from its own tool catalog:

| Check | Result |
| --- | --- |
| `validate` — all four rules as macro calls | passed, no errors or warnings |
| `explain` — macro vs hand-written, like for like | identical but for the gensym binder name |
| `replay` `held` | `ALLOW` on w1's claim, **`DENY`** on w2's, `ALLOW` again after w1 releases |
| `replay` `approvers >= 1` | w1's self-approval doesn't count; one distinct approver passes |
| `replay` `approvers >= 2` | one approver fails, two distinct approvers pass |

So `since`-not-`formerly`, `$u != principal`, and distinct-binding counting all survive expansion.

The `macros` argument on the wasm package is read off `@aws/dogwood-wasm@1.2.0`'s type declarations,
not exercised — the runs above are all through the CLI.

## Known wrinkles

- **The gensym leaks into `explain`.** `$u` renders as `u_0`. Cosmetic, but visible anywhere the
  brief shows informalized text instead of a rule's `@statement`.
- **`lower` proves nothing about the temporal half.** It hoists temporal bodies into opaque
  `context.policy_N__temporal_0` booleans, so a diff of lowered Cedar compares only the Cedar.
  `explain` and `replay` are the evidence.
- **A quorum needs _n_ > _k_ eligible approvers, not _n_ ≥ _k_**, since `$u != principal` excludes the
  actor from its own quorum. A roster of exactly _k_ looks sufficient and deadlocks every member of it.
- **The other five shapes get no macro.** A flat ban, a ban on an argument, a precondition, a
  precondition bound to the same object, and roster membership are each one line, and drafted from a
  sentence 22/22.
- **One language ask is still open.** Neither `||` nor `in` parses inside a temporal condition, so a
  rule over a set of past verbs is still one rule per verb. The `Or` node exists in the AST and the
  evaluator handles it as set union, but no grammar produces it and the informalizer refuses it.

## Open question

Whether the drafting prompt should offer the macros or the raw shapes. Today it offers neither `open`
scope nor any way to say "by a different agent", which is why consent and quorum are **enforceable but
not teachable** — and a macro only fixes that if the model is taught to reach for it.
