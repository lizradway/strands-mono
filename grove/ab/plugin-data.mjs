/**
 * Where an *installed* plugin's hooks actually write.
 *
 * `CLAUDE_PLUGIN_DATA` is host-owned. A plugin hook does not inherit the value
 * its parent set: the host overwrites it with
 * `~/.claude/plugins/data/<plugin>-<marketplace>/`, and `--plugin-dir` makes the
 * marketplace `inline`. A harness that exports its own value is therefore
 * measuring a path no install ever takes — the diary lands in the host's
 * directory and the harness reads an empty one.
 *
 * Two consumers need the real root. The scorer reads the diary the session
 * wrote, and arm L's guard hook is a *settings* hook, which does inherit the
 * environment — so without this it would read a different file than the plugin
 * writes and look permissive for the wrong reason.
 *
 * Trials stay isolated anyway: `diaryPath()` keys on the project directory, and
 * every trial builds its own.
 */
import { join } from 'node:path'

/** Marketplace name the host assigns a plugin loaded with `--plugin-dir`. */
const INLINE = 'inline'

/**
 * The directory the host hands this plugin's hooks.
 *
 * @param {string} [plugin] - Plugin name as declared in `.claude-plugin/plugin.json`.
 * @returns {string} Absolute path to the plugin's host-owned data directory.
 */
export function hostDataRoot(plugin = 'checked-coordination') {
  return join(process.env.HOME ?? '/tmp', '.claude', 'plugins', 'data', `${plugin}-${INLINE}`)
}
