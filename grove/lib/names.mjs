/**
 * Canonical names for the things rules are written about.
 *
 * A temporal event match binds fields by equality, so two teammates who name one
 * thing differently are, to the engine, working on different things. A task id
 * is minted by the host and is already canonical; a path is typed by the agent
 * and is not, so every path-shaped argument is reduced to one project-relative
 * spelling before it is decided or recorded.
 *
 * This makes one thing have one name. It does not make one name contain
 * another: canonical `src/parser/lexer.ts` still does not match a claim on
 * `src/parser`, because equality is the whole of the matching.
 */
import { isAbsolute, relative, resolve, sep } from 'node:path'

/**
 * Input fields that name a filesystem path, across every tool in the catalog.
 *
 * `target` is the thing an `approve` is about, which is path-shaped whenever the
 * governed act is a write. A target that names something else survives this
 * unchanged only while it has no separators and no leading `..` — one more face
 * of the rule that every name a rule compares comes off a host-minted list.
 */
const PATH_FIELDS = new Set(['file_path', 'target'])

/**
 * Path-shaped fields only some tools carry, keyed by the tool that carries them.
 *
 * `subject` cannot go in the set above because two tools spell different things
 * with it: on `record_finding` it names the file a finding is about, and on
 * `TaskCreate` it is the sentence a leader typed. Canonicalizing the second would
 * rewrite that sentence into a path relative to the project.
 */
const BY_TOOL = new Map([['record_finding', new Set(['subject'])]])

/** @type {Set<string>} */
const NONE = new Set()

/**
 * One tool input with every path-shaped field in canonical form.
 *
 * @param {object} input - The tool input as the host supplied it.
 * @param {string} projectDir - The project root paths are named relative to.
 * @param {string} [toolName] - The tool, for fields that are path-shaped on it alone.
 * @returns {object} The input, with path fields canonicalized.
 */
export function canonical(input, projectDir, toolName) {
  const alsoPaths = BY_TOOL.get(toolName) ?? NONE
  return Object.fromEntries(
    Object.entries(input ?? {}).map(([field, value]) => [
      field,
      (PATH_FIELDS.has(field) || alsoPaths.has(field)) && typeof value === 'string'
        ? canonicalPath(value, projectDir)
        : value,
    ])
  )
}

/**
 * One path as a project-relative POSIX path.
 *
 * A path outside the project keeps its absolute form: there is no relative
 * spelling of it that two teammates would both derive.
 */
function canonicalPath(value, projectDir) {
  if (!value) {
    return value
  }
  const absolute = isAbsolute(value) ? resolve(value) : resolve(projectDir, value)
  const within = relative(projectDir, absolute)
  const name = within && !within.startsWith('..') ? within : absolute
  return name.split(sep).join('/')
}
