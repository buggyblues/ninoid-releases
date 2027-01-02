// The public controller stores only reviewable release identities and SHA-256
// digests. Never add private source SHAs, contents, credentials or history.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const sha256 = value => createHash('sha256').update(value).digest('hex');
const sourceRefPattern = /^refs\/heads\/release\/(\d+\.\d+\.\d+)-(\d{8})(?:-rc[1-9]\d*)?$/;
const hashPattern = /^[a-f0-9]{64}$/;
const commitPattern = /^[a-f0-9]{40}$/;
const allowedModes = new Set(['candidate','regenerate','channel-review','plugin-publish','desktop-publish','reconcile']);
const registry = fileURLToPath(new URL('./release-freezes.json', import.meta.url));

export function validateIdentity(ref, digest) {
  const match = sourceRefPattern.exec(ref || '');
  if (!match || ref.trim()!==ref || digest?.length!==64 || !hashPattern.test(digest || '')) throw Error('Invalid frozen release identity');
  const d = match[2], y = +d.slice(0,4), m = +d.slice(4,6), day = +d.slice(6,8);
  const date = new Date(Date.UTC(y,m-1,day));
  if (date.getUTCFullYear()!==y || date.getUTCMonth()!==m-1 || date.getUTCDate()!==day) throw Error('Invalid release date');
  return match[1];
}

export function approvedFreeze(ref, digest, mode, data = JSON.parse(readFileSync(registry,'utf8'))) {
  const version = validateIdentity(ref,digest);
  if (!allowedModes.has(mode) || data.schema !== 1 || !Array.isArray(data.freezes)) throw Error('Invalid release approval registry');
  const matches = data.freezes.filter(entry => entry.ref===ref && entry.sourceSha256===digest);
  if (matches.length!==1) throw Error('No unique reviewed release freeze');
  const a = matches[0];
  if (a.version!==version || !Array.isArray(a.modes) || a.modes.some(x=>!allowedModes.has(x)) || !a.modes.includes(mode)) throw Error('Release mode not approved');
  return a;
}

export function resolveApprovedRelease(lsRemote, ref, digest) {
  validateIdentity(ref,digest);
  const lines = lsRemote.trim().split('\n');
  const columns = lines[0]?.split('\t');
  const sha = columns?.[0];
  if (lines.length!==1 || columns?.length!==2 || columns[1]!==ref || sha?.length!==40 || !commitPattern.test(sha || '') || sha256(sha)!==digest) {
    throw Error('Approved release reference changed or missing');
  }
  return sha;
}

export function verifyChannelLock(freeze, bytes) {
  const approval = freeze.channel;
  if (!approval || !hashPattern.test(approval.lockSha256 || '') ||
      !hashPattern.test(approval.canonicalSha256 || '') ||
      !/^plugins-\d+\.\d+\.\d+-[a-f0-9]{16}$/.test(approval.tag || '') ||
      !Number.isSafeInteger(approval.sequence) || approval.sequence<1 ||
      !Number.isSafeInteger(approval.archiveCount) || approval.archiveCount<1) throw Error('Reviewed signed channel lock missing');
  const {signature,...payload}=JSON.parse(bytes);
  if (!signature || sha256(bytes)!==approval.lockSha256 || payload.tag!==approval.tag ||
      !Array.isArray(payload.assets) || payload.assets.length!==approval.archiveCount ||
      payload.sequence!==approval.sequence ||
      sha256(Buffer.from('ninoid.plugin-catalog.v1\n'+JSON.stringify(payload)))!==approval.canonicalSha256) throw Error('Unapproved signed channel snapshot');
}

export function verifyPluginPlan(freeze, tag, archives, bytes) {
  const p=freeze.pluginPublication;
  if (!p || !/^plugins-\d+\.\d+\.\d+-[a-f0-9]{16}$/.test(tag || '') ||
      !/^(0|[1-9][0-9]{0,3})$/.test(archives || '') || !/^(0|[1-9][0-9]{0,11})$/.test(bytes || '') ||
      tag!==p.tag || archives!==String(p.newArchives) || bytes!==String(p.uploadBytes) ||
      !Number.isSafeInteger(p.sequence) || p.sequence<1 ||
      !Number.isSafeInteger(p.archiveCount) || p.archiveCount<1 || p.archiveCount<p.newArchives ||
      !hashPattern.test(p.canonicalSha256 || '') || p.canonicalSha256.length!==64 ||
      !hashPattern.test(p.noticesSha256 || '') || p.noticesSha256.length!==64) throw Error('Plugin publication plan not approved');
}

export function verifyPluginPublicationContent(freeze, channel, canonicalBytes, noticesBytes) {
  const p=freeze.pluginPublication;
  if (!p || channel?.tag!==p.tag || channel.sequence!==p.sequence ||
      !Array.isArray(channel.assets) || channel.assets.length!==p.archiveCount ||
      sha256(canonicalBytes)!==p.canonicalSha256 || sha256(noticesBytes)!==p.noticesSha256) {
    throw Error('Approved frozen channel bytes differ');
  }
}

if (import.meta.main) {
  const e=process.env;
  try {
    const [operation,mode,path] = process.argv.slice(2);
    const a=approvedFreeze(e.NINOID_RELEASE_REF,e.NINOID_RELEASE_SHA256,mode);
    if (operation==='channel-lock') verifyChannelLock(a,readFileSync(path));
    else if (operation==='plugin-plan') verifyPluginPlan(a,e.EXPECTED_CHANNEL_TAG,e.EXPECTED_NEW_ARCHIVES,e.EXPECTED_UPLOAD_BYTES);
    else if (operation!=='check') throw Error('Unknown release policy operation');
    console.log('Reviewed release policy verified.');
  } catch {
    console.error('Reviewed release policy rejected.'); process.exitCode=1;
  }
}
