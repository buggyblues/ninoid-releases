// Isolated catalog regeneration. No source writes to remote, no publication.
import { createCipheriv, createHash, publicEncrypt, randomBytes, constants } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, lstatSync, writeFileSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
const publicKey = "-----BEGIN PUBLIC KEY-----\nMIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA0CboSrdSU7nGns2mNcPI\nworvYVDvJfrx7X1y+IhtGVfN2lszQoMD+Lp/6SPvex+JngftfP2OiQfcuiM64v6M\nMSYrMC+n9G3Gk/nMuqMX9Z2+XGADVXk5nE7zL5dAYozNPzyzrqOLGEbMQoSnOsGl\nevUp+0Aj0HRuUNSloU/OlHKL8zos00p+GGr2CCPvWOpQET9YyetZSLSdeZQi9/sa\nafY2p37l5JpAL851UF3GZdhVsAtwqRnwyAlN9UPiUumdt9vYc5VzClmD4ryEejZw\n4D2ltf5TbXEbItYWCngAb509haLigTL757fS5boZRFqEcOHobUILShIRR3klFea6\ndbs2ClsjjSkpZPcIMtDtnnCg6x4TXyQp2buDf1fX6BhLFn+RDqt2yLX5IAdtFL2v\njwm9wRNVg1Mr6NADb5SBnBX0mV2XecojjrDqlxoiz3NgJXg03LHo5UiG2OI56xim\njDlOc2oxLNTbX7P8sspUKsrT/mMBiNuZwzcEZ66jtEnLAgMBAAE=\n-----END PUBLIC KEY-----";
const output=process.argv[2]; if(!output) throw Error('Missing encrypted output');
const cwd=process.cwd(), git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:32*1024*1024}).trimEnd();
const source=git('rev-parse','HEAD');
if(createHash('sha256').update(source).digest('hex')!==process.env.NINOID_REGEN_SOURCE_HASH)throw Error('Regeneration snapshot not approved');
if (git('status','--porcelain')) throw Error('Expected fresh clean isolated checkout');
const env={...process.env, ACTIONS_ID_TOKEN_REQUEST_TOKEN:'', ACTIONS_ID_TOKEN_REQUEST_URL:'', GIT_TERMINAL_PROMPT:'0'};
const log=join(process.env.RUNNER_TEMP,'ninoid-regeneration.log');
const digest=b=>createHash('sha256').update(b).digest('hex');
function run(args) {
  const p=spawnSync('pnpm',args,{cwd,env,encoding:'utf8',maxBuffer:16*1024*1024});
  const s=(p.stdout||'')+'\n'+(p.stderr||'');
  writeFileSync(log,s,{mode:0o600});
  if(p.error) throw p.error;
  return {ok:p.status===0,s};
}
// Review only: preserve every existing delivery category; propose on-demand for the exact six new optional plugins.
const desktopPolicyPath='distribution/presets/desktop-core.json';
const policyBefore=readFileSync(desktopPolicyPath,'utf8');
const policyData=JSON.parse(policyBefore);
const locked=JSON.parse(readFileSync('distribution/catalog/releases.lock.json','utf8')).releases;
const expectedNew=['ninoid.atelier','ninoid.douyin','ninoid.ppt','ninoid.tiktok','ninoid.wechat-channels','ninoid.x'];
const strategies=[...policyData.bundled,...policyData.preload,...policyData.onDemand];
const lockedIds=locked.map(p=>p.id);
const missing=lockedIds.filter(id=>!strategies.includes(id)).sort();
if(new Set(strategies).size!==strategies.length||new Set(lockedIds).size!==lockedIds.length||strategies.some(id=>!lockedIds.includes(id))||JSON.stringify(missing)!==JSON.stringify(expectedNew))throw Error('Unexpected desktop delivery catalog; inspect before policy changes');
const last=JSON.stringify(policyData.onDemand.at(-1));
const marker='    '+last+'\n  ]';
if(policyBefore.split(marker).length!==2)throw Error('Unexpected existing on-demand policy formatting');
const policyAfter=policyBefore.replace(marker,'    '+last+',\n'+expectedNew.map(id=>'    '+JSON.stringify(id)).join(',\n')+'\n  ]');
policyData.onDemand.push(...expectedNew);
if(JSON.stringify(JSON.parse(policyAfter))!==JSON.stringify(policyData))throw Error('Policy change beyond exact new on-demand entries');
writeFileSync(desktopPolicyPath,policyAfter);
const manifests=new Map();
for(const d of readdirSync('plugins',{withFileTypes:true})){
  if(!d.isDirectory()||!/^[-a-z0-9]+$/.test(d.name))continue;
  const path='plugins/'+d.name+'/plugin.json';
  try {const data=JSON.parse(readFileSync(path,'utf8'));if(manifests.has(data.id))throw Error('Duplicate manifest id');manifests.set(data.id,{owner:d.name,path});}catch(e){if(e.code!=='ENOENT')throw e;}
}
function syncCompanionVersion(owner,manifest,next){
  const id=manifest.id, old=manifest.version;
  let path, before, after;
  if(id==='ninoid.blender'&&owner==='blender'){
    path='plugins/blender/native/blender_manifest.toml';
    before=readFileSync(path,'utf8');
    const line='version = "'+old+'"';
    if(before.split(line).length!==2)throw Error('Blender companion version not unique');
    after=before.replace(line,'version = "'+next+'"');
  } else if(id==='ninoid.photoshop'&&owner==='photoshop'){
    path='plugins/photoshop/native/manifest.json';
    before=readFileSync(path,'utf8');
    const v=JSON.parse(before);if(v.version!==old)throw Error('Photoshop companion version does not match');
    const pattern=new RegExp('"version"\\s*:\\s*"'+old.replaceAll('.','\\.')+'"','g');
    const matches=[...before.matchAll(pattern)];if(matches.length!==1)throw Error('Photoshop companion version not unique');
    after=before.replace(pattern,m=>m.replace('"'+old+'"','"'+next+'"'));
    v.version=next;if(JSON.stringify(v)!==JSON.stringify(JSON.parse(after)))throw Error('Photoshop companion non-version changes');
  } else return;
  if(after===before)throw Error('Companion version update has no effect');
  writeFileSync(path,after);
}
let r=run(['plugin:pack']);const bumped=new Set();
for(let i=0;!r.ok&&i<4;i++){
  const m=r.s.match(/Immutable plugin versions changed\. Increase their release versions: ((?:[a-z0-9][a-z0-9.-]*@\d+\.\d+\.\d+)(?:, [a-z0-9][a-z0-9.-]*@\d+\.\d+\.\d+)*)\s*(?:\r?\n|$)/);
  if(!m)throw Error('Catalog generation failed; inspect encrypted diagnostic');
  const owners=[];
  for(const name of m[1].split(', ')){
    const [id,version]=name.split('@'), f=manifests.get(id);
    if(!f||bumped.has(id))throw Error('Unsupported or repeated immutable plugin version conflict');
    const current=JSON.parse(readFileSync(f.path,'utf8'));
    if(current.version!==version||!locked.some(p=>p.id===id&&p.version===version))throw Error('Unexpected plugin version conflict');
    syncCompanionVersion(f.owner,current,version.replace(/\d+$/,n=>String(Number(n)+1)));
    bumped.add(id);owners.push(f.owner);
  }
  r=run(['plugin:pack','--patch',owners.join(',')]);
}
if(!r.ok)throw Error('Catalog generation did not converge');
const check=run(['plugin:check']);if(!check.ok)throw Error('Generated source catalog failed strict verification');
const policy=run(['desktop:plugins','check']);if(!policy.ok)throw Error('Desktop plugin distribution policy failed');
const changes=git('diff','--name-only','-z','HEAD').split('\0').filter(Boolean);
const untracked=git('ls-files','--others','--exclude-standard','-z').split('\0').filter(Boolean);
const allowed=p=>/^plugins\/[a-z0-9-]+\/package\.json$/.test(p)||/^packages\/i18n\/locales\/(en|ja|ko|zh-CN|zh-TW)\/(official-plugins|official-examples|workbench-views)\.json$/.test(p)||p==='distribution/presets/desktop-core.json'||['plugins/blender/native/blender_manifest.toml','plugins/photoshop/native/manifest.json'].includes(p)||p==='distribution/catalog/releases.lock.json'||/^distribution\/catalog\/[a-z0-9-]+\.json$/.test(p)||/^plugins\/[a-z0-9-]+\/plugin\.json$/.test(p)||/^plugins\/[a-z0-9-]+\/server\/http-contracts\.json$/.test(p)||['plugins/process-replay/src/player.html','apps/studio/public/replay.html'].includes(p);
const files=[];
const reviewedPaths=[...new Set([...changes,...untracked])].sort();
const unexpected=reviewedPaths.filter(path=>!allowed(path));
if(unexpected.length)throw Error('Unexpected generated paths: '+unexpected.join(', '));
for(const path of reviewedPaths){
  if(!allowed(path))throw Error('Unexpected generated path: '+path);
  const stat=lstatSync(path);if(!stat.isFile()||stat.isSymbolicLink())throw Error('Unsafe generated file');
  const bytes=readFileSync(path); if(bytes.length>24*1024*1024)throw Error('Generated file exceeds review limit');
  let original=null;try{original=git('rev-parse','HEAD:'+path)}catch{}
  if(path.endsWith('/plugin.json')){
    if(!original)throw Error('Unexpected new plugin manifest');
    const old=JSON.parse(execFileSync('git',['show','HEAD:'+path],{encoding:'utf8'}));const actual=JSON.parse(bytes.toString('utf8'));
    const prior=old.version; old.version=actual.version;
    if(!bumped.has(old.id)||String(prior).replace(/\d+$/,n=>String(Number(n)+1))!==actual.version||JSON.stringify(old)!==JSON.stringify(actual))throw Error('Manifest changed beyond a required patch version');
  }
  if(/^plugins\/[a-z0-9-]+\/package\.json$/.test(path)){
    if(!original)throw Error('Unexpected new workspace package');
    const old=JSON.parse(execFileSync('git',['show','HEAD:'+path],{encoding:'utf8'}));
    const actual=JSON.parse(bytes.toString('utf8'));
    const plugin=JSON.parse(readFileSync(path.replace(/package\.json$/,'plugin.json'),'utf8'));
    const prior=old.version;old.version=actual.version;
    if(!old.ninoid?.workbench||!bumped.has(plugin.id)||actual.version!==plugin.version||String(prior).replace(/\d+$/,n=>String(Number(n)+1))!==actual.version||JSON.stringify(old)!==JSON.stringify(actual))throw Error('Workspace package changed beyond the required version');
  }
  files.push({path,original,sha256:digest(bytes),bytes:bytes.length,content:bytes.toString('base64')});
}
if(!files.length)throw Error('Catalog generation produced no changes');
const raw=Buffer.from(JSON.stringify({format:'ninoid-catalog-review-v1',source,checks:['plugin:check','desktop:plugins check'],bumped:[...bumped].sort(),files}),'utf8');
if(raw.length>64*1024*1024)throw Error('Generated review envelope too large');
const key=randomBytes(32),nonce=randomBytes(12),wrapped=publicEncrypt({key:publicKey,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING},key);
const len=Buffer.alloc(2);len.writeUInt16BE(wrapped.length);const header=Buffer.concat([Buffer.from('NCR1'),len,wrapped,nonce]);
const cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(header);const ciphertext=Buffer.concat([cipher.update(raw),cipher.final()]);
mkdirSync(dirname(output),{recursive:true});writeFileSync(output,Buffer.concat([header,cipher.getAuthTag(),ciphertext]),{mode:0o600});
console.log('Encrypted generated catalog review created; strict checks passed; files='+files.length+'; version patches='+bumped.size);
