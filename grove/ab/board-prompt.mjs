/**
 * The board, as the members are told about it — one text, shared by every
 * workload, and off unless a run asks for it.
 *
 * **Off by default because turning it on changes the prompt.** Every trial on
 * disk ran a member prompt and a tool grant without `record_finding` in it, and
 * `team-stats.mjs` pools runs. A board clause added unconditionally would make
 * the next run's members incomparable with the 126 before them while every
 * directory name and arm letter stayed the same — the exact failure the workload
 * guard already exists to prevent, arriving through the prompt instead.
 *
 * **On in both arms of the board A/B.** The variable is the `board` plugin
 * option, which gates delivery alone: with it off a member still records
 * findings, still has the verb, and still spends the turns, and no teammate is
 * ever shown one. So the clause, the grant, and the cost of writing are held
 * identical and the single difference is whether anybody reads them.
 */

/** Whether this run tells the members about the board at all. */
export const BOARD = process.env.AB_BOARD === '1'

/** The verb's name as the host composes it for a plugin's own MCP server. */
export const BOARD_TOOL = 'mcp__plugin_checked-coordination_verbs__record_finding'

/**
 * The clause, numbered by the caller so it reads as part of one list.
 *
 * Says outright that recording notifies nobody and binds nobody, because both
 * are things a member would otherwise assume: a tool named `record_finding`
 * sounds like a message, and a layer that denies calls makes anything it carries
 * read as a rule.
 *
 * @param {number} number - The position it takes in the member's rule list.
 * @returns {string} The clause, or `''` when the board is off this run.
 */
export function boardClause(number) {
  if (!BOARD) {
    return ''
  }
  return `\n${number}. If you find out something about this repository that a teammate could not work out for themselves — a constraint the code actually has, a trap, something that is not where it looks like it is — call record_finding with subject (the file path or the task id it is about), claim (the finding in one line), evidence (a file you wrote, a command you ran, or a task you claimed), and body (the detail). Recording it tells nobody: a teammate is shown it only if their own work reaches that subject. It binds nobody either, including you.`
}
