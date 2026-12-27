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
function tar(args) { if(spawnSync('tar',args,{stdio:'ignore'}).status!==0) throw Error('Archive operation failed'); }
try {
  if(verb==='seal'){
    tar(['-cf',plain,'-C',resolve(from),'.']);
    mkdirSync(dirname(to),{recursive:true});
    const nonce=randomBytes(12), header=Buffer.concat([magic,nonce]);
    const cipher=createCipheriv('aes-256-gcm',key,nonce); cipher.setAAD(header);
    writeFileSync(to,header,{flag:'wx'});
    await pipeline(createReadStream(plain),cipher,createWriteStream(to,{flags:'a'}));
    appendFileSync(to,cipher.getAuthTag());
  } else {
    const size=statSync(from).size, fd=openSync(from,'r'), header=Buffer.alloc(16), tag=Buffer.alloc(16);
    try { if(size<33||readSync(fd,header,0,16,0)!==16||readSync(fd,tag,0,16,size-16)!==16||!header.subarray(0,4).equals(magic)) throw Error('Invalid bundle'); } finally {closeSync(fd);}
    const dec=createDecipheriv('aes-256-gcm',key,header.subarray(4)); dec.setAAD(header); dec.setAuthTag(tag);
    await pipeline(createReadStream(from,{start:16,end:size-17}),dec,createWriteStream(plain,{flags:'wx'}));
    mkdirSync(to,{recursive:false});
    tar(['-xf',plain,'-C',resolve(to)]);
  }
  console.log('Authenticated bundle '+verb+' complete.');
} catch { if(existsSync(to)) rmSync(to,{recursive:true,force:true}); console.error('Authenticated bundle operation failed.'); process.exitCode=1; }
finally {rmSync(work,{recursive:true,force:true});}
