#!/usr/bin/env bash
set -euo pipefail
: "${GH_TOKEN:?}" "${RUN_ID:?}" "${EXPECTED_SOURCE:?}" "${EXPECTED_MANIFEST:?}" "${RELEASE_TAG:?}" "${RELEASE_NOTES:?}" "${NINOID_BUNDLE_KEY:?}"
[[ "$RUN_ID" =~ ^[0-9]+$ ]]
[[ "$EXPECTED_SOURCE" =~ ^[a-f0-9]{40}$ ]]
[[ "$EXPECTED_MANIFEST" =~ ^[a-f0-9]{64}$ ]]
[[ "$RELEASE_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9][A-Za-z0-9.-]*)?$ ]]
test "$(git rev-parse HEAD)" = "$EXPECTED_SOURCE"
gh api "repos/$GITHUB_REPOSITORY/actions/runs/$RUN_ID" > run.json
node -e 'const r=require("./run.json"); if(r.conclusion!=="success" || r.event!=="workflow_dispatch" || r.head_branch!=="main" || r.path!==".github/workflows/desktop-candidate.yml") throw Error("Wrong candidate run")'
mkdir incoming-bundles candidate approval delivery
gh run download "$RUN_ID" --pattern 'candidate-*' --dir incoming-bundles --repo "$GITHUB_REPOSITORY"
for name in candidate-mac-arm64 candidate-mac-x64 candidate-win32-x64 candidate-linux-x64; do
  node ../tools/sealed-bundle.mjs open "incoming-bundles/$name/bundle.enc" "candidate/$name"
done
node ../tools/sealed-bundle.mjs open incoming-bundles/candidate-approval/bundle.enc expected
[[ "${ALLOW_UNSIGNED_WINDOWS:-false}" == "true" || "${ALLOW_UNSIGNED_WINDOWS:-false}" == "false" ]]
if [[ "${ALLOW_UNSIGNED_WINDOWS:-false}" == "true" ]]; then
  node tools/desktop-release/manifest.mjs candidate approval
else
  node tools/desktop-release/manifest.mjs candidate approval --require-ready
fi
printf '%s  approval/manifest.json\n' "$EXPECTED_MANIFEST" | sha256sum -c -
cmp expected/manifest.json approval/manifest.json
cmp expected/SHA256SUMS approval/SHA256SUMS
node ../tools/assemble-approved-delivery.mjs
(cd delivery && sha256sum -c SHA256SUMS)
