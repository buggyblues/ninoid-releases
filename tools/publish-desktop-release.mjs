// Use a short-lived, repository-scoped GitHub App token only for the final
// approved desktop publication. The official source publisher still owns
// artifact validation, draft asset readback and immutable finalization.
import {repo, tag, expectedManifest, notesHash, files, sums, sha, verifyPublished} from './desktop-release-readback.mjs';
import {readFileSync,statSync,readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const e=process.env;
const audience='https://github.com/login/oauth';
let token,stage='Exact approved publication configuration';
const api='https://api.github.com';
const requestHeaders=t=>({Authorization:'Bearer '+t,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'});
try {
  if(e.RELEASE_TAG!==tag||e.EXPECTED_MANIFEST!==expectedManifest||!e.ACTIONS_ID_TOKEN_REQUEST_URL||!e.ACTIONS_ID_TOKEN_REQUEST_TOKEN||!/^Iv[a-zA-Z0-9]+$/.test(e.PUBLISHER_CLIENT_ID||'')||!/^\d+$/.test(e.PUBLISHER_INSTALLATION_ID||''))throw Error('Invalid configuration');
  if(sha(readFileSync('approval/manifest.json'))!==expectedManifest)throw Error('Wrong manifest');
  if(sha(readFileSync('release-notes.md','utf8').trimEnd())!==notesHash)throw Error('Wrong notes');
  if(readFileSync('delivery/SHA256SUMS','utf8')!==sums)throw Error('Wrong approved checksums');
  if(files.length!==4||files.some(a=>statSync('delivery/'+a.name).size!==a.size))throw Error('Wrong approved installer inventory');
  const names=new Set([...files.map(f=>f.name),'SHA256SUMS']);
  const actual=readdirSync('delivery');
  if(names.size!==5||actual.length!==names.size||actual.some(n=>!names.has(n)))throw Error('Unexpected extra files');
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
  console.log('Verified immutable four-platform beta release:', await verifyPublished());
} catch {
  console.error('Desktop publication failed at stage: '+stage);
  process.exitCode=1;
} finally {
  if(token)try{const r=await fetch(api+'/installation/token',{method:'DELETE',headers:requestHeaders(token)});console.log('Scoped token revocation status:',r.status)}catch{console.error('Scoped token revocation unavailable; token is short lived')}
}
