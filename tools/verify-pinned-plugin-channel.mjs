// Copied into the frozen source's tools/desktop-plugins directory at runtime.
// Reuse its official signature, inventory and anonymous ZIP verification;
// never resolve "latest" or mutate the approved lock.
export async function verifyPinnedPluginChannel(lock, {
  verifyChannel, pluginDirectory, pluginIndexLimit, fetchPluginFile,
  pluginInventory, inventory, encoded, verifyAssets,
}) {
  const pinned = verifyChannel(lock);
  if (!/^plugins-\d+\.\d+\.\d+-[a-f0-9]{16}$/.test(pinned.tag || '')) throw Error('Invalid pinned channel tag');
  const url = pluginDirectory(pinned.tag) + 'index.json';
  const bytes = Buffer.from(await fetchPluginFile(url,pluginIndexLimit));
  const remote = verifyChannel(bytes);
  if (remote.tag !== pinned.tag || !bytes.equals(lock) || !encoded(remote).equals(lock))
    throw Error('Pinned signed index differs from frozen lock');
  if (JSON.stringify(pluginInventory(remote)) !== JSON.stringify(inventory()))
    throw Error('Pinned public catalog differs from frozen source inventory');
  await verifyAssets(remote);
}
if (import.meta.main) {
  const { readFile } = await import('node:fs/promises');
  const api = await import('@ninoid/plugin-runtime/desktop-channel');
  const { inventory, encoded } = await import('./plan.mjs');
  const { verifyAssets } = await import('./publish.mjs');
  await verifyPinnedPluginChannel(await readFile('apps/desktop/plugins.lock.json'),
    {...api,inventory,encoded,verifyAssets});
  console.log('Exact pinned signed plugin channel and ZIP inventory verified.');
}
