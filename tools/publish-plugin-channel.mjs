// Run from the exact, private, isolated source snapshot after strict checks.
// Only this final trusted step receives the publisher signing key and mints
// the separate, short-lived GitHub App installation token.
import {spawnSync} from 'node:child_process';
import {createPrivateKey,createPublicKey} from 'node:crypto';
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {resolve} from 'node:path';
const repo='buggyblues/ninoid-plugins';
const expectedKey='MCowBQYDK2VwAyEAOSZmEUdhpGpV5/LLhbiQvDAzlYPwt7sSqZExxLMSJ5w=';
const e=process.env;
let token, temp, stage='Configuration';
const safeEnv={};
for(const k of ['PATH','HOME','USER','TMPDIR','TEMP','LANG','SSL_CERT_FILE','XDG_CONFIG_HOME','GH_CONFIG_DIR'])if(e[k])safeEnv[k]=e[k];
const tag=e.EXPECTED_CHANNEL_TAG;
const count=Number(e.EXPECTED_NEW_ARCHIVES),bytes=Number(e.EXPECTED_UPLOAD_BYTES);
const approved=e.PUBLISH_APPROVED==='true';
function child(args,extra={}) {
  const r=spawnSync(process.execPath,args,{env:{...safeEnv,...extra},encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:25*60*1000,maxBuffer:32*1024*1024});
  if(r.status!==0)throw Error('Publication command failed');
  return r.stdout;
}
try {
  if(!e.NINOID_PLUGIN_SIGNING_KEY||!e.ACTIONS_ID_TOKEN_REQUEST_TOKEN||!e.ACTIONS_ID_TOKEN_REQUEST_URL||!/^Iv[a-zA-Z0-9]+$/.test(e.PUBLISHER_CLIENT_ID||'')||!/^\d+$/.test(e.PUBLISHER_INSTALLATION_ID||'')||!tag||!Number.isSafeInteger(count)||!Number.isSafeInteger(bytes)||!['true','false'].includes(e.PUBLISH_APPROVED))throw Error('Invalid configuration');
  const signingKey=e.NINOID_PLUGIN_SIGNING_KEY;
  const k=createPrivateKey(signingKey);
  if(k.asymmetricKeyType!=='ed25519'||createPublicKey(k).export({format:'der',type:'spki'}).toString('base64')!==expectedKey)throw Error('Unexpected signing key');
  console.log('Existing pinned Ed25519 publisher key verified.');
  stage='OIDC request';
  const oidc=new URL(e.ACTIONS_ID_TOKEN_REQUEST_URL);
  oidc.searchParams.set('audience','https://github.com/login/oauth');
  const jwtResponse=await fetch(oidc,{headers:{Authorization:'Bearer '+e.ACTIONS_ID_TOKEN_REQUEST_TOKEN}});
  if(!jwtResponse.ok)throw Error('OIDC request failed');
  const jwt=(await jwtResponse.json()).value;
  if(!jwt)throw Error('Missing OIDC assertion');
  stage='Scoped publisher installation exchange';
  const response=await fetch('https://api.github.com/app/installations/'+e.PUBLISHER_INSTALLATION_ID+'/access_tokens?client_id='+e.PUBLISHER_CLIENT_ID,{method:'POST',headers:{Authorization:'Bearer '+jwt,Accept:'application/vnd.github+json','Content-Type':'application/json'},body:JSON.stringify({repositories:['ninoid-plugins'],permissions:{contents:'write',administration:'read'}})});
  if(!response.ok)throw Error('Publisher exchange failed');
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
  const original=resolve('tools/desktop-plugins/publish.mjs');
  temp=resolve('tools/desktop-plugins/dot-approved-publish.mjs');
  const source=readFileSync(original,'utf8');
  const marker="  if (action === 'plan') return;";
  if(source.split(marker).length!==2||!source.includes("const { channel, already, upload }"))throw Error('Official publisher shape changed');
  const guard=`  if (channel.tag !== process.env.EXPECTED_CHANNEL_TAG || (!already && (upload.length !== Number(process.env.EXPECTED_NEW_ARCHIVES) || upload.reduce((n, a) => n + a.artifact.size, 0) !== Number(process.env.EXPECTED_UPLOAD_BYTES)))) throw Error('Unapproved channel plan');\n`;
  writeFileSync(temp,source.replace(marker,guard+marker),{flag:'wx',mode:0o600});
  const extra={GH_TOKEN:token,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1',EXPECTED_CHANNEL_TAG:tag,EXPECTED_NEW_ARCHIVES:String(count),EXPECTED_UPLOAD_BYTES:String(bytes)};
  stage='Official exact plan and immutable history verification';
  const plan=child([temp,'plan'],extra);
  if(!plan.split(/\r?\n/).some(l=>l.startsWith(tag+' new ')))throw Error('Exact plan receipt missing');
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
  if(temp)try{unlinkSync(temp)}catch{}
  if(token)try{await fetch('https://api.github.com/installation/token',{method:'DELETE',headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'}})}catch{}
}
