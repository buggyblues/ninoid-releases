// Shared by the scoped publisher and the independent read-only verification job.
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

export const repo = 'buggyblues/ninoid-releases';
export const tag = 'v0.1.48-beta.20261230';
export const candidate = '52631915625';
export const expectedManifest = '73e18b603d9910d98f5d1aee2be4829434ecbc12add0033d43f56b5c42365643';
export const notesHash = 'bb2e05c0d34fc14cdfe4ccc8ec1e45dd2f84cf9a54f9ccf9bc3c7e8197f759d9';
export const sha = input => createHash('sha256').update(input).digest('hex');

export const files = [
  {name: 'Ninoid-0.1.48-darwin-arm64.dmg', size: 135226450,
   digest: 'sha256:49b972f4ea9f0911d491652b63955a957835ffef5fc27b2d85abfff773ff798e'},
  {name: 'Ninoid-0.1.48-darwin-x64.dmg', size: 146809757,
   digest: 'sha256:4b95f027a78e7309fab337a15fdf2e09bcee932c3977e009438303b694c43a56'},
  {name: 'Ninoid-0.1.48-win32-x64-UNSIGNED.7z', size: 128086285,
   digest: 'sha256:7cfcb5d3f23b361d21e04a643f03b2f8a76b24d126b71fd49658dac3d052b032'},
  {name: 'Ninoid-0.1.48-linux-x64.tar.xz', size: 124939872,
   digest: 'sha256:fbf5571531e7c24048977537c946a0b9302d8f1a8e9d1ca2a265f97e6cffc707'},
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
