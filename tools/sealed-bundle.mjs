import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, statSync, openSync, readSync, closeSync, writeFileSync, appendFileSync, mkdtempSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
const [verb, from, to] = process.argv.slice(2);
const key=Buffer.from(process.env.NINOID_BUNDLE_KEY||'','base64');
if(!['seal','open'].includes(verb)||!from||!to||key.length!==32||existsSync(to)) throw Error('Invalid bundle configuration');
const work=mkdtempSync(join(tmpdir(),'release-bundle-')), plain=join(work,'bundle.tar');
const magic=Buffer.from('NRB1');
// Git Bash can resolve GNU/MSYS tar on Windows; drive-letter archive paths
// can be misinterpreted as remote "host:path" syntax. Use Windows' native
// bsdtar on its standard runner instead, without changing the GCM envelope.
const tarExe=process.platform==='win32'
  ? join(process.env.SystemRoot||process.env.WINDIR||'','System32','tar.exe')
  : 'tar';
let stage='archive tool';
function tar(args) {
  if(process.platform==='win32'&&(!process.env.SystemRoot&&!process.env.WINDIR||!existsSync(tarExe)))throw Error('Native Windows archive tool unavailable');
  const result=spawnSync(tarExe,args,{stdio:'ignore',windowsHide:true});
  if(result.error||result.status!==0)throw Error('Archive operation failed');
}
try {
  if(verb==='seal'){
    stage='create archive';
    tar(['-cf',plain,'-C',resolve(from),'.']);
    stage='seal encrypted file';
    mkdirSync(dirname(to),{recursive:true});
    const nonce=randomBytes(12), header=Buffer.concat([magic,nonce]);
    const cipher=createCipheriv('aes-256-gcm',key,nonce); cipher.setAAD(header);
    writeFileSync(to,header,{flag:'wx'});
    await pipeline(createReadStream(plain),cipher,createWriteStream(to,{flags:'a'}));
    appendFileSync(to,cipher.getAuthTag());
  } else {
    stage='read envelope';
    const size=statSync(from).size, fd=openSync(from,'r'), header=Buffer.alloc(16), tag=Buffer.alloc(16);
    try { if(size<33||readSync(fd,header,0,16,0)!==16||readSync(fd,tag,0,16,size-16)!==16||!header.subarray(0,4).equals(magic)) throw Error('Invalid bundle'); } finally {closeSync(fd);}
    stage='authenticate ciphertext';
    const dec=createDecipheriv('aes-256-gcm',key,header.subarray(4)); dec.setAAD(header); dec.setAuthTag(tag);
    await pipeline(createReadStream(from,{start:16,end:size-17}),dec,createWriteStream(plain,{flags:'wx'}));
    stage='create destination';
    mkdirSync(to,{recursive:false});
    stage='extract authenticated archive';
    tar(['-xf',plain,'-C',resolve(to)]);
  }
  console.log('Authenticated bundle '+verb+' complete.');
} catch { if(existsSync(to)) rmSync(to,{recursive:true,force:true}); console.error('Authenticated bundle operation failed at stage: '+stage+'.'); process.exitCode=1; }
finally {rmSync(work,{recursive:true,force:true});}
