// Diagnostic envelopes for failed candidate builds only. No plaintext leaves runners.
import { createCipheriv, publicEncrypt, randomBytes, constants } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const [, , log, output] = process.argv;
if (!log || !output) process.exit(2);
const publicKey = "-----BEGIN PUBLIC KEY-----\nMIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA0CboSrdSU7nGns2mNcPI\nworvYVDvJfrx7X1y+IhtGVfN2lszQoMD+Lp/6SPvex+JngftfP2OiQfcuiM64v6M\nMSYrMC+n9G3Gk/nMuqMX9Z2+XGADVXk5nE7zL5dAYozNPzyzrqOLGEbMQoSnOsGl\nevUp+0Aj0HRuUNSloU/OlHKL8zos00p+GGr2CCPvWOpQET9YyetZSLSdeZQi9/sa\nafY2p37l5JpAL851UF3GZdhVsAtwqRnwyAlN9UPiUumdt9vYc5VzClmD4ryEejZw\n4D2ltf5TbXEbItYWCngAb509haLigTL757fS5boZRFqEcOHobUILShIRR3klFea6\ndbs2ClsjjSkpZPcIMtDtnnCg6x4TXyQp2buDf1fX6BhLFn+RDqt2yLX5IAdtFL2v\njwm9wRNVg1Mr6NADb5SBnBX0mV2XecojjrDqlxoiz3NgJXg03LHo5UiG2OI56xim\njDlOc2oxLNTbX7P8sspUKsrT/mMBiNuZwzcEZ66jtEnLAgMBAAE=\n-----END PUBLIC KEY-----";
const input = readFileSync(log);
const tail = input.subarray(Math.max(0, input.length - 65536)).toString('utf8')
  .replace(/-----BEGIN [^\r\n]+PRIVATE KEY-----[\s\S]*?-----END [^\r\n]+PRIVATE KEY-----/g, '[KEY REDACTED]')
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})\b/g, '[TOKEN REDACTED]')
  .replace(/(\b(?:password|token|secret|authorization|api[_-]?key|P12|P8)\b\s*[:=]\s*)[^\r\n]+/gi, '$1[REDACTED]');
const key = randomBytes(32), nonce = randomBytes(12);
const wrapped = publicEncrypt({key:publicKey,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING}, key);
const len = Buffer.alloc(2); len.writeUInt16BE(wrapped.length);
const cipher = createCipheriv('aes-256-gcm', key, nonce);
cipher.setAAD(Buffer.concat([Buffer.from('NDR1'), len, wrapped, nonce]));
const ciphertext = Buffer.concat([cipher.update(tail, 'utf8'), cipher.final()]);
mkdirSync(dirname(output), {recursive:true});
writeFileSync(output, Buffer.concat([Buffer.from('NDR1'),len,wrapped,nonce,cipher.getAuthTag(),ciphertext]), {mode:0o600});
console.log('Encrypted bounded diagnostic envelope created.');
