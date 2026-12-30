/**
 * The seam between what the code reads and what an install can supply.
 *
 * A plugin option reaches the code as `CLAUDE_PLUGIN_OPTION_<NAME>`, and reaches
 * the install as a `userConfig` key in the manifest. Nothing connects the two, so
 * an option the code reads and the manifest does not declare is unsettable — and
 * every harness here sets the environment variable directly, which is exactly why
 * no test that exists can see it. It has happened three times.
 *
 * Both directions are findings. Undeclared means the option cannot be set;
 * unread means it can be set and does nothing.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const PREFIX = 'CLAUDE_PLUGIN_OPTION_'

export const UNDECLARED = 'undeclared'
export const UNREAD = 'unread'

/**
 * Options the code reads but the manifest does not declare, and vice versa.
 *
 * @param {string} pluginRoot - The plugin directory.
 * @returns {{kind: string, option: string, message: string}[]} One finding per mismatched option.
 */
export function optionGaps(pluginRoot) {
  // The core library reads options too, and it sits outside the plugin, so a
  // scan of the adapter alone would call every core option unread.
  const read = optionsRead(join(pluginRoot, 'scripts'), join(pluginRoot, '..', 'lib'))
  const declared = new Set(Object.keys(manifest(pluginRoot).userConfig ?? {}))
  return [
    ...[...read]
      .filter((option) => !declared.has(option))
      .map((option) => ({
        kind: UNDECLARED,
        option,
        message: `is read as ${PREFIX}${option.toUpperCase()} but is not in the manifest's userConfig, so an install cannot set it`,
      })),
    ...[...declared]
      .filter((option) => !read.has(option))
      .map((option) => ({
        kind: UNREAD,
        option,
        message: 'is offered by the manifest and read by nothing, so setting it has no effect',
      })),
  ]
}

/** @param {{kind: string, option: string, message: string}[]} findings */
export function describeOptions(findings) {
  return findings.map((finding) => `  [${finding.kind}] ${finding.option}: ${finding.message}`).join('\n')
}

/** Every option name the given directories read, lowercased to the manifest's spelling. */
function optionsRead(...dirs) {
  const names = new Set()
  for (const file of dirs.flatMap(sources)) {
    for (const match of readFileSync(file, 'utf-8').matchAll(new RegExp(`${PREFIX}([A-Z0-9_]+)`, 'g'))) {
      names.add(match[1].toLowerCase())
    }
  }
  return names
}

/** Every `.mjs` under a directory, which an install need not have. */
function sources(dir) {
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return sources(path)
    }
    return entry.name.endsWith('.mjs') ? [path] : []
  })
}

function manifest(pluginRoot) {
  return JSON.parse(readFileSync(join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf-8'))
}
