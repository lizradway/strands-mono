/**
 * Team-wide token usage, read from the host's own transcripts.
 *
 * **A teammate's tokens reach no field of the leader's result.** `total_cost_usd`
 * prices the whole team — leader plus everyone it spawned — while `usage` reports
 * the leader alone, so a trial scored from the result object states a cost four
 * sessions earned against tokens one of them spent. On the weak-teammate arms that
 * gap is most of the trial: the leader's reported `usage` prices out at about 4% of
 * what the trial billed.
 *
 * `usage` is not even the leader's session total. It is the leader's **final
 * turn-chain** — every assistant message since its last `end_turn`, summed — which
 * is one message in a session that ends cleanly and the whole session in one that
 * never pauses. Checked against all 125 trials on disk: it matches the final chain
 * in 124, and the exception is a trial the harness spoiled and reported as zero.
 *
 * So the usage is recovered from where the host writes it. The leader's transcript
 * is `~/.claude/projects/<slugified-cwd>/<session>.jsonl`, and **no teammate turn
 * appears in it** — `isSidechain` is false on every row — because each spawned
 * teammate gets its own file under `<session>/subagents/agent-<id>.jsonl`, named by
 * the sibling `agent-<id>.meta.json`'s `agentType`. That name is the name the
 * leader spawned the teammate under, so attribution is per teammate and not merely
 * per sub-agent.
 *
 * Priced at list rates the totals reproduce `total_cost_usd` to within 0.1% on
 * every trial of every completed run, which is what makes this a measurement of the
 * team rather than an estimate of it.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** The leader's own identity, matching the diary's. */
const LEAD = 'lead'

const SUFFIX = '.jsonl'

/** Host field names, in this harness's names for them. */
const FIELDS = {
  input: 'input_tokens',
  cacheWrite: 'cache_creation_input_tokens',
  cacheRead: 'cache_read_input_tokens',
  output: 'output_tokens',
}

const zero = () => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0, total: 0 })

/** Adds one tally into another, in place, over the token fields and nothing else. */
function plus(into, extra) {
  for (const field of Object.keys(into)) {
    into[field] += extra[field]
  }
  return into
}

function parse(line) {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

/** Where the host keeps the transcripts for a working directory. */
export function transcriptDir(project) {
  const slug = resolve(project).replace(/[^A-Za-z0-9]/g, '-')
  return join(process.env.HOME ?? '/tmp', '.claude', 'projects', slug)
}

/**
 * One transcript's turns, deduplicated by message id.
 *
 * The host writes an assistant message once per content block — thinking, text,
 * each `tool_use` — and the earlier rows carry a smaller `output_tokens` than the
 * last, while the three input fields repeat unchanged. Summing every row therefore
 * multiplies the input side by the block count and under- or over-states output
 * depending on where it stopped; keeping the largest `output_tokens` per id is the
 * message as the host finally billed it.
 */
function turns(file) {
  const byMessage = new Map()
  for (const line of readFileSync(file, 'utf-8').split('\n')) {
    const row = line ? parse(line) : null
    const usage = row?.type === 'assistant' ? row.message?.usage : null
    if (!usage) {
      continue
    }
    const counted = Object.fromEntries(Object.entries(FIELDS).map(([name, field]) => [name, usage[field] ?? 0]))
    const turn = { ...counted, total: Object.values(counted).reduce((sum, count) => sum + count, 0) }
    const seen = byMessage.get(row.message.id)
    if (!seen || turn.output > seen.output) {
      byMessage.set(row.message.id, { ...turn, model: row.message.model })
    }
  }
  return [...byMessage.values()]
}

/** Which teammate a sub-agent transcript belongs to, as the leader spawned it. */
function agentOf(file) {
  const meta = `${file.slice(0, -SUFFIX.length)}.meta.json`
  const agent = existsSync(meta) ? parse(readFileSync(meta, 'utf-8'))?.agentType : null
  return agent ?? 'unnamed'
}

/** Every spawned teammate's transcript under one leader session. */
function mateSources(dir, session) {
  const sub = join(dir, session, 'subagents')
  if (!existsSync(sub)) {
    return []
  }
  return readdirSync(sub)
    .filter((name) => name.startsWith('agent-') && name.endsWith(SUFFIX))
    .map((name) => ({ agent: agentOf(join(sub, name)), turns: turns(join(sub, name)) }))
}

/**
 * Which session in the project's transcript directory a trial ran.
 *
 * Runs from `team-run.mjs` record the id, so this is only the path for a verdict
 * written before they did. The transcript directory is keyed on the project path
 * and outlives the project, so an `AB_ROOT` a second run re-used holds both
 * sessions — the newest is the one whose verdict is the one on disk. Confirmed on
 * the single trial where it happens: the newer session prices to the billed cost
 * ($1.1975 against $1.19813) and the older to less than half of it.
 */
function latestSession(dir) {
  if (!existsSync(dir)) {
    return null
  }
  const files = readdirSync(dir).filter((name) => name.endsWith(SUFFIX))
  if (files.length === 0) {
    return null
  }
  const newest = files.reduce((best, name) =>
    statSync(join(dir, name)).mtimeMs > statSync(join(dir, best)).mtimeMs ? name : best
  )
  return newest.slice(0, -SUFFIX.length)
}

/**
 * What the whole team spent, by principal.
 *
 * Always returns a tally. A trial whose transcript is gone reads as zeros with
 * `found` false, so a caller never has to tell a missing measurement from a cheap
 * one by looking at the numbers.
 *
 * @param {string} project - The project directory the team worked in.
 * @param {string} [session] - The leader's session id, for a run that recorded one.
 * @returns {object} `lead`, `mates`, `team`, `byAgent`, `models`, `session`, `found`.
 */
export function teamUsage(project, session) {
  const dir = transcriptDir(project)
  const id = session ?? latestSession(dir)
  const leadFile = id ? join(dir, `${id}${SUFFIX}`) : null
  const sources =
    leadFile && existsSync(leadFile) ? [{ agent: LEAD, turns: turns(leadFile) }, ...mateSources(dir, id)] : []

  const byAgent = {}
  const models = {}
  for (const source of sources) {
    byAgent[source.agent] = source.turns.reduce((sum, turn) => plus(sum, turn), byAgent[source.agent] ?? zero())
    const seen = models[source.agent] ?? []
    models[source.agent] = [...new Set([...seen, ...source.turns.map((turn) => turn.model)])].sort()
  }
  const totals = (agents) => agents.reduce((sum, agent) => plus(sum, byAgent[agent]), zero())
  const mates = Object.keys(byAgent).filter((agent) => agent !== LEAD)

  return {
    session: id ?? null,
    found: sources.length > 0,
    lead: byAgent[LEAD] ?? zero(),
    mates: totals(mates),
    team: totals(Object.keys(byAgent)),
    byAgent,
    models,
  }
}
