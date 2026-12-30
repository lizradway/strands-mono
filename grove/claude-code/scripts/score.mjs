#!/usr/bin/env node
/**
 * Scores one run from its group diary.
 *
 * The diary is written identically whether or not rules are enforced, so the
 * same instrument reads both arms of an A/B. Every count here is a coordination
 * hazard the rules are meant to remove, read off what the team actually did
 * rather than off what it reported doing.
 *
 * Usage: `node scripts/score.mjs [projectDir]`
 */
import { diaryPath, read } from '../../lib/diary.mjs'
import { hazards } from '../../lib/hazards.mjs'

const project = process.argv[2] ?? process.cwd()
const diary = read(diaryPath(project))
if (diary.length === 0) {
  console.error(`no diary for ${project} (looked in ${diaryPath(project)})`)
  process.exit(1)
}

const { agents, callsByAgent, tasksClaimed, counts, detail } = hazards(diary)
console.log(
  JSON.stringify(
    { project, events: diary.length, agents, callsByAgent, tasksClaimed, hazards: counts, detail },
    null,
    2
  )
)
