#!/usr/bin/env node
/**
 * Checks the five things that are well-formed and still wrong: a rule that
 * forbids an act forever while reading like it forbids it conditionally, an option
 * the code reads that an install cannot set, a catalog verb no hook matcher routes
 * to the gate, a rule deciding over a verb the gate lowers before it decides, and a
 * rule asking who the principal is under the scope where it is the group.
 *
 * None is a question a type-check can ask. `validate` says each rule is
 * well-formed; it cannot say the escape of a well-formed rule is unreachable,
 * because reachability is a property of the rule set plus the host's configuration
 * rather than of any one policy. And nothing at all connects a name in the code to
 * its declaration in a manifest — not an option's, and not a tool's.
 *
 * Run it after changing `rules_dir` or the `roster` option:
 *
 *   CLAUDE_PLUGIN_OPTION_RULES_DIR=rules/prelude,rules/roster,rules/quorum \
 *   CLAUDE_PLUGIN_OPTION_ROSTER=nick node scripts/check.mjs
 *
 * Exit codes: 0 clean, 2 one or more findings.
 */
import { describeMatchers, loweredHeads, matcherGaps, principalUnderTeam } from '../../lib/matchers.mjs'
import { describe, obstructions } from '../../lib/obstruction.mjs'
import { describeOptions, optionGaps } from './lib/options.mjs'
import { rulesDir } from './lib/host.mjs'
import { describeRoster, roster } from '../../lib/roster.mjs'
import { ADVICE, directoriesOf, loadRules } from '../../lib/rules.mjs'

const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT ?? new URL('..', import.meta.url).pathname
const rules = loadRules(rulesDir())
const members = roster()
const findings = obstructions(rules, members)
const gaps = optionGaps(pluginRoot)
const unmatched = [...matcherGaps(pluginRoot), ...loweredHeads(rules), ...principalUnderTeam(rules)]

console.log(`${rules.length} rule(s) from ${directoriesOf(rulesDir()).join(', ')}`)
// Which tier a rule is in decides whether it can refuse anything, so it is
// printed per rule rather than summarized: a rule of advice listed among the rest
// reads as enforced.
for (const rule of rules) {
  console.log(`  ${(rule.status === ADVICE ? 'advises' : 'enforces').padEnd(8)}  ${rule.id} (${rule.scope})`)
}
console.log(`roster: ${members.length > 0 ? members.join(', ') : '(empty)'}`)
for (const line of describeRoster()) {
  console.log(`  ${line}`)
}

if (findings.length === 0) {
  console.log('\nno obstructions: every rule that forbids an act names an escape the team can reach')
} else {
  console.log(`\n${findings.length} obstruction(s):`)
  console.log(describe(findings))
}

if (gaps.length === 0) {
  console.log('\noptions: every option the code reads is declared, and every declared option is read')
} else {
  console.log(`\n${gaps.length} option gap(s):`)
  console.log(describeOptions(gaps))
}

if (unmatched.length === 0) {
  console.log('\nmatchers: every catalog verb is routed to the gate, and every rule decides over a verb that arrives')
} else {
  console.log(`\n${unmatched.length} unreachable verb(s):`)
  console.log(describeMatchers(unmatched))
}

process.exit(findings.length + gaps.length + unmatched.length === 0 ? 0 : 2)
