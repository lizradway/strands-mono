/**
 * The resident engine: the same decision, made by a process that is already
 * holding the compiled rules.
 *
 * A hook is a fresh process per tool call, so every call paid for compiling
 * three authorizers and replaying the diary into them — ~1 s, of which the
 * decision itself was ~1 ms. Nothing about history-aware policy requires that;
 * it is the cost of starting over. A long-lived process compiles once and
 * answers over a socket.
 *
 * **It is an optimisation, never a dependency.** If the socket is absent, dead,
 * or slow, the hook compiles in-process and decides anyway, then starts a
 * resident engine for the next call. A safety layer that is silently off when
 * its sidecar is missing is worse than one that is slow.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { connect } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dataRoot } from './diary.mjs'

/** How long a hook waits for the resident engine before compiling the rules itself. */
const TIMEOUT_MS = 2000

/**
 * The socket a resident engine for this project and rule set listens on.
 *
 * Keyed on the rule set as well as the project, so changing `rules_dir` reaches
 * a different engine rather than one compiled from the previous set. It sits
 * beside the diary, which is already per-project and already the thing a
 * resident engine is a cache of.
 *
 * @param {string} projectDir - The project root.
 * @param {string} rulesDir - The rule directories, as configured.
 * @returns {string} Absolute path to the socket.
 */
export function socketPath(projectDir, rulesDir) {
  const key = createHash('sha256').update(`${projectDir}\n${rulesDir}`).digest('hex').slice(0, 16)
  return join(dataRoot(), `engine-${key}.sock`)
}

/**
 * Asks a resident engine to decide one call.
 *
 * @param {string} projectDir - The project root.
 * @param {string} rulesDir - The rule directories, as configured.
 * @param {{acts: [string, object][], agent: string}} call - The lowered call to decide.
 * @returns {Promise<{denial?: object, advice: object[], error?: string}|undefined>} The verdict and its notes, or `undefined` when no engine answered.
 */
export function ask(projectDir, rulesDir, call) {
  return new Promise((resolve) => {
    const socket = connect(socketPath(projectDir, rulesDir))
    let answer = ''
    const give_up = () => {
      socket.destroy()
      resolve(undefined)
    }
    socket.setTimeout(TIMEOUT_MS, give_up)
    socket.on('error', give_up)
    socket.on('connect', () => socket.end(`${JSON.stringify(call)}\n`))
    socket.on('data', (chunk) => {
      answer += chunk
    })
    socket.on('close', () => {
      try {
        resolve(JSON.parse(answer))
      } catch {
        resolve(undefined)
      }
    })
  })
}

/**
 * Starts a resident engine for this project and rule set, and does not wait for
 * it.
 *
 * Detached and fully unparented: the hook that starts it exits within
 * milliseconds, and the engine has to outlive it to be worth starting. The rule
 * set is passed as an argument rather than read from the environment, so the
 * engine serves the rules the hook that started it was configured with.
 *
 * @param {string} projectDir - The project root.
 * @param {string} rulesDir - The rule directories, as configured.
 * @returns {void}
 */
export function start(projectDir, rulesDir) {
  const daemon = fileURLToPath(new URL('./engined.mjs', import.meta.url))
  spawn(process.execPath, [daemon, projectDir, rulesDir], {
    detached: true,
    stdio: 'ignore',
    env: process.env,
  }).unref()
}
