#!/usr/bin/env node
/**
 * A resident engine for one project and one rule set.
 *
 * Holds the compiled authorizers across calls and answers one decision per
 * connection. Started by the first hook that finds no engine listening, and
 * never required by one: see `resident.mjs` for why the hook decides for
 * itself when this is not here.
 *
 * Three things it has to keep true, because a stale answer is worse than a slow
 * one:
 *
 * - **It replays what the diary gained since the last call.** The post-tool-use
 *   hook appends from its own process, so the engine's history is only current
 *   if it tails the file rather than trusting the events it already holds.
 * - **It replays from scratch when the diary is no longer the one it read.** A
 *   diary that was cleared is not a diary that gained nothing: an engine keyed
 *   on the project outlives the clear, and would go on denying from events that
 *   exist nowhere while skipping the ones that replaced them.
 * - **It recompiles when a rule file changes.** Rules are edited while a team is
 *   running, and an engine serving the previous set is a rule that silently
 *   stopped applying.
 * - **It exits when a team stops working.** One idle process per project per
 *   rule set, reaped after an hour, rather than one per project forever.
 *
 * Usage: `engined.mjs <project-dir> <rules-dir>`
 */
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { diaryPath, read } from './diary.mjs'
import { compile, verdict } from './engine.mjs'
import { directoriesOf } from './rules.mjs'
import { ask, socketPath } from './resident.mjs'

/** How long the engine waits with no call before exiting. */
const IDLE_MS = 60 * 60 * 1000

const [projectDir, rulesDir] = process.argv.slice(2)
if (!projectDir || !rulesDir) {
  process.stderr.write('usage: engined.mjs <project-dir> <rules-dir>\n')
  process.exit(2)
}

const diary = diaryPath(projectDir)
const socket = socketPath(projectDir, rulesDir)

/** The mtimes of every rule file, so an edited rule set is recompiled rather than served stale. */
function signature() {
  return directoriesOf(rulesDir)
    .flatMap((directory) =>
      readdirSync(directory)
        .filter((name) => name.endsWith('.dw'))
        .sort()
        .map((name) => `${name}:${statSync(join(directory, name)).mtimeMs}`)
    )
    .join('|')
}

let engine
let compiled
let replayed = 0
let opened

/**
 * Whether the diary on disk is still the one the engine replayed, with events
 * only ever added to it.
 *
 * The event count alone cannot tell a cleared diary from an unchanged one, so
 * the engine also remembers the log's oldest record. Appending is only sound
 * while both hold.
 */
function extendsHeld(events) {
  return replayed === 0 || (events.length >= replayed && JSON.stringify(events[0]) === opened)
}

/** Records which log, and how much of it, the engine is now holding. */
function held(events) {
  opened = events.length ? JSON.stringify(events[0]) : undefined
  replayed = events.length
}

/** Brings the engine up to date with the rules on disk and the diary's new events. */
function current() {
  const events = read(diary)
  const rules = signature()
  if (!engine || rules !== compiled || !extendsHeld(events)) {
    engine = compile(rulesDir, events)
    compiled = rules
    held(events)
    return engine
  }
  if (events.length > replayed) {
    engine.append(events.slice(replayed))
    held(events)
  }
  return engine
}

/**
 * Decides every act one call performs, in one round trip.
 *
 * The hook sends the whole lowered call rather than one act at a time: a command
 * that writes three files would otherwise cost three connections to answer a
 * question whose answer is the first denial.
 *
 * Answers with the verdict and every note the call carries if it is allowed.
 */
function decide({ acts = [], agent }) {
  try {
    const engine = current()
    return verdict(acts.map(([tool, input]) => engine.decide(tool, input, agent)))
  } catch (error) {
    return { error: error.message }
  }
}

let idle = setTimeout(() => process.exit(0), IDLE_MS)
idle.unref()

// An engine whose socket has been deleted is unreachable, so it is holding the
// compiled rules for nobody. Checking for it is also how an engine notices its
// data directory was cleaned up underneath it.
setInterval(() => {
  if (!existsSync(socket)) {
    process.exit(0)
  }
}, 15_000).unref()

const server = createServer((connection) => {
  clearTimeout(idle)
  idle = setTimeout(() => process.exit(0), IDLE_MS)
  idle.unref()
  let request = ''
  connection.on('data', (chunk) => {
    request += chunk
  })
  connection.on('end', () => {
    let answer
    try {
      answer = decide(JSON.parse(request))
    } catch (error) {
      answer = { error: error.message }
    }
    connection.end(JSON.stringify(answer))
  })
  connection.on('error', () => connection.destroy())
})

// Compile before listening, so the first hook to connect is answered rather
// than waiting out its timeout while the rules are still being validated.
try {
  current()
} catch (error) {
  process.stderr.write(`engine failed to compile: ${error.message}\n`)
  process.exit(1)
}

// A socket file outlives the process that made it, so one left behind by a
// crashed engine would make every hook wait out its timeout and then compile
// anyway. Binding first and only probing on collision is what keeps two engines
// from racing: whoever binds owns the socket, and a starter that finds a live
// engine already there exits instead of stealing it.
mkdirSync(dirname(socket), { recursive: true })
server.once('error', async (error) => {
  if (error.code !== 'EADDRINUSE') {
    process.exit(1)
  }
  if (await ask(projectDir, rulesDir, { acts: [], agent: '' })) {
    process.exit(0)
  }
  rmSync(socket, { force: true })
  server.once('error', () => process.exit(1))
  server.listen(socket)
})
server.listen(socket)
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    rmSync(socket, { force: true })
    process.exit(0)
  })
}
