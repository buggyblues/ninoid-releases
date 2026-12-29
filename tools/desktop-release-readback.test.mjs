import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { candidate, expectedManifest, files, notesHash, repo, sha, sums, tag, verifyPublished } from './desktop-release-readback.mjs';

const yml = readFileSync(new URL('../.github/workflows/publish-desktop-release.yml', import.meta.url), 'utf8');
const copies = [...yml.matchAll(/^          RELEASE_NOTES: \|-\n([\s\S]*?)\n          ALLOW_UNSIGNED_WINDOWS:/gm)]
  .map(m => m[1].replace(/^ {12}/gm, ''));
const release = () => ({
  tag_name: tag, immutable: true, draft: false, prerelease: true, body: copies[0] + '\n',
  assets: [...files, { name: 'SHA256SUMS', size: Buffer.byteLength(sums), digest: 'sha256:' + sha(sums) }]
    .map(asset => ({...asset, state: 'uploaded'})).reverse(),
});

test('public checks match both guarded notes and exact approved delivery', () => {
  assert.equal(copies.length, 2);
  for (const body of copies) assert.equal(sha(body), notesHash);
  for (const value of [tag, expectedManifest, notesHash, candidate]) assert(yml.includes(value));
  assert.match(yml, /&& inputs\.public_release_approved && !inputs\.verify_only/);
  const verifyJob = yml.split('\n  verify:\n').at(-1);
  assert.match(verifyJob, /&& inputs\.verify_only && !inputs\.public_release_approved/);
  assert.doesNotMatch(verifyJob, /id-token|publisher_client|publish-desktop-release\.mjs|secrets\./i);
  assert.equal(files.length, 4);
  assert.equal(new Set(files.map(f => f.name)).size, 4);
  for (const f of files) assert.match(f.digest, /^sha256:[a-f0-9]{64}$/);
});

test('retry delayed finalization with public GETs and accept reordered verified assets', async () => {
  const events = [404, 503, {...release(), immutable: false}, {...release(), assets: []}, release()];
  const delays = [];
  const result = await verifyPublished({
    request: async (url, opts) => {
      assert.equal(url, 'https://api.github.com/repos/' + repo + '/releases/tags/' + tag);
      assert.equal(opts.method ?? 'GET', 'GET');
      assert(!new Headers(opts.headers).has('authorization'));
      const next = events.shift();
      return typeof next === 'number' ? new Response(null, {status: next}) : Response.json(next);
    },
    sleep: async delay => delays.push(delay),
  });
  assert.equal(result, 'https://github.com/' + repo + '/releases/tag/' + tag);
  assert.deepEqual(delays, [2000, 4000, 8000, 16000]);
});

test('a draft, mutable tag, missing checksum or incomplete upload never passes', async () => {
  for (const change of [
    m => m.draft = true, m => m.immutable = false, m => m.assets.shift(),
    m => m.assets[1].state = 'pending', m => delete m.assets[0].digest,
  ]) {
    const m = release();
    change(m);
    let reads = 0;
    await assert.rejects(verifyPublished({
      request: async () => { reads++; return Response.json(m) }, sleep: async () => {},
    }), /bounded retries/);
    assert.equal(reads, 6);
  }
});

test('reject mismatched notes, tag, inventory, size or bytes on the first read', async () => {
  for (const change of [
    m => m.tag_name += '.other', m => m.body += 'changed', m => m.prerelease = false,
    m => m.assets[2].name = 'unapproved', m => m.assets.push(m.assets[2]),
    m => m.assets[0].digest += '0', m => m.assets[1].size++, m => m.assets[2].digest = 'sha256:' + '0'.repeat(64),
  ]) {
    const m = release();
    change(m);
    let reads = 0;
    await assert.rejects(verifyPublished({
      request: async () => { reads++; return Response.json(m) }, sleep: async () => {},
    }), /identity|notes differ|unexpected asset|integrity mismatch/);
    assert.equal(reads, 1);
  }
});
