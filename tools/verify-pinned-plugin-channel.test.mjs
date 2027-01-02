import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyPinnedPluginChannel} from './verify-pinned-plugin-channel.mjs';
const tag='plugins-9.8.7-1234567890abcdef';
const pin={tag,sequence:20,signature:'fixture',assets:[{id:'fixture.plugin',artifact:{digest:'fixture-hash'}}]};
const encode=v=>Buffer.from(JSON.stringify(v)+'\n');
const bytes=encode(pin);
const fixture=(changes={})=>{
  const calls=[];
  const dependencies={
    verifyChannel:b=>{const p=JSON.parse(b);if(p.signature!=='fixture')throw Error('Invalid signature');return p},
    pluginDirectory:t=>'https://fixture.invalid/releases/download/'+t+'/',
    pluginIndexLimit:50000,
    fetchPluginFile:async (u)=>{calls.push(u);return bytes},
    pluginInventory:p=>p.assets,
    inventory:()=>pin.assets,
    encoded:encode,
    verifyAssets:async p=>{calls.push('verified:'+p.tag)},
    ...changes,
  };
  return {calls,dependencies};
};
test('uses exact signed tag, never latest or mutable lock',async()=>{
  const {calls,dependencies}=fixture();
  await verifyPinnedPluginChannel(bytes,dependencies);
  assert.deepEqual(calls,['https://fixture.invalid/releases/download/'+tag+'/index.json','verified:'+tag]);
  assert.deepEqual(bytes,encode(pin));
});
test('rejects wrong tag, altered content, signature, inventory, or archive failure',async()=>{
  const variants=[
    {fetchPluginFile:async()=>encode({...pin,tag:'plugins-9.8.8-1234567890abcdef'})},
    {fetchPluginFile:async()=>Buffer.concat([bytes,Buffer.from(' ')])},
    {fetchPluginFile:async()=>encode({...pin,signature:'invalid'})},
    {inventory:()=>[]},
    {verifyAssets:async()=>{throw Error('bad ZIP')}},
    {fetchPluginFile:async()=>{throw Error('no pinned release')}},
  ];
  for(const v of variants) await assert.rejects(verifyPinnedPluginChannel(bytes,fixture(v).dependencies));
});
