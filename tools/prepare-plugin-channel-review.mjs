// Run only inside an isolated, approved private source snapshot.
// This prepares but never publishes an unsigned, verified channel review.
import {execFileSync} from 'node:child_process';
import {createCipheriv,createHash,publicEncrypt,randomBytes,constants} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {loadArchives,notices,planRelease,encoded,checksum} from './plan.mjs';
import {releaseDraft,verifyAssets} from './publish.mjs';
import {pluginRepository,pluginDirectory,pluginTagPattern,verifyChannel,fetchPluginFile,pluginIndexLimit,channelContent,pluginPublicKey} from '@ninoid/plugin-runtime/desktop-channel';
const diagnosticPublicKey = "-----BEGIN PUBLIC KEY-----\nMIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA0CboSrdSU7nGns2mNcPI\nworvYVDvJfrx7X1y+IhtGVfN2lszQoMD+Lp/6SPvex+JngftfP2OiQfcuiM64v6M\nMSYrMC+n9G3Gk/nMuqMX9Z2+XGADVXk5nE7zL5dAYozNPzyzrqOLGEbMQoSnOsGl\nevUp+0Aj0HRuUNSloU/OlHKL8zos00p+GGr2CCPvWOpQET9YyetZSLSdeZQi9/sa\nafY2p37l5JpAL851UF3GZdhVsAtwqRnwyAlN9UPiUumdt9vYc5VzClmD4ryEejZw\n4D2ltf5TbXEbItYWCngAb509haLigTL757fS5boZRFqEcOHobUILShIRR3klFea6\ndbs2ClsjjSkpZPcIMtDtnnCg6x4TXyQp2buDf1fX6BhLFn+RDqt2yLX5IAdtFL2v\njwm9wRNVg1Mr6NADb5SBnBX0mV2XecojjrDqlxoiz3NgJXg03LHo5UiG2OI56xim\njDlOc2oxLNTbX7P8sspUKsrT/mMBiNuZwzcEZ66jtEnLAgMBAAE=\n-----END PUBLIC KEY-----";
const publicKey=process.env.NINOID_CHANNEL_REVIEW_PUBLIC_KEY_FILE ? (await import('node:fs/promises')).readFile(process.env.NINOID_CHANNEL_REVIEW_PUBLIC_KEY_FILE,'utf8') : diagnosticPublicKey;
const output=process.argv[2];if(!output)throw Error('Missing encrypted output path');
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
if(createHash('sha256').update(sha).digest('hex')!==process.env.NINOID_CHANNEL_SOURCE_HASH)throw Error('Unexpected frozen source');
const env={...process.env,ACTIONS_ID_TOKEN_REQUEST_TOKEN:'',ACTIONS_ID_TOKEN_REQUEST_URL:'',GH_PROMPT_DISABLED:'1',GH_HOST:'github.com',GH_NO_UPDATE_NOTIFIER:'1'};
const apiRoot='repos/'+pluginRepository;
const api=(path,...args)=>JSON.parse(execFileSync('gh',['api','--hostname','github.com',apiRoot+path,...args],{env,encoding:'utf8',maxBuffer:16*1024*1024}));
const repo=api('');
// The unsigned review runs with a cross-repository read-only token. The
// repository immutability setting requires administrative read permission and
// must be checked separately by the authorized publisher immediately before
// creating/publishing a draft. Every existing public release must still be
// immutable and every historical catalog and reused archive verified below.
if(repo.full_name!==pluginRepository||repo.visibility!=='public'||repo.archived)throw Error('Expected public plugin repository');
const releases=api('/releases?per_page=100','--paginate','--slurp').flat();
const records=[],drafts=releases.filter(r=>r.draft);
for(const r of releases.filter(r=>!r.draft)){
  if(!r.immutable||r.prerelease||!pluginTagPattern.test(r.tag_name))throw Error('Unexpected existing channel publication');
  const index=verifyChannel(await fetchPluginFile(pluginDirectory(r.tag_name)+'index.json',pluginIndexLimit));
  if(index.tag!==r.tag_name)throw Error('Unexpected release tag');
  records.push(index);
}
const {data,files}=await loadArchives();
const legal=await notices();
const {channel,already,upload}=planRelease(data,records);
if(already)throw Error('Exact channel is already published');
if(process.env.EXPECTED_CHANNEL_TAG&&(channel.tag!==process.env.EXPECTED_CHANNEL_TAG||upload.length!==Number(process.env.EXPECTED_NEW_ARCHIVES)||upload.reduce((n,a)=>n+a.artifact.size,0)!==Number(process.env.EXPECTED_UPLOAD_BYTES)))throw Error('Unapproved channel plan');
if(drafts.length)throw Error('Resolve outstanding release draft before preparing a new channel');
await verifyAssets(channel,channel.assets.filter(a=>a.origin!==channel.tag));
const publicFiles=upload.map(a=>{const bytes=files.get(a.file);if(!bytes||bytes.length!==a.artifact.size||checksum(bytes)!==a.artifact.digest)throw Error('Invalid upload archive');return {name:a.file,sha256:a.artifact.digest,size:bytes.length,content:bytes.toString('base64')};});
const bundle={format:'ninoid-channel-review-v1',source:sha,channel,signingContent:Buffer.from(channelContent(channel)).toString('base64'),pluginPublicKey,draft:releaseDraft(channel),history:records.map(x=>({tag:x.tag,sequence:x.sequence})),notices:{sha256:checksum(legal),content:legal.toString('base64')},files:publicFiles};
const raw=Buffer.from(JSON.stringify(bundle));if(raw.length>96*1024*1024)throw Error('Encrypted review size exceeds limit');
const k=randomBytes(32),nonce=randomBytes(12),wrapped=publicEncrypt({key:await publicKey,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING},k);
const len=Buffer.alloc(2);len.writeUInt16BE(wrapped.length);const header=Buffer.concat([Buffer.from('NCP1'),len,wrapped,nonce]);
const cipher=createCipheriv('aes-256-gcm',k,nonce);cipher.setAAD(header);
const encrypted=Buffer.concat([cipher.update(raw),cipher.final()]);
mkdirSync(dirname(output),{recursive:true});writeFileSync(output,Buffer.concat([header,cipher.getAuthTag(),encrypted]),{mode:0o600});
console.log('Verified channel review: '+channel.assets.length+' archives; '+upload.length+' new; '+upload.reduce((n,a)=>n+a.artifact.size,0)+' bytes; tag '+channel.tag);
