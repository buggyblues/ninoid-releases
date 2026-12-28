// Prepare delivery from the original, fully revalidated candidate manifest.
// An explicit release approval may permit only an honestly labeled unsigned
// Windows native-P0 package. All other platforms keep the normal gates.
import fs from 'node:fs';
const {EXPECTED_SOURCE,RELEASE_TAG,RELEASE_NOTES,ALLOW_UNSIGNED_WINDOWS='false'}=process.env;
if(!['true','false'].includes(ALLOW_UNSIGNED_WINDOWS))throw Error('Invalid unsigned Windows policy');
const allowUnsigned=ALLOW_UNSIGNED_WINDOWS==='true';
const m=JSON.parse(fs.readFileSync('approval/manifest.json','utf8'));
if(m.source!==EXPECTED_SOURCE||!/^\d+\.\d+\.\d+$/.test(m.version)||!(RELEASE_TAG==='v'+m.version||RELEASE_TAG.startsWith('v'+m.version+'-')))throw Error('Tag or source does not match the approved manifest');
const policies=new Map([
 ['darwin-arm64',['candidate-mac-arm64','dmg','notarized-native-p0']],
 ['darwin-x64',['candidate-mac-x64','dmg','notarized-native-p0']],
 ['win32-x64',['candidate-win32-x64','7z','authenticode-native-p0']],
 ['linux-x64',['candidate-linux-x64','tar.xz','native-p0']]
]);
const notes=RELEASE_NOTES.trim();
if(!notes||/[\u3400-\u9fff]/u.test(notes)||!/^## /m.test(notes))throw Error('English product release notes with section headings are required');
if(allowUnsigned&&!/Windows x64 \(Unsigned\)/.test(notes))throw Error('The exact approved notes must label Windows x64 (Unsigned)');
if(!Array.isArray(m.assets)||m.assets.length!==4||m.publishable!==!allowUnsigned)throw Error('Unexpected original manifest readiness');
const delivery=[];
for(const a of m.assets){
 const p=policies.get(a.platform);
 if(!p||a.folder!==p[0]||a.asset!==`Ninoid-${m.version}-${a.platform}.${p[1]}`||!/^[a-f0-9]{64}$/.test(a.sha256))throw Error('Unexpected platform receipt');
 const exception=allowUnsigned&&a.platform==='win32-x64';
 if(a.verification!==(exception?'native-p0-unsigned':p[2])||a.ready!==!exception)throw Error('Required native verification or signature gate failed');
 const name=exception?a.asset.replace(/\.7z$/,'-UNSIGNED.7z'):a.asset;
 delivery.push({source:'candidate/'+a.folder+'/'+a.asset,name,sha:a.sha256});
 policies.delete(a.platform);
}
if(policies.size)throw Error('Missing platform');
const originalSum=m.assets.map(a=>a.sha256+'  '+a.asset).join('\n')+'\n';
if(fs.readFileSync('approval/SHA256SUMS','utf8')!==originalSum)throw Error('Original sums do not match manifest');
for(const a of delivery)fs.copyFileSync(a.source,'delivery/'+a.name,fs.constants.COPYFILE_EXCL);
fs.writeFileSync('delivery/SHA256SUMS',delivery.map(a=>a.sha+'  '+a.name).join('\n')+'\n',{flag:'wx'});
fs.writeFileSync('release-notes.md',notes+'\n',{flag:'wx'});
console.log(allowUnsigned?'Explicit Windows unsigned labeling; all native-P0 and other platform signature gates verified.':'All normal platform verification gates passed.');
