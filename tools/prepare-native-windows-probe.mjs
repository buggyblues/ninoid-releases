// The shipped Windows application is already built. Its native acceptance
// probe connects to packaged Electron via CDP; the probe needs only the exact
// frozen Playwright test dependency, not an unrelated workspace fs-ext build.
import { readFileSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
const target=resolve(process.argv[2]||'');
if(!process.argv[2])throw Error('Missing isolated probe directory');
const root=resolve('.');
const pkg=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
const version=pkg.devDependencies?.['@playwright/test'];
if(!/^\d+\.\d+\.\d+$/.test(version||'')||pkg.packageManager!=='pnpm@10.33.0')throw Error('Unexpected probe dependency pin');
const lock=readFileSync(join(root,'pnpm-lock.yaml'),'utf8').replace(/\r\n/g,'\n');
const packagesAt=lock.indexOf('\npackages:\n'),snapshotsAt=lock.indexOf('\nsnapshots:\n');
if(!lock.startsWith("lockfileVersion: '9.0'\n")||packagesAt<0||snapshotsAt<=packagesAt)throw Error('Unexpected frozen lock shape');
const pkgSection=lock.slice(packagesAt,snapshotsAt),snapshotSection=lock.slice(snapshotsAt);
const keys=["'@playwright/test@"+version+"'",'playwright@'+version,'playwright-core@'+version];
function block(section,key){
 const lines=section.split('\n'), prefix='  '+key+':';
 const matches=lines.map((line,i)=>line.startsWith(prefix)&&(line===prefix||line===prefix+' {}')?i:-1).filter(i=>i>=0);
 if(matches.length!==1)throw Error('Missing or duplicate pinned probe lock entry');
 let end=matches[0]+1;
 while(end<lines.length&&(!lines[end]||/^ {4}/.test(lines[end])))end++;
 return lines.slice(matches[0],end).join('\n').trimEnd();
}
const pk=keys.map(k=>block(pkgSection,k)),sn=keys.map(k=>block(snapshotSection,k));
if(pk.some(x=>!/^    resolution: \{integrity: sha512-[A-Za-z0-9+/=]+\}$/m.test(x)))throw Error('Missing probe package integrity');
if(sn[0]!=="  "+keys[0]+":\n    dependencies:\n      playwright: "+version||
 sn[1]!=="  "+keys[1]+":\n    dependencies:\n      playwright-core: "+version||
 sn[2]!=="  "+keys[2]+": {}")throw Error('Unexpected transitive Playwright dependency layout');
const importer="\nimporters:\n\n  .:\n    devDependencies:\n      '@playwright/test':\n        specifier: "+version+"\n        version: "+version+"\n";
const minimal="lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n"+importer+"\npackages:\n\n"+pk.join('\n\n')+"\n\nsnapshots:\n\n"+sn.join('\n\n')+"\n";
mkdirSync(target,{recursive:false,mode:0o700});
writeFileSync(join(target,'package.json'),JSON.stringify({name:'ninoid-native-probe',private:true,packageManager:pkg.packageManager,devDependencies:{'@playwright/test':version}},null,2)+'\n',{flag:'wx'});
writeFileSync(join(target,'pnpm-lock.yaml'),minimal,{flag:'wx'});
// Windows GUI processes may not print the ephemeral DevTools endpoint to a
// pipe. Keep the same packaged executable, timeouts and assertions, and
// recover only the endpoint published in this isolated profile.
let probe=readFileSync(join(root,'tools','desktop-local-smoke.mjs'),'utf8').replace(/\r\n/g,'\n');
function replaceOnce(from,to){
 if(probe.split(from).length!==2)throw Error('Unexpected native probe anchor');
 probe=probe.replace(from,to);
}
replaceOnce("  const started = Date.now();\n  const child = spawn(",`  const started = Date.now();
  const win=process.platform==='win32';
  const portFile=join(root,'profile','DevToolsActivePort');
  const winEnv=win?{
    APPDATA:join(root,'AppData','Roaming'),
    LOCALAPPDATA:join(root,'AppData','Local'),
    TEMP:join(root,'Temp'), TMP:join(root,'Temp')
  }:{};
  if(win){
    rmSync(portFile,{force:true});
    for(const dir of new Set(Object.values(winEnv)))mkdirSync(dir,{recursive:true,mode:0o700});
  }
  const child = spawn(`);
replaceOnce("      '--remote-debugging-port=0',","      '--remote-debugging-port=0',\n      ...(win?['--enable-logging=stderr']:[]),");
replaceOnce("        USERPROFILE: root,","        USERPROFILE: root,\n        ...winEnv,\n        ...Object.fromEntries((win?['WINDIR','SystemDrive','COMSPEC']:[]).filter(k=>process.env[k]).map(k=>[k,process.env[k]])),");
replaceOnce("  let browser;\n  // The local library",`  let browser;
  const portPoll=win?setInterval(()=>{
    if(child.exitCode!==null||child.signalCode!==null)return;
    try{
      const [port,path]=readFileSync(portFile,'utf8').trim().split(/\\r?\\n/);
      if(!/^\\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535||!/^\\/devtools\\/browser\\/[a-f0-9-]+$/.test(path||''))return;
      ready.resolve('ws://127.0.0.1:'+port+path);
      console.log('Windows debugger endpoint read from fresh isolated profile.');
      clearInterval(portPoll);
    }catch{/* Not created yet, or incomplete write. */}
  },100):undefined;
  // The local library`);
replaceOnce("    clearTimeout(timer);\n    await browser?.close();","    clearTimeout(timer);\n    clearInterval(portPoll);\n    await browser?.close();");
// Windows child file handles can remain briefly after the tested app exits.
replaceOnce("  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });","  rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 500 });");
writeFileSync(join(target,'desktop-local-smoke.mjs'),probe,{flag:'wx'});
console.log('Isolated acceptance probe: three exact integrity-pinned packages; Windows loopback readiness adapter, all original assertions preserved.');
