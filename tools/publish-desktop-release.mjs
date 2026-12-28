// Use a short-lived, repository-scoped GitHub App token only for the final
// approved desktop publication. The official source publisher still owns
// artifact validation, draft asset readback and immutable finalization.
import {createHash} from 'node:crypto';
import {readFileSync,statSync,readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const e=process.env;
const repo='buggyblues/ninoid-releases';
const audience='https://github.com/login/oauth';
const tag='v0.1.45-beta.20261228';
const expectedManifest='ee5dabff2cda0f9aaaa21256ecacbc5bed62a6c1120e62d9652fb3537953f1d3';
const sha=b=>createHash('sha256').update(b).digest('hex');
const names=['Ninoid-0.1.45-darwin-arm64.dmg','Ninoid-0.1.45-darwin-x64.dmg','Ninoid-0.1.45-win32-x64-UNSIGNED.7z','Ninoid-0.1.45-linux-x64.tar.xz'];
const approvedHashes=['d81d9a260f276a56bdda808ca85a06828e68eef0923d8aa1fff48da0cb949d2a','193fda61d8866fe40dbe79c6f4ebb45e1cbf4029975cf709ef42c2e3afe3826a','bc9be5bd88a8f60067d31af01a8e6ac072232d4bbf23611fefd3500d8f14b702','2866de1cc1dc98d8c6deacd1b22b0b0e13a07b36f530be1701c0a5bee25dcebb'];
const sizes=[538974098,490479937,221083414,215187540];
let token,stage='Exact approved publication configuration';
const api='https://api.github.com';
const requestHeaders=t=>({Authorization:'Bearer '+t,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'});
try {
  if(e.RELEASE_TAG!==tag||e.EXPECTED_MANIFEST!==expectedManifest||!e.ACTIONS_ID_TOKEN_REQUEST_URL||!e.ACTIONS_ID_TOKEN_REQUEST_TOKEN||!/^Iv[a-zA-Z0-9]+$/.test(e.PUBLISHER_CLIENT_ID||'')||!/^\d+$/.test(e.PUBLISHER_INSTALLATION_ID||''))throw Error('Invalid configuration');
  if(sha(readFileSync('approval/manifest.json'))!==expectedManifest)throw Error('Wrong manifest');
  if(sha(readFileSync('release-notes.md','utf8').trimEnd())!=='6cece0bf76471de00fcf76711a1e85cdc320c8f7242f89ccb47a03565bb44331')throw Error('Wrong notes');
  const sums=readFileSync('delivery/SHA256SUMS','utf8');
  const entries=new Map(sums.trimEnd().split('\n').map(s=>{const m=/^([0-9a-f]{64})  ([A-Za-z0-9._-]+)$/.exec(s);if(!m)throw Error('Invalid checksum');return [m[2],m[1]]}));
  if(entries.size!==4||sums.trimEnd().split('\n').length!==4||names.some((n,i)=>entries.get(n)!==approvedHashes[i]||statSync('delivery/'+n).size!==sizes[i]))throw Error('Wrong approved installer inventory');
  entries.set('SHA256SUMS',sha(sums));
  if(readdirSync('delivery').length!==entries.size||readdirSync('delivery').some(n=>!entries.has(n)))throw Error('Unexpected extra files');
  stage='OIDC assertion';
  const oidc=new URL(e.ACTIONS_ID_TOKEN_REQUEST_URL);
  oidc.searchParams.set('audience',audience);
  const jr=await fetch(oidc,{headers:{Authorization:'Bearer '+e.ACTIONS_ID_TOKEN_REQUEST_TOKEN}});
  if(!jr.ok)throw Error('OIDC request failed');
  const jwt=(await jr.json()).value;
  if(typeof jwt!=='string'||jwt.split('.').length!==3)throw Error('No assertion');
  const c=JSON.parse(Buffer.from(jwt.split('.')[1],'base64url').toString('utf8'));
  const expected={iss:'https://token.actions.githubusercontent.com',repository:repo,repository_id:'1513739560',repository_owner_id:'215831023',ref:'refs/heads/main',workflow_ref:repo+'/.github/workflows/publish-desktop-release.yml@refs/heads/main',event_name:'workflow_dispatch',aud:audience,environment:'desktop-publish',environment_node_id:'EN_kwDOWjnVKM8AAAAHhUB0-A'};
  if(Object.entries(expected).some(([k,v])=>String(c[k])!==v)) {
    console.error('OIDC claim match:',JSON.stringify(Object.fromEntries(Object.entries(expected).map(([k,v])=>[k,String(c[k])===v]))));throw Error('Unexpected assertion scope');
  }
  stage='Scoped publisher installation exchange';
  const r=await fetch(api+'/app/installations/'+e.PUBLISHER_INSTALLATION_ID+'/access_tokens?client_id='+encodeURIComponent(e.PUBLISHER_CLIENT_ID),{method:'POST',headers:{...requestHeaders(jwt),'Content-Type':'application/json'},body:JSON.stringify({repositories:['ninoid-releases'],permissions:{contents:'write',administration:'read'}})});
  if(!r.ok){console.error('Publisher exchange HTTP status:',r.status);throw Error('Exchange failed')}
  const data=await r.json();token=data.token;
  if(typeof token!=='string'||!token||data.permissions?.contents!=='write'||data.permissions?.administration!=='read'||Object.keys(data.permissions).some(x=>!['contents','administration','metadata'].includes(x)))throw Error('Unexpected token permissions');
  console.log('::add-mask::'+token);
  const exp=Date.parse(data.expires_at)-Date.now();
  if(!Number.isFinite(exp)||exp<=0||exp>65*60*1000)throw Error('Unexpected token expiration');
  const headers=requestHeaders(token);
  stage='Repository scope audit';
  const list=await fetch(api+'/installation/repositories?per_page=100',{headers});
  if(!list.ok)throw Error('Scope audit failed');
  const installation=await list.json();
  if(installation.total_count!==1||installation.repositories?.length!==1||installation.repositories[0].full_name!==repo)throw Error('Unexpected repository scope');
  console.log('Publisher is limited to the desktop release repository; short-lived access verified.');
  const settings=await fetch(api+'/repos/'+repo+'/immutable-releases',{headers});
  if(!settings.ok||(await settings.json()).enabled!==true)throw Error('Immutable release setting not verified');
  console.log('Immutable release setting verified.');
  const existing=await fetch(api+'/repos/'+repo+'/releases/tags/'+tag,{headers});
  if(existing.status!==404)throw Error('Existing release or inaccessible tag; refusing to overwrite');
  stage='Official immutable publication';
  const env={};
  for(const k of ['PATH','HOME','USER','TMPDIR','TEMP','LANG','SSL_CERT_FILE','XDG_CONFIG_HOME','GH_CONFIG_DIR'])if(e[k])env[k]=e[k];
  const result=spawnSync('bash',['tools/desktop-release/publish.sh'],{env:{...env,GH_TOKEN:token,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1',GH_NO_UPDATE_NOTIFIER:'1',RELEASE_TAG:tag,EXPECTED_MANIFEST:expectedManifest},stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:23*60*1000,maxBuffer:10*1024*1024});
  if(result.status!==0)throw Error('Official publication command failed');
  stage='Final public release readback';
  const published=await fetch(api+'/repos/'+repo+'/releases/tags/'+tag,{headers});
  if(!published.ok)throw Error('Published release unavailable');
  const release=await published.json();
  if(release.immutable!==true||release.draft!==false||release.prerelease!==true||release.tag_name!==tag||!Array.isArray(release.assets)||release.assets.length!==entries.size||new Set(release.assets.map(a=>a.name)).size!==entries.size)throw Error('Unexpected final release metadata');
  for(const a of release.assets)if(!entries.has(a.name)||a.digest!=='sha256:'+entries.get(a.name)||a.size!==statSync('delivery/'+a.name).size||a.state!=='uploaded')throw Error('Final asset verification failed');
  if(sha((release.body||'').trimEnd())!=='6cece0bf76471de00fcf76711a1e85cdc320c8f7242f89ccb47a03565bb44331')throw Error('Final release notes differ');
  console.log('Verified immutable four-platform beta release: https://github.com/'+repo+'/releases/tag/'+tag);
} catch {
  console.error('Desktop publication failed at stage: '+stage);
  process.exitCode=1;
} finally {
  if(token)try{const r=await fetch(api+'/installation/token',{method:'DELETE',headers:requestHeaders(token)});console.log('Scoped token revocation status:',r.status)}catch{console.error('Scoped token revocation unavailable; token is short lived')}
}
