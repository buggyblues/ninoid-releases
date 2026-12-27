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
node tools/desktop-release/manifest.mjs candidate approval --require-ready
printf '%s  approval/manifest.json\n' "$EXPECTED_MANIFEST" | sha256sum -c -
cmp expected/manifest.json approval/manifest.json
cmp expected/SHA256SUMS approval/SHA256SUMS
node --input-type=module -e '
import fs from "node:fs";
const m=JSON.parse(fs.readFileSync("approval/manifest.json","utf8"));
if(m.source!==process.env.EXPECTED_SOURCE || !(process.env.RELEASE_TAG==="v"+m.version || process.env.RELEASE_TAG.startsWith("v"+m.version+"-"))) throw Error("Tag or source does not match the approved manifest");
for(const a of m.assets) fs.copyFileSync("candidate/"+a.folder+"/"+a.asset,"delivery/"+a.asset,fs.constants.COPYFILE_EXCL);
const notes=process.env.RELEASE_NOTES.trim();
if(!notes || /[\u3400-\u9fff]/u.test(notes) || !/^## /m.test(notes)) throw Error("English product release notes with section headings are required");
fs.writeFileSync("release-notes.md",notes+"\n",{flag:"wx"});
'
cp approval/SHA256SUMS delivery/SHA256SUMS
(cd delivery && sha256sum -c SHA256SUMS)
