// Shared by the scoped publisher and the independent read-only verification job.
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

export const repo = 'buggyblues/ninoid-releases';
export const tag = 'v0.1.47-beta.20261229';
export const candidate = '52591456105';
export const expectedManifest = '93c1cf6ed9c9469012bd6c02b99b8602b0a44eb0c43144e6937ebff4c3c3fc26';
export const notesHash = '24ee9dccff4594fda04a4cc487eac5923c401ab56c553b1b719fda267a6f6ed2';
export const sha = input => createHash('sha256').update(input).digest('hex');

export const files = [
  {name: 'Ninoid-0.1.47-darwin-arm64.dmg', size: 135128126,
   digest: 'sha256:377d4d6b851b969d71c9d536f1c6aed769abf411d223e3331021c31499dd611f'},
  {name: 'Ninoid-0.1.47-darwin-x64.dmg', size: 146832846,
   digest: 'sha256:3bb438e0f7c869dcbeaea80a4ba29acca248cc25f46c51c4ea62e51c17a5fdcb'},
  {name: 'Ninoid-0.1.47-win32-x64-UNSIGNED.7z', size: 128071231,
   digest: 'sha256:9ff71263809b257dd231aaae4192be9bdd473e49ea7006bd2ae67e2a5a8631f4'},
  {name: 'Ninoid-0.1.47-linux-x64.tar.xz', size: 124917120,
   digest: 'sha256:4d105fb586cec446833749d0bc115b349ea60ea3226d63b931ff822d5d522935'},
];
export const sums = files.map(f => f.digest.slice(7) + '  ' + f.name + '\n').join('');
const inventory = [...files, {name: 'SHA256SUMS', size: Buffer.byteLength(sums), digest: 'sha256:' + sha(sums)}];

function validate(release) {
  if (release.tag_name !== tag || release.prerelease !== true) throw Error('Unexpected release identity');
  if (sha((release.body || '').trimEnd()) !== notesHash) throw Error('Release notes differ');
  if (!Array.isArray(release.assets)) throw Error('Invalid asset inventory');
  const remaining = new Map(inventory.map(f => [f.name, f]));
  let complete = true;
  for (const asset of release.assets) {
    const expected = remaining.get(asset.name);
    if (!expected) throw Error('Duplicate or unexpected asset');
    remaining.delete(asset.name);
    if (asset.state !== 'uploaded' || !asset.digest) complete = false;
    if ((asset.digest && asset.digest !== expected.digest) ||
        (asset.state === 'uploaded' && asset.size !== expected.size)) throw Error('Asset integrity mismatch');
  }
  return release.draft === false && release.immutable === true && !remaining.size && complete;
}

// A tag can become visible before finalization propagates. Retry reads only.
// Never retry publication, and never accept a draft, a partial release or changed bytes.
export async function verifyPublished({request = fetch, sleep = wait} = {}) {
  const url = 'https://api.github.com/repos/' + repo + '/releases/tags/' + tag;
  for (const delay of [0, 2000, 4000, 8000, 16000, 30000]) {
    if (delay) await sleep(delay);
    let r;
    try {
      r = await request(url, {
        headers: { Accept: 'application/vnd.github+json', 'Cache-Control': 'no-cache', 'X-GitHub-Api-Version': '2022-11-28' },
        redirect: 'error', signal: AbortSignal.timeout(15000),
      });
    } catch {
      continue;
    }
    if (r.status === 404 || r.status === 429 || r.status >= 500) continue;
    if (!r.ok) throw Error('Public readback HTTP ' + r.status);
    if (validate(await r.json())) return 'https://github.com/' + repo + '/releases/tag/' + tag;
  }
  throw Error('Immutable public release not fully available after bounded retries');
}

if (import.meta.main) {
  const e = process.env;
  if (e.RUN_ID !== candidate || e.EXPECTED_MANIFEST !== expectedManifest ||
      e.RELEASE_TAG !== tag || e.APPROVED_NOTES_HASH !== notesHash) throw Error('Readback target mismatch');
  console.log('Verified immutable four-platform beta release:', await verifyPublished());
}
