# Grove

Checked coordination for a team of agents: every member's tool call is decided against the team's own
record of what has already happened, before the call runs.

Two things live here.

- **[The layer](LAYER.md)** — the decision path, the rule sets it ships, the hosting adapter, and the
  A/B that measures whether checking changes what a team does.
- **[The macros](macros/README.md)** — a condensed Dogwood for the coordination rule shapes a model
  cannot draft reliably from a sentence. They expand to policies that run on stock Dogwood.

## Layout

| Path              | What it is                                                                         |
| ----------------- | ---------------------------------------------------------------------------------- |
| `lib/`            | the layer: rule loading, compilation, the durable log, the decision, the checks    |
| `claude-code/`    | the adapter: one plugin manifest, three hooks, two minted verbs, one slash command |
| `rules/`          | the rule sets, as `@`-annotated Dogwood policies over a base permit                |
| `rules-state/`    | the same rules against a task-state fold rather than a replayed log                |
| `rules-unpinned/` | the same rules under an unpinned event schema, where a rule may name a third party |
| `schemas/`        | the unpinned event schema a rule opts into                                         |
| `test/`           | 23 harnesses, every one deterministic — no model call, no network                  |
| `ab/`             | the measured arms: real sessions, real hosts, scored against a test-suite oracle   |
| `engine-rs/`      | a Rust decision path, for diffing verdicts against the wasm one                    |
| `macros/`         | the macro library and its traces                                                   |

**The split is by directory, not by dependency.** Three things still reach across it, and a host other
than Claude Code would hit all three:

- `lib/catalog.mjs` names Claude Code's tools (`TaskUpdate`, `Edit`, `Bash`) alongside the generic
  schema helpers, so core imports host vocabulary rather than being handed it.
- `lib/diary.mjs` and `lib/cache.mjs` read `CLAUDE_PLUGIN_DATA` for where to write.
- `lib/roster.mjs` and `lib/claims.mjs` read two `CLAUDE_PLUGIN_OPTION_*` variables for the roster and
  the pick-order hint.

Inverting those is a dependency change, not a move: the host would pass its catalog, data root, and
options into the layer instead of the layer reading them. Nothing else in `lib/` knows what a hook is.

**The code calls the durable log a diary** — the module, the function, the data directory, and
[LAYER.md](LAYER.md) all say diary. It is the same thing the design calls the Dogwood durable log: one
append-only JSON-lines file per project, replayed into a freshly compiled rule set on every decision.

## Running it

```bash
npm install                             # @aws/dogwood-wasm, the MCP SDK, and tsx for the oracle
node claude-code/scripts/check.mjs      # the rule set, its obstructions, its option gaps
node test/e2e.mjs                       # every hook, driven as a real subprocess per call
```

Every harness under `test/` runs standalone and exits non-zero on failure. [The layer](LAYER.md#checks)
lists what each one holds down; [the A/B](LAYER.md#the-ab) is the part that costs money.
