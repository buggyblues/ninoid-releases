// Use a short-lived, repository-scoped GitHub App token only for the final
// approved desktop publication. The official source publisher still owns
// artifact validation, draft asset readback and immutable finalization.
import {createHash} from 'node:crypto';
import {readFileSync,statSync,readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const e=process.env;
const repo='buggyblues/ninoid-releases';
const audience='https://github.com/login/oauth';
const tag='v0.1.46-beta.20261229';
const expectedManifest='dd70a4c8a5df62ef37b103959bff6003f8d26358a63d87dbde30a0952ca00bd8';
const sha=b=>createHash('sha256').update(b).digest('hex');
const names=['Ninoid-0.1.46-darwin-arm64.dmg','Ninoid-0.1.46-darwin-x64.dmg','Ninoid-0.1.46-win32-x64-UNSIGNED.7z','Ninoid-0.1.46-linux-x64.tar.xz'];
const approvedHashes=['368a745bd1cb0f35d62d453ce5f287433d3e47735a759bf36a640c1832643a05','c244c7ecd7a555010150dd67a0dad628f5296400710b7aafa403e680c6f5217f','9c3d43c7ee3d84ca923d95925185c3a76370c57ee2f6820ab1cafd40f3efd277','98c011aac4327378428671dde0974baff2c06f7603f495ae2f37f9084526e8ba'];
const sizes=[130591057,142419055,125328504,122083604];
let token,stage='Exact approved publication configuration';
const api='https://api.github.com';
const requestHeaders=t=>({Authorization:'Bearer '+t,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'});
try {
  if(e.RELEASE_TAG!==tag||e.EXPECTED_MANIFEST!==expectedManifest||!e.ACTIONS_ID_TOKEN_REQUEST_URL||!e.ACTIONS_ID_TOKEN_REQUEST_TOKEN||!/^Iv[a-zA-Z0-9]+$/.test(e.PUBLISHER_CLIENT_ID||'')||!/^\d+$/.test(e.PUBLISHER_INSTALLATION_ID||''))throw Error('Invalid configuration');
  if(sha(readFileSync('approval/manifest.json'))!==expectedManifest)throw Error('Wrong manifest');
  if(sha(readFileSync('release-notes.md','utf8').trimEnd())!=='cd0f916202d0b06ac68fb014d9ef3999290f1f22d5490f33287d95177b8b4093')throw Error('Wrong notes');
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
  if(sha((release.body||'').trimEnd())!=='cd0f916202d0b06ac68fb014d9ef3999290f1f22d5490f33287d95177b8b4093')throw Error('Final release notes differ');
  console.log('Verified immutable four-platform beta release: https://github.com/'+repo+'/releases/tag/'+tag);
} catch {
  console.error('Desktop publication failed at stage: '+stage);
  process.exitCode=1;
} finally {
  if(token)try{const r=await fetch(api+'/installation/token',{method:'DELETE',headers:requestHeaders(token)});console.log('Scoped token revocation status:',r.status)}catch{console.error('Scoped token revocation unavailable; token is short lived')}
}
