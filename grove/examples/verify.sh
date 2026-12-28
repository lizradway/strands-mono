#!/usr/bin/env bash
# Exercise the macro library end to end.
#
# Needs the `dogwood` CLI on PATH, or DOGWOOD pointing at a built binary:
#   git clone https://github.com/dogwood-policy/dogwood && cd dogwood
#   cargo build --release -p dogwood-cli
#   DOGWOOD=$PWD/target/release/dogwood
set -euo pipefail

D="${DOGWOOD:-dogwood}"
cd "$(dirname "$0")"

common=(--policy-schema service.cedarschema --event-schema unpinned.dwschema --macros ../macros.dw)

echo "── validate: all four rules as macro calls"
"$D" validate "${common[@]}" rules.dw

echo
echo "── replay held: w1 claims t1-parser, w2 tries it, w1 releases, w2 retries"
"$D" replay "${common[@]}" --trace claim.log held.dw | grep -E '@0 |@10 |@20 |@30 '

echo
echo "── replay approvers >= 1 (consent): w1 self-approves, then w2 and w3 approve"
"$D" replay "${common[@]}" --trace approve.log consent.dw | grep -E '@5 |@15 |@25 '

echo
echo "── replay approvers >= 2 (quorum): same trace, higher threshold"
"$D" replay "${common[@]}" --trace approve.log quorum.dw | grep -E '@5 |@15 |@25 '

echo
echo "── replay held_by: a teammate's claim is protected, the actor's own is not"
"$D" replay "${common[@]}" --trace steal.log steal.dw | grep -E '@0 |@10 |@20 '

echo
echo "── validate held under the PINNED default schema (agent scope, unless position)"
"$D" validate --policy-schema service.cedarschema --macros ../macros.dw own-claim.dw

echo
echo "── explain: the expansion, informalized"
"$D" explain "${common[@]}" rules.dw
