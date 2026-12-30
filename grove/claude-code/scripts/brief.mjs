#!/usr/bin/env node
/**
 * The pre-planning brief: the rules in force and who currently owns what, put in
 * front of the agent before it plans rather than after it has already chosen.
 *
 * Guidance and enforcement come from the same rule files, so the brief cannot
 * drift from what is actually checked. The rules and the claim table are
 * advisory restatements of what the veto enforces anyway. Two sections have no
 * rule behind them: recent writes by teammates, because overlapping edits cannot
 * be forbidden while matching is by equality, and the board's index, because a
 * teammate's finding is an assertion rather than a rule and binds nobody.
 */
import { holders } from '../../lib/claims.mjs'
import { diaryPath, read } from '../../lib/diary.mjs'
import { board, index } from '../../lib/findings.mjs'
import { ADVICE, loadRules } from '../../lib/rules.mjs'
import { agentId, boarding, enforcing, payload, projectDir, respond, rulesDir } from './lib/host.mjs'

/** The host truncates additional context past this, so the brief is built to fit. */
const LIMIT = 10_000

/** How far back the brief reports a teammate's writes. */
const WRITE_WINDOW = 2 * 3600

/** Most files the brief names, newest first; the rest are counted, not listed. */
const WRITE_LIMIT = 10

const input = await payload()
// Off is a measurement, not a preference. Five of the seven enforced rules have never
// denied a call in a live team, while the hazards they name happen freely in a team
// with no layer at all — so either the brief's restatement is doing the work and the
// rules are a backstop, or the rules deter through the one that does fire. Suppressing
// the brief while leaving every rule enforced is the only arm that separates them.
if (!enforcing() || process.env.CLAUDE_PLUGIN_OPTION_BRIEF === 'off') {
  process.exit(0)
}

let rules
try {
  rules = loadRules(rulesDir())
} catch (error) {
  process.stderr.write(`could not read the coordination rules: ${error.message}\n`)
  process.exit(0)
}

const diary = read(diaryPath(projectDir(input)))
const owners = holders(diary)
// The heading is load-bearing: the first section's own text claims enforcement,
// so a rule of advice listed under it reads as a prohibition.
const enforced = rules.filter((rule) => rule.status !== ADVICE)
const advisory = rules.filter((rule) => rule.status === ADVICE)
const sections = [
  '## Team coordination rules in force',
  'These are enforced before each tool call, not just advised. A call that breaks one is denied with the rule named.',
  ...enforced.map((rule) => `- **${rule.id}** (${rule.scope}): ${rule.statement}`),
]
if (advisory.length > 0) {
  sections.push(
    '',
    '## Advice the team has set',
    'These are not enforced. A call that ignores one runs, and comes back carrying the note. ' +
      'A note is not a refusal: nothing was blocked and nothing needs undoing.',
    ...advisory.map((rule) => `- **${rule.id}** (${rule.scope}): ${rule.statement}`)
  )
}
if (owners.size > 0) {
  sections.push('', '## Tasks currently claimed', ...[...owners].map(([task, agent]) => `- \`${task}\` — ${agent}`))
}

if (boarding()) {
  sections.push(...index(board(diary, agentId(input))))
}

const touched = recentWrites(diary, agentId(input))
if (touched.length > 0) {
  sections.push(
    '',
    '## Files a teammate wrote recently',
    'No rule stops two teammates editing one file, so this is a heads-up rather than a check. Read before you overwrite.',
    ...touched
  )
}

respond({
  hookSpecificOutput: {
    hookEventName: 'UserPromptSubmit',
    additionalContext: sections.join('\n').slice(0, LIMIT),
  },
})

function recentWrites(diary, me) {
  const now = Math.floor(Date.now() / 1000)
  const files = new Map()
  for (const event of diary) {
    const path = isWrite(event) && event.agent !== me && event.ts >= now - WRITE_WINDOW ? event.input?.file_path : ''
    if (!path) {
      continue
    }
    const entry = files.get(path) ?? { agents: new Set() }
    entry.agents.add(event.agent)
    entry.ts = event.ts
    files.set(path, entry)
  }
  const newest = [...files].sort((a, b) => b[1].ts - a[1].ts)
  const listed = newest
    .slice(0, WRITE_LIMIT)
    .map(([path, entry]) => `- \`${path}\` — ${[...entry.agents].join(', ')}, ${ago(now - entry.ts)}`)
  if (newest.length > WRITE_LIMIT) {
    listed.push(`- …and ${newest.length - WRITE_LIMIT} more`)
  }
  return listed
}

/** A completed write, which is the only kind the diary holds. */
function isWrite(event) {
  return (event.tool === 'Write' || event.tool === 'Edit') && event.kind === 'response'
}

/** How long ago, in the coarsest unit that is still true. */
function ago(seconds) {
  if (seconds < 60) {
    return 'just now'
  }
  return seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3600)}h ago`
}
