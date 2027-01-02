# Release snapshot control

The product repository and this **public distribution controller** are different
repositories. Keep product development on private `main`. Cut a private
`release/<version>-<YYYYMMDD>` (optionally `-rcN`) from one reviewed commit.
Put release-specific generated metadata and locks on that release branch, not
on development main. Fixes are merged back to private main; cherry-pick only
release-blocking fixes into a new reviewed release snapshot. Do not follow
moving main or silently re-freeze during acceptance.

The controller executes from its trusted main ref; its checkout is not the
product checkout. Before authorizing a new candidate, add a reviewed record to
`tools/release-freezes.json`. Example shape (synthetic values, **not an approval**):

```json
{
  "schema": 1,
  "freezes": [{
    "ref": "refs/heads/release/9.8.7-20270102",
    "version": "9.8.7",
    "sourceSha256": "<SHA-256 of the lowercase private 40-character commit, no newline>",
    "modes": ["channel-review"],
    "channel": {
      "tag": "<approved signed plugin channel tag>",
      "sequence": 1,
      "archiveCount": 1,
      "lockSha256": "<exact signed lock file digest>",
      "canonicalSha256": "<canonical signing payload digest>"
    },
    "pluginPublication": {
      "tag": "<approved exact plugin channel tag>",
      "newArchives": 0,
      "uploadBytes": 0,
      "sequence": 1,
      "archiveCount": 1,
      "canonicalSha256": "<reviewed full canonical channel content digest>",
      "noticesSha256": "<reviewed Notices bytes digest>"
    }
  }]
}
```

No raw private commits, source, secrets, history, or customer context belong
here. Each record is specific to the reviewed ref and digest; only include the
explicitly approved modes. `channel-review` and `regenerate` are encrypted,
non-publishing review paths. Add `plugin-publish` only after review of the exact
tag, count, bytes, sequence, full canonical digest and notices digest (the workflow additionally requires publication approval; all are checked before signing).
Add `candidate` only with the exact signed plugin lock. `desktop-publish`
also retains the separate exact candidate-run, manifest, notes, and inventory
approval. `reconcile` remains limited by its exact prior-run and artifact gates.
Do not add a mode simply because a build was requested; review/publication
authority are separate. The initial registry is empty on purpose: this
migration approves no release, including earlier paused candidates.

For future manual dispatches on controller main:

- Use `release_ref` (full private release branch ref) and `source_sha256`
  (digest of the exact reviewed commit, not the raw private SHA).
- Normal candidate jobs independently resolve this ref with the existing
  short-lived read-only OIDC token, check it against the digest, fetch the
  exact commit at depth 1 without tags or brand LFS payloads, and check the
  ref again. A mismatch, missing approval, wrong mode, or moving release
  ref fails closed. Moving private main has no effect.
- Use the same reviewed ref and digest for plugin review/publication and
  desktop publication. Preserve encrypted artifacts, native acceptance,
  exact manifest and separate publisher approval checks. Do not change
  OIDC trust, credentials, runner permissions or public release state.
- Do not reuse approval for a changed release commit; record a new reviewed
  digest and, when appropriate, a new RC ref. Historical diagnostic
  snapshots remain narrowly pinned and are not release authorizations.

Offline acceptance:
`node --test tools/release-freeze.test.mjs tools/desktop-release-readback.test.mjs`.
The fixture uses a real shallow local Git checkout and synthetic authorization;
it does not invoke GitHub Actions, retrieve private source, or publish.

For normal desktop candidates the approved signed lock must already be
committed on the frozen release branch. Verify the exact immutable tag and
all official archive bytes; do not run a moving latest sync during acceptance.
The registry lock is checked before dependency setup and after source/build
checks. Advancing the public plugin channel does not replace a frozen lock.
If the intended channel changed, record a new reviewed release SHA and lock.
