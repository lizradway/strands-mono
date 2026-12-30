/**
 * Disk cache for the two deterministic steps a hook would otherwise redo on
 * every tool call: generating the action schema, and type-checking the rules
 * against it.
 *
 * A hook is a fresh process, so there is no in-memory cache to fall back on, and
 * these two steps dominate the decision's cost. Both are pure functions of the
 * tool catalog and the rule text, so a digest of the inputs is a sound key.
 *
 * Validation is cached as a marker rather than a result: a rule set that
 * type-checks once type-checks forever against the same schema, and a rule set
 * that fails is never marked, so it is re-checked and re-reported every time.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Where cached artifacts live, alongside the diary and kept across plugin updates. */
function cacheDir() {
  const root = process.env.CLAUDE_PLUGIN_DATA ?? join(process.env.HOME ?? '/tmp', '.claude', 'checked-coordination')
  const directory = join(root, 'cache')
  mkdirSync(directory, { recursive: true })
  return directory
}

const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 32)

/**
 * The cached result of `generate`, computing and storing it on a miss.
 *
 * @param {string} key - Digest input identifying the generator's inputs.
 * @param {() => string} generate - Produces the artifact on a miss.
 * @returns {string} The artifact.
 */
export function cachedText(key, generate) {
  const path = join(cacheDir(), `${digest(key)}.txt`)
  if (existsSync(path)) {
    return readFileSync(path, 'utf-8')
  }
  const text = generate()
  writeFileSync(path, text)
  return text
}

/**
 * Runs `check` unless this exact input has already passed it.
 *
 * @param {string} key - Digest input identifying what is being checked.
 * @param {() => string[]} check - Returns validation error messages, empty when valid.
 * @throws {Error} Naming every error, when the check fails.
 * @returns {void}
 */
export function checkedOnce(key, check) {
  const path = join(cacheDir(), `${digest(key)}.ok`)
  if (existsSync(path)) {
    return
  }
  const errors = check()
  if (errors.length > 0) {
    throw new Error(errors.join('; '))
  }
  writeFileSync(path, '')
}
