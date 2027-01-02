// Run from the exact, private, isolated source snapshot after strict checks.
// Only this final trusted step receives the publisher signing key and mints
// the separate, short-lived GitHub App installation token.
import {spawnSync} from 'node:child_process';
import {createPrivateKey,createPublicKey,createHash,createDecipheriv,privateDecrypt,constants,sign} from 'node:crypto';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,lstatSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {approvedFreeze,verifyPluginPlan,verifyPluginPublicationContent} from './release-freeze.mjs';
const repo='buggyblues/ninoid-plugins';
const expectedKey='MCowBQYDK2VwAyEAOSZmEUdhpGpV5/LLhbiQvDAzlYPwt7sSqZExxLMSJ5w=';
const e=process.env;
let token, work, temp, stage='Configuration';
const safeEnv={};
for(const k of ['PATH','HOME','USER','TMPDIR','TEMP','LANG','SSL_CERT_FILE','XDG_CONFIG_HOME','GH_CONFIG_DIR'])if(e[k])safeEnv[k]=e[k];
const tag=e.EXPECTED_CHANNEL_TAG;
const count=Number(e.EXPECTED_NEW_ARCHIVES),bytes=Number(e.EXPECTED_UPLOAD_BYTES);
const approved=e.PUBLISH_APPROVED==='true';
const sha=b=>createHash('sha256').update(b).digest('hex');
function decode64(value){if(typeof value!=='string'||value.length>128*1024*1024)throw Error('Encoded payload');const b=Buffer.from(value,'base64');if(b.toString('base64')!==value)throw Error('Noncanonical payload');return b;}
function replaceOnce(s,a,b){if(s.split(a).length!==2)throw Error('Official source shape changed');return s.replace(a,()=>b);}
function child(args,extra={}) {
  const r=spawnSync(process.execPath,args,{env:{...safeEnv,...extra},encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:25*60*1000,maxBuffer:32*1024*1024});
  if(r.status!==0)throw Error('Publication command failed');
  return r.stdout;
}
try {
  const freeze=approvedFreeze(e.NINOID_RELEASE_REF,e.NINOID_RELEASE_SHA256,'plugin-publish');
  verifyPluginPlan(freeze,tag,e.EXPECTED_NEW_ARCHIVES,e.EXPECTED_UPLOAD_BYTES);
  if(sha(e.NINOID_SOURCE_SHA||'')!==freeze.sourceSha256)throw Error('Unapproved publisher source identity');
  if(!e.NINOID_PLUGIN_SIGNING_KEY||!e.ACTIONS_ID_TOKEN_REQUEST_TOKEN||!e.ACTIONS_ID_TOKEN_REQUEST_URL||!/^Iv[a-zA-Z0-9]+$/.test(e.PUBLISHER_CLIENT_ID||'')||!/^\d+$/.test(e.PUBLISHER_INSTALLATION_ID||'')||!tag||!Number.isSafeInteger(count)||!Number.isSafeInteger(bytes)||!['true','false'].includes(e.PUBLISH_APPROVED))throw Error('Invalid configuration');
  const signingKey=e.NINOID_PLUGIN_SIGNING_KEY;
  const k=createPrivateKey(signingKey);
  if(k.asymmetricKeyType!=='ed25519'||createPublicKey(k).export({format:'der',type:'spki'}).toString('base64')!==expectedKey)throw Error('Unexpected signing key');
  console.log('Existing pinned Ed25519 publisher key verified.');
  if(!approved||!e.NINOID_PLUGIN_STAGING_KEY||!e.BUNDLE_FILE||! /^[a-f0-9]{64}$/.test(e.EXPECTED_BUNDLE_HASH||'')||! /^[a-f0-9]{40}$/.test(e.NINOID_SOURCE_SHA||''))throw Error('Missing publication approval or stage');
  stage='Authenticate exact encrypted review';
  const info=lstatSync(e.BUNDLE_FILE);
  if(!info.isFile()||info.size<420||info.size>100*1024*1024)throw Error('Bad bundle');
  const enc=readFileSync(e.BUNDLE_FILE);
  if(sha(enc)!==e.EXPECTED_BUNDLE_HASH||enc.subarray(0,4).toString()!=='NCP1')throw Error('Bundle digest mismatch');
  const len=enc.readUInt16BE(4),end=6+len+12;
  if(len!==384||enc.length<=end+16)throw Error('Invalid envelope');
  const stageKey=createPrivateKey(e.NINOID_PLUGIN_STAGING_KEY);
  if(stageKey.asymmetricKeyType!=='rsa'||stageKey.asymmetricKeyDetails.modulusLength!==3072)throw Error('Unexpected staging key');
  const aes=privateDecrypt({key:stageKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},enc.subarray(6,6+len));
  if(aes.length!==32)throw Error('Invalid encryption key');
  const decipher=createDecipheriv('aes-256-gcm',aes,enc.subarray(6+len,end));
  decipher.setAAD(enc.subarray(0,end));decipher.setAuthTag(enc.subarray(end,end+16));
  const bundle=JSON.parse(Buffer.concat([decipher.update(enc.subarray(end+16)),decipher.final()]).toString('utf8'));
  if(bundle.format!=='ninoid-channel-review-v1'||bundle.source!==e.NINOID_SOURCE_SHA||bundle.pluginPublicKey!==expectedKey||bundle.channel?.tag!==tag||bundle.channel.repository!==repo||!Array.isArray(bundle.files)||bundle.files.length!==count)throw Error('Wrong reviewed channel');
  stage='Prepare approved official verification routines without package installation';
  work=mkdtempSync(join(tmpdir(),'ninoid-publisher-'));
  const runtimeSource=readFileSync('packages/plugin-runtime/src/desktop-channel.ts','utf8');
  const archiveSource=readFileSync('packages/kernel/src/package-archive.ts','utf8');
  const workbenchSource=readFileSync('packages/kernel/src/workbench-package.ts','utf8');
  if(!archiveSource.includes('export const MAX_PLUGIN_ARCHIVE_BYTES = MAX_WORKBENCH_PACKAGE_BYTES + 1024 * 1024;')||!workbenchSource.includes('export const MAX_WORKBENCH_PACKAGE_BYTES = 24 * 1024 * 1024;'))throw Error('Review archive size contract change');
  const runtime=replaceOnce(runtimeSource,"import { MAX_PLUGIN_ARCHIVE_BYTES } from '@ninoid/kernel/package-archive';","const MAX_PLUGIN_ARCHIVE_BYTES = 25 * 1024 * 1024;");
  writeFileSync(join(work,'desktop-channel.ts'),runtime,{flag:'wx',mode:0o600});
  const rt=await import(pathToFileURL(join(work,'desktop-channel.ts')).href);
  if(rt.pluginPublicKey!==expectedKey||rt.pluginRepository!==repo||!rt.channelContent(bundle.channel).equals(decode64(bundle.signingContent)))throw Error('Canonical review mismatch');
  if(rt.pluginTag(bundle.channel)!==tag)throw Error('Approved inventory tag mismatch');
  // Bind the per-release reviewed complete canonical inventory, sequence and
  // Notices bytes before signing; never infer approval from a matching tag alone.
  verifyPluginPublicationContent(freeze,bundle.channel,rt.channelContent(bundle.channel),decode64(bundle.notices.content));
  // Validate the entire canonical schema using the exact host verifier.
  const sig=sign(null,rt.channelContent(bundle.channel),k).toString('base64');
  rt.verifyChannel(Buffer.from(JSON.stringify({...bundle.channel,signature:sig})+'\n'));
  const expected=new Map(bundle.channel.assets.filter(a=>a.origin===tag).map(a=>[a.file,a]));
  if(expected.size!==count)throw Error('New archive count mismatch');
  let total=0;
  for(const f of bundle.files){
    const entry=expected.get(f.name),b=decode64(f.content);
    if(!entry||entry.artifact.size!==f.size||b.length!==f.size||entry.artifact.digest!==f.sha256||sha(b)!==f.sha256)throw Error('New archive mismatch');
    expected.delete(f.name);total+=b.length;
  }
  if(expected.size||total!==bytes||sha(decode64(bundle.notices.content))!==bundle.notices.sha256)throw Error('Archive list or notices mismatch');
  const reviewFile=join(work,'review.json');
  writeFileSync(reviewFile,JSON.stringify(bundle),{flag:'wx',mode:0o600});
  const plan=readFileSync('tools/desktop-plugins/plan.mjs','utf8');
  const start=plan.indexOf('function compare(a, b) {');
  if(start<0||plan.indexOf('export function planRelease(',start)<0||plan.indexOf('export async function signedIndex(',start)<0)throw Error('Official plan shape changed');
  const adapter=`import {createHash,createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {lstat,readFile,realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {channelContent,pluginInventory,pluginPublicKey,pluginRepository,pluginTag,standaloneChannel,verifyChannel} from './desktop-channel.ts';
const reviewed=JSON.parse(await readFile(process.env.NINOID_REVIEW_FILE,'utf8'));
export const root=resolve('.');
export const checksum=b=>createHash('sha256').update(b).digest('hex');
export const encoded=value=>Buffer.from(JSON.stringify(value)+'\\n');
export const inventory=()=>pluginInventory(reviewed.channel);
export async function loadArchives(){return {data:inventory(),files:new Map(reviewed.files.map(f=>[f.name,Buffer.from(f.content,'base64')]))};}
export async function notices(){return Buffer.from(reviewed.notices.content,'base64');}
`+plan.slice(start);
  writeFileSync(join(work,'plan.mjs'),adapter,{flag:'wx',mode:0o600});
  console.log('Authenticated exact official reviewed archives: '+count+' new, '+total+' bytes.');
  stage='OIDC request';
  const oidc=new URL(e.ACTIONS_ID_TOKEN_REQUEST_URL);
  oidc.searchParams.set('audience','https://github.com/login/oauth');
  const jwtResponse=await fetch(oidc,{headers:{Authorization:'Bearer '+e.ACTIONS_ID_TOKEN_REQUEST_TOKEN}});
  if(!jwtResponse.ok)throw Error('OIDC request failed');
  const jwt=(await jwtResponse.json()).value;
  if(!jwt)throw Error('Missing OIDC assertion');
  stage='Scoped publisher installation exchange';
  const response=await fetch('https://api.github.com/app/installations/'+e.PUBLISHER_INSTALLATION_ID+'/access_tokens?client_id='+e.PUBLISHER_CLIENT_ID,{method:'POST',headers:{Authorization:'Bearer '+jwt,Accept:'application/vnd.github+json','Content-Type':'application/json'},body:JSON.stringify({repositories:['ninoid-plugins'],permissions:{contents:'write',administration:'read'}})});
  if(!response.ok){
    // Never emit credentials, assertion payloads, or raw response bodies.
    const payload=JSON.parse(Buffer.from(jwt.split('.')[1],'base64url').toString('utf8'));
    const claimChecks={
      subject:payload.sub==='repo:buggyblues/ninoid-releases:environment:plugin-publish',
      repo:payload.repository==='buggyblues/ninoid-releases',
      branch:payload.ref==='refs/heads/main',
      workflow:payload.workflow_ref==='buggyblues/ninoid-releases/.github/workflows/publish-plugin-channel.yml@refs/heads/main',
      event:payload.event_name==='workflow_dispatch',
      audience:payload.aud==='https://github.com/login/oauth',
      environment:payload.environment==='plugin-publish'
    };
    let source='';
    try{const v=await response.json();source=typeof v.message==='string'?v.message:'';}catch{}
    const category=/policy|claim|federat|issuer|subject|audience/i.test(source)?'policy':/permission|scope/i.test(source)?'scope':/not found/i.test(source)?'not-found':/credential|authentication|unauthorized|jwt/i.test(source)?'authentication':/validation|invalid|unprocessable/i.test(source)?'validation':/rate limit/i.test(source)?'rate-limit':'other';
    console.error('Publisher exchange HTTP status:',response.status,'category:',category,'expected claim matches:',JSON.stringify(claimChecks));
    throw Error('Publisher exchange failed');
  }
  const data=await response.json();
  token=data.token;
  if(!token||data.permissions?.contents!=='write'||data.permissions?.administration!=='read'||Object.keys(data.permissions).some(x=>!['contents','administration','metadata'].includes(x)))throw Error('Unexpected publisher permissions');
  const headers={Authorization:'Bearer '+token,Accept:'application/vnd.github+json'};
  const list=await fetch('https://api.github.com/installation/repositories?per_page=100',{headers});
  if(!list.ok)throw Error('Repository scope audit failed');
  const installation=await list.json();
  if(installation.total_count!==1||installation.repositories?.length!==1||installation.repositories[0].full_name!==repo)throw Error('Unexpected installation repository scope');
  console.log('Publisher is limited to the plugin repository; short-lived access verified.');
  const settings=await fetch('https://api.github.com/repos/'+repo+'/immutable-releases',{headers});
  if(!settings.ok||!(await settings.json()).enabled)throw Error('Immutable release setting not verified');
  console.log('Immutable release setting verified.');
  // Strengthen the current official publisher in this disposable checkout:
  // enforce approval on the actual plan immediately before any draft write,
  // even if the immutable history changes between preflight and publication.
  stage='Install exact-plan guard in ephemeral copy';
  temp=join(work,'publish.mjs');
  let source=readFileSync('tools/desktop-plugins/publish.mjs','utf8');
  source=replaceOnce(source,"from '@ninoid/plugin-runtime/desktop-channel'","from './desktop-channel.ts'");
  const marker="  if (action === 'plan') return;";
  const guard=`  if (channel.tag !== process.env.EXPECTED_CHANNEL_TAG || (!already && (upload.length !== Number(process.env.EXPECTED_NEW_ARCHIVES) || upload.reduce((n, a) => n + a.artifact.size, 0) !== Number(process.env.EXPECTED_UPLOAD_BYTES)))) throw Error('Unapproved channel plan');\n  if (!Buffer.from(JSON.stringify(channel)).equals(Buffer.from(JSON.stringify(JSON.parse(await readFile(process.env.NINOID_REVIEW_FILE,'utf8')).channel)))) throw Error('Channel history changed after review');\n`;
  source=replaceOnce(source,marker,guard+marker);
  writeFileSync(temp,source,{flag:'wx',mode:0o600});
  const extra={GH_TOKEN:token,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1',EXPECTED_CHANNEL_TAG:tag,EXPECTED_NEW_ARCHIVES:String(count),EXPECTED_UPLOAD_BYTES:String(bytes),NINOID_REVIEW_FILE:reviewFile};
  stage='Official exact plan and immutable history verification';
  const planned=child([temp,'plan'],extra);
  if(!planned.split(/\r?\n/).some(l=>l.startsWith(tag+' new ')))throw Error('Exact plan receipt missing');
  console.log('Official exact channel plan verified: '+tag);
  if(approved){
    stage='Official signed publication and anonymous verification';
    const receipt=child([temp,'publish','--no-record'],{...extra,NINOID_PLUGIN_SIGNING_KEY:signingKey});
    if(!receipt.includes('Verified current stable release https://github.com/'+repo+'/releases/download/'+tag+'/'))throw Error('Official stable release receipt missing');
    console.log('Verified immutable current stable plugin channel: '+tag);
  } else console.log('Preflight only: no publication performed.');
} catch {
  console.error('Plugin publication failed at stage: '+stage);
  process.exitCode=1;
} finally {
  if(work)try{rmSync(work,{recursive:true,force:true})}catch{}
  if(token)try{await fetch('https://api.github.com/installation/token',{method:'DELETE',headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'}})}catch{}
}
