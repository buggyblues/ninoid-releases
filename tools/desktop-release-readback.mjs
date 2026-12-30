// Shared by the scoped publisher and the independent read-only verification job.
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

export const repo = 'buggyblues/ninoid-releases';
export const tag = 'v0.1.50-beta.20261230';
export const candidate = '52663399049';
export const expectedManifest = '90881549d7c3585dd94498f5c853b543e6c7d07d504801db2c8140bd9c3ce781';
export const notesHash = 'b1de4995a57fef2a3dbddf0843242132f2c06f80d154834b610457ba37dff6ef';
export const sha = input => createHash('sha256').update(input).digest('hex');

export const files = [
  {name: 'Ninoid-0.1.50-darwin-arm64.dmg', size: 135202285,
   digest: 'sha256:54dbd5694df72efc26dac2eb809542e1f86840951efb1fa0d7457fc9bf156b3b'},
  {name: 'Ninoid-0.1.50-darwin-x64.dmg', size: 146930180,
   digest: 'sha256:d9b98ff8bf061af0894d442f9e27d8e823fc3d6146483cfd303507ba333b23ef'},
  {name: 'Ninoid-0.1.50-win32-x64-UNSIGNED.7z', size: 128084792,
   digest: 'sha256:52abce1c8d68f2a583636cadf0b761dcfccd15b072ba7d281c857ea42b488a6f'},
  {name: 'Ninoid-0.1.50-linux-x64.tar.xz', size: 124942884,
   digest: 'sha256:80eb2db6c65f0e4257ca9e0f460c59bf44c4649c94d189c168355c8d14efcd46'},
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
