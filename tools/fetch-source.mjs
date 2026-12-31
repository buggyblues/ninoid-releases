import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

// The release controller does not contain or expose the product's Git history.
const repository = 'buggyblues/ninoid';
const clientId = 'Iv23lirqu8QZZklcljd1';
const installationId = '197907455';
let sha = process.env.NINOID_SOURCE_SHA || '';
const windowsDiagnostic = process.argv.includes('--windows-startup-diagnostic');
const mainOnly = process.argv.includes('--main-only');
const nativeRepair = process.argv.includes('--native-repair-051');
const footerReview = process.argv.includes('--footer-review-051');
const hashArg = process.argv.indexOf('--approved-main-hash');
const approvedMainHash = hashArg < 0 ? '' : process.argv[hashArg + 1];
const hash = value => createHash('sha256').update(value).digest('hex');
if (windowsDiagnostic && (process.argv.includes('--main-only') || hash(sha) !== '51e65111ff9285ce3d6b0936a696b7d98f6281b6b859c5c194b5354413b6b141')) {console.error('Invalid isolated Windows diagnostic mode');process.exit(1);}
if (hashArg >= 0 && (!mainOnly || windowsDiagnostic || !/^[a-f0-9]{64}$/.test(approvedMainHash || '') || process.argv.lastIndexOf('--approved-main-hash') !== hashArg)) { console.error('Invalid approved main hash mode'); process.exit(1); }
if (nativeRepair && (mainOnly || windowsDiagnostic || hashArg >= 0 || process.argv.length !== 3)) { console.error('Invalid isolated native repair mode'); process.exit(1); }
if (footerReview && (mainOnly || windowsDiagnostic || nativeRepair || hashArg >= 0 || process.argv.length !== 3)) { console.error('Invalid isolated footer review mode'); process.exit(1); }
const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
if ((!approvedMainHash && !nativeRepair && !footerReview && !/^[a-f0-9]{40}$/.test(sha)) || !requestUrl || !requestToken || existsSync('source')) {
  console.error('Missing approved source configuration'); process.exit(1);
}
let token;
let stage = "OIDC request";
try {
  const oidcUrl = new URL(requestUrl);
  oidcUrl.searchParams.set('audience','https://github.com/login/oauth');
  const oidc = await fetch(oidcUrl,{headers:{Authorization:'Bearer '+requestToken}});
  if(!oidc.ok) { console.error('OIDC HTTP status:',oidc.status); throw Error('OIDC request failed'); }
  const jwt = (await oidc.json()).value;
  if(!jwt) throw Error('OIDC token missing');
  stage = 'installation-token exchange';
  const response = await fetch('https://api.github.com/app/installations/'+installationId+'/access_tokens?client_id='+clientId,{
    method:'POST',headers:{Authorization:'Bearer '+jwt,Accept:'application/vnd.github+json','Content-Type':'application/json'},
    body:JSON.stringify({repositories:['ninoid'],permissions:{contents:'read'}})
  });
  if(!response.ok) { console.error('Installation token HTTP status:',response.status); throw Error('App authorization failed'); }
  const data = await response.json();
  token=data.token;
  stage = 'read-only token scope';
  if(!token || data.permissions?.contents!=='read') throw Error('Invalid source scope');
  console.log('Federated read-only installation token verified.');
  stage = 'source directory initialization';
  const cwd=resolve('source'); mkdirSync(cwd);
  const quiet=(args,env={})=>{
    const p=spawnSync('git',args,{cwd,env:{...process.env,ACTIONS_ID_TOKEN_REQUEST_TOKEN:'',ACTIONS_ID_TOKEN_REQUEST_URL:'',GIT_TERMINAL_PROMPT:'0',...env},stdio:['ignore','pipe','pipe'],encoding:'utf8'});
    if(p.status!==0) throw Error('Source checkout failed');
    return p.stdout.trim();
  };
  quiet(['init','--quiet']);
  const auth={GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'http.https://github.com/.extraheader',GIT_CONFIG_VALUE_0:'Authorization: basic '+Buffer.from('x-access-token:'+token).toString('base64')};
  if(windowsDiagnostic){
    stage = 'approved Windows diagnostic identity';
    const actual=quiet(['ls-remote','https://github.com/'+repository+'.git','refs/heads/dot/windows-startup-diagnostic-20261228'],auth).split(/\s+/)[0];
    if(!/^[a-f0-9]{40}$/.test(actual) || hash(actual)!=='cd5f45c410f839772beabfd110e8977036bba9d7c1044afc88277f710db85d0d') throw Error('Diagnostic branch changed');
    sha=actual;
  }
  if(nativeRepair){
    stage = 'approved isolated native repair identity';
    const actual=quiet(['ls-remote','https://github.com/'+repository+'.git','refs/heads/dot/desktop-blank-template-p0-20261231'],auth).split(/\s+/)[0];
    if(!/^[a-f0-9]{40}$/.test(actual) || hash(actual)!=='0f86e2058a29b5dc5ede096cc639de0564235930bcd85f25bc9adbb4bc4819a0') throw Error('Native repair branch changed');
    sha=actual;
  }
  if(footerReview){
    stage = 'approved isolated footer review identity';
    const actual=quiet(['ls-remote','https://github.com/'+repository+'.git','refs/heads/dot/desktop-layout-current-20261231'],auth).split(/\s+/)[0];
    if(!/^[a-f0-9]{40}$/.test(actual) || hash(actual)!=='4cc6d63578b8ab13c184548508cabb58a3e0a3ce704722925b89d738b6a2e5ac45') throw Error('Footer review branch changed');
    sha=actual;
  }
  if(mainOnly){
    stage = 'approved main identity';
    const main=quiet(['ls-remote','https://github.com/'+repository+'.git','refs/heads/main'],auth).split(/\s+/)[0];
    if(approvedMainHash) {
      if(!/^[a-f0-9]{40}$/.test(main) || hash(main)!==approvedMainHash) throw Error('Approved main snapshot changed');
      sha=main;
    } else if(main!==sha) throw Error('Approved main snapshot changed');
  }
  stage = 'shallow source fetch';
  quiet(['fetch','--quiet','--no-tags','--depth=1','https://github.com/'+repository+'.git',sha],auth);
  stage = 'detached checkout';
  quiet(['checkout','--quiet','--detach','FETCH_HEAD'],{GIT_LFS_SKIP_SMUDGE:'1'});
  stage = 'large-file scope verification';
  const largeFiles=quiet(['lfs','ls-files','--name-only']).split('\n').filter(Boolean);
  if(largeFiles.some(path=>!path.startsWith('packages/brand/source/'))) throw Error('Non-brand LFS payload requires separate approval');
  console.log('Source-only brand LFS assets excluded from checkout.');
  stage = 'exact snapshot verification';
  if(quiet(['rev-parse','HEAD'])!==sha || quiet(['rev-list','--count','HEAD'])!=='1') throw Error('Source identity mismatch');
  console.log('Approved shallow source checkout verified.');
} catch {
  console.error('Private source stage failed:',stage); process.exitCode=1;
} finally {
  if(token) await fetch('https://api.github.com/installation/token',{method:'DELETE',headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'}}).catch(()=>{});
}
