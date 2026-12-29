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
# Apply the exact authenticated metadata-only cleanup used in the candidate manifest job.
python3 - <<'PY'
import pathlib, json, struct
root=pathlib.Path('candidate')
expected={'candidate-mac-arm64':('darwin-arm64','dmg'),'candidate-mac-x64':('darwin-x64','dmg'),'candidate-win32-x64':('win32-x64','7z'),'candidate-linux-x64':('linux-x64','tar.xz')}
if set(p.name for p in root.iterdir())!=set(expected): raise SystemExit('Unexpected candidate folders')
for folder,(platform,suffix) in expected.items():
    d=root/folder
    r=json.loads((d/'receipt.json').read_text())
    asset=f"Ninoid-{r['version']}-{platform}.{suffix}"
    if r['platform']!=platform or r['asset']!=asset or not (d/asset).is_file() or (d/asset).is_symlink(): raise SystemExit('Unexpected receipt or binary')
    allowed={asset,'receipt.json'}
    extras=set(p.name for p in d.iterdir())-allowed
    if extras and not platform.startswith('darwin-'): raise SystemExit(f'Unexpected non-Mac extras: {folder}, count={len(extras)}')
    if extras-{'._.','._'+asset,'._receipt.json'}: raise SystemExit(f'Unexpected Mac extras: {folder}, count={len(extras)}')
    for name in sorted(extras):
        p=d/name
        if not p.is_file() or p.is_symlink() or p.stat().st_size>1048576: raise SystemExit('Invalid AppleDouble metadata file')
        b=p.read_bytes()
        if len(b)<26 or struct.unpack_from('>II',b)!=(0x00051607,0x00020000): raise SystemExit('Unexpected AppleDouble header')
        count=struct.unpack_from('>H',b,24)[0]
        if not 0<count<=32 or 26+12*count>len(b): raise SystemExit('Invalid AppleDouble entry table')
        seen=set()
        for i in range(count):
            entry,off,n=struct.unpack_from('>III',b,26+12*i)
            if entry in seen or off<26+12*count or off+n>len(b): raise SystemExit('Invalid AppleDouble entry extent')
            seen.add(entry)
        p.unlink()
    print(f'Authenticated candidate metadata: {folder}; {len(extras)} AppleDouble sidecars removed; binary untouched')
    if set(p.name for p in d.iterdir())!=allowed: raise SystemExit('Unexpected platform members')
PY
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
