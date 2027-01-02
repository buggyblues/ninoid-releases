import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { approvedFreeze, resolveApprovedRelease, sha256, validateIdentity, verifyChannelLock, verifyPluginPlan, verifyPluginPublicationContent } from './release-freeze.mjs';

const ref='refs/heads/release/9.8.7-20270102';
const sha='a'.repeat(40), digest=sha256(sha);
const record={ref,sourceSha256:digest,version:'9.8.7',modes:['candidate','plugin-publish']};
const registry={schema:1,freezes:[record]};
test('exact ref and digest must be independently approved for the requested mode',()=>{
  assert.equal(approvedFreeze(ref,digest,'candidate',registry),record);
  assert.throws(()=>approvedFreeze(ref,digest,'desktop-publish',registry));
  assert.throws(()=>approvedFreeze(ref,digest,'candidate',{schema:1,freezes:[]}));
  assert.throws(()=>approvedFreeze(ref,digest,'candidate',{schema:1,freezes:[record,record]}));
  assert.throws(()=>approvedFreeze(ref,sha256('b'.repeat(40)),'candidate',registry));
  assert.throws(()=>approvedFreeze(ref,digest,'candidate',{schema:1,freezes:[{...record,version:'9.9.9'}]}));
});
test('reject main, tags, arbitrary branches, injection and raw SHA',()=>{
  for(const invalid of ['refs/heads/main','refs/tags/v9.8.7','refs/heads/bugfix/test','release/9.8.7-20270102','refs/heads/release/*',ref+'\n',ref+';echo yes','refs/heads/release/9.8.7-20270231']) assert.throws(()=>validateIdentity(invalid,digest));
  assert.throws(()=>validateIdentity(ref,sha));
  assert.throws(()=>validateIdentity(ref,digest+'\n'));
  assert.equal(validateIdentity(ref+'-rc2',digest),'9.8.7');
});
test('only an exact single ref at its approved commit resolves',()=>{
  assert.equal(resolveApprovedRelease(sha+'\t'+ref,ref,digest),sha);
  for(const value of ['',sha+'\trefs/heads/main','b'.repeat(40)+'\t'+ref,sha+'\t'+ref+'\n'+sha+'\t'+ref]) assert.throws(()=>resolveApprovedRelease(value,ref,digest));
});
test('signed channel and publication inventory retain exact gates',()=>{
  const payload={tag:'plugins-9.8.7-1234567890abcdef',assets:[{}],sequence:20};
  const lock=Buffer.from(JSON.stringify({...payload,signature:'synthetic'}));
  const a={...record,channel:{tag:payload.tag,sequence:20,archiveCount:1,lockSha256:sha256(lock),canonicalSha256:sha256('ninoid.plugin-catalog.v1\n'+JSON.stringify(payload))},pluginPublication:{tag:payload.tag,newArchives:1,uploadBytes:10,sequence:20,archiveCount:1,canonicalSha256:sha256('ninoid.plugin-catalog.v1\n'+JSON.stringify(payload)),noticesSha256:sha256('notice')}};
  verifyChannelLock(a,lock);
  assert.throws(()=>verifyChannelLock(a,Buffer.concat([lock,Buffer.from(' ')])));
  assert.throws(()=>verifyChannelLock({...a,channel:{...a.channel,sequence:21}},lock));
  verifyPluginPlan(a,payload.tag,'1','10');
  const canonical=Buffer.from('ninoid.plugin-catalog.v1\n'+JSON.stringify(payload));
  verifyPluginPublicationContent(a,payload,canonical,Buffer.from('notice'));
  assert.throws(()=>verifyPluginPublicationContent(a,payload,Buffer.from('wrong'),Buffer.from('notice')));
  assert.throws(()=>verifyPluginPublicationContent(a,payload,canonical,Buffer.from('wrong notice')));
  assert.throws(()=>verifyPluginPublicationContent(a,{...payload,sequence:21},canonical,Buffer.from('notice')));
  assert.throws(()=>verifyPluginPlan({...a,pluginPublication:{...a.pluginPublication,canonicalSha256:''}},payload.tag,'1','10'));
  assert.throws(()=>verifyPluginPlan(a,payload.tag,'1','11'));
  assert.throws(()=>verifyPluginPlan(a,payload.tag,'01','10'));
  assert.throws(()=>verifyPluginPlan(record,payload.tag,'1','10'));
});
test('real shallow Git checkout through source entry point: main moves, release stays; changed release fails',()=>{
  const tmp=mkdtempSync(join(tmpdir(),'ninoid-freeze-test-'));
  const work=join(tmp,'repo'), bin=join(tmp,'bin'), controller=join(tmp,'controller');
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  try {
    mkdirSync(work); mkdirSync(bin); mkdirSync(controller);
    git(work,'init','-b','main');
    git(work,'config','user.name','Fixture');git(work,'config','user.email','fixture@example.invalid');
    writeFileSync(join(work,'proof.txt'),'frozen\n');git(work,'add','.');git(work,'commit','-m','Frozen fixture');
    const frozen=git(work,'rev-parse','HEAD'), hash=sha256(frozen);
    git(work,'branch',ref.slice('refs/heads/'.length));
    writeFileSync(join(work,'proof.txt'),'main advanced\n');git(work,'commit','-am','Development advanced');
    for(const f of ['fetch-source.mjs','release-freeze.mjs']) copyFileSync(fileURLToPath(new URL(f,import.meta.url)),join(controller,f));
    writeFileSync(join(controller,'release-freezes.json'),JSON.stringify({schema:1,freezes:[{...record,sourceSha256:hash}]}));
    // Mock only the external authorization exchange in this offline fixture.
    // Git remains real; rewrite only the exact fixed remote to a local file URL.
    const gitPath=execFileSync('which',['git'],{encoding:'utf8'}).trim();
    writeFileSync(join(bin,'git'),`#!/usr/bin/env bash
set -euo pipefail
args=()
for a in "$@"; do
 if [[ "$a" == "https://github.com/buggyblues/ninoid.git" ]]; then args+=("file://$FIXTURE_REPO"); else args+=("$a"); fi
done
if [[ "${'$'}{1:-}" == fetch && "${'$'}{FIXTURE_MOVE_DURING_FETCH:-}" == yes ]]; then
  "${gitPath}" "${'$'}{args[@]}"
  "${gitPath}" -C "$FIXTURE_REPO" branch -f "${ref.slice('refs/heads/'.length)}" main
  exit 0
fi
exec "${gitPath}" "${'${args[@]}'}"
`,{mode:0o700});
    writeFileSync(join(tmp,'mock.mjs'),`
globalThis.fetch=async (value,opts={})=>{
 const url=new URL(value);
 if(url.host==='oidc.fixture.invalid') return new Response(JSON.stringify({value:'fixture-assertion'}));
 if(url.host==='api.github.com'&&url.pathname.endsWith('/access_tokens')&&opts.method==='POST'){
   const b=JSON.parse(opts.body);
   if(b.repositories.join()!=='ninoid'||b.permissions.contents!=='read')throw Error('Unexpected source scope');
   return new Response(JSON.stringify({token:'fixture-token',permissions:{contents:'read'}}));
 }
 if(url.host==='api.github.com'&&url.pathname==='/installation/token'&&opts.method==='DELETE') return new Response(null,{status:204});
 throw Error('Unexpected network request');
};`);
    const env={...process.env,PATH:bin+':'+process.env.PATH,FIXTURE_REPO:work,NINOID_RELEASE_REF:ref,NINOID_RELEASE_SHA256:hash,ACTIONS_ID_TOKEN_REQUEST_URL:'https://oidc.fixture.invalid/',ACTIONS_ID_TOKEN_REQUEST_TOKEN:'fixture',GITHUB_ACTIONS:'false'};
    const run=(mode='candidate',more={})=>spawnSync(process.execPath,['--import',join(tmp,'mock.mjs'),join(controller,'fetch-source.mjs'),'--release-only',mode],{cwd:controller,env:{...env,...more},encoding:'utf8'});
    let result=run();assert.equal(result.status,0,result.stderr);
    const checkout=join(controller,'source');
    assert.equal(git(checkout,'rev-parse','HEAD'),frozen);
    assert.equal(git(checkout,'rev-list','--count','HEAD'),'1');
    assert.equal(readFileSync(join(checkout,'proof.txt'),'utf8'),'frozen\n');
    assert.ok(!result.stdout.includes(frozen));
    rmSync(checkout,{recursive:true,force:true});
    result=run('desktop-publish');assert.notEqual(result.status,0);assert.match(result.stderr,/Release freeze not approved/);
    result=run('candidate',{FIXTURE_MOVE_DURING_FETCH:'yes'});assert.notEqual(result.status,0);assert.match(result.stderr,/release reference recheck/);
    rmSync(checkout,{recursive:true,force:true});
    git(work,'branch','-f',ref.slice('refs/heads/'.length),'main');
    result=run();assert.notEqual(result.status,0);assert.match(result.stderr,/approved release reference identity/);
  } finally {rmSync(tmp,{recursive:true,force:true});}
});
