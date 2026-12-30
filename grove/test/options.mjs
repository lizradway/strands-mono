/**
 * The seam no other harness can see: an option the code reads that an install
 * cannot set.
 *
 * Every harness here sets `CLAUDE_PLUGIN_OPTION_*` in the environment directly,
 * so all of them pass whether or not the manifest declares the option — which is
 * how `roster` and `resident` were both read by the code and absent from
 * `userConfig`, leaving a real install unable to name an approver while
 * `rules/roster` forbade every approval. The check is a diff of two files, and
 * the point of testing it is that the bug it catches is invisible by
 * construction to everything else.
 *
 * Run from the plugin root: `node test/options.mjs`
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { UNDECLARED, UNREAD, optionGaps } from '../claude-code/scripts/lib/options.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

let failures = 0

function report(passed, line, note) {
  failures += passed ? 0 : 1
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${line}${note ? `  (${note})` : ''}`)
}

/** A throwaway plugin root with one script and one manifest. */
function fixture(source, userConfig) {
  const base = mkdtempSync(join(tmpdir(), 'grove-options-'))
  mkdirSync(join(base, 'scripts', 'lib'), { recursive: true })
  mkdirSync(join(base, '.claude-plugin'))
  writeFileSync(join(base, 'scripts', 'lib', 'thing.mjs'), source)
  writeFileSync(join(base, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'fixture', userConfig }))
  return base
}

function gaps(source, userConfig) {
  const base = fixture(source, userConfig)
  try {
    return optionGaps(base)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

console.log('— the real plugin')
const plugin = join(root, 'claude-code')
report(optionGaps(plugin).length === 0, `${plugin.split('/').pop()} has no option gaps`, 'the regression this guards')

console.log('\n— a read the manifest does not declare')
const undeclared = gaps('export const r = () => process.env.CLAUDE_PLUGIN_OPTION_ROSTER', { enforce: {} })
report(
  undeclared.length === 2 && undeclared[0].kind === UNDECLARED && undeclared[0].option === 'roster',
  `roster -> ${undeclared[0]?.kind}`,
  'read as an env var, absent from userConfig'
)

console.log('\n— a declaration nothing reads')
const unread = gaps('export const nothing = 1', { enforce: {} })
report(unread.length === 1 && unread[0].kind === UNREAD && unread[0].option === 'enforce', `enforce -> ${unread[0]?.kind}`, 'settable, and it does nothing')

console.log('\n— nested scripts are scanned, and a matched pair is clean')
const clean = gaps('export const e = () => process.env.CLAUDE_PLUGIN_OPTION_ENFORCE', { enforce: {} })
report(clean.length === 0, 'one read, one declaration -> no findings', 'under scripts/lib, not scripts/')

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
