'use strict';
/**
 * Add a recorded set of screens to a client's locator repository, using the names in the recording's _names.json
 * (developer tool; the same as Cloud devices → "open an earlier recording" → "Fill in names from a file" →
 * "Add to the locator repository").
 *
 *   node scripts/save-recording.js <client id> <recording folder>
 */
const path = require('path');
const { ask } = require('./headless');

async function main(clientId, dir) {
  await ask('selectClient', { id: clientId });
  await ask('exploreOpen', { dir });
  const names = await ask('exploreNamesFile', {});
  const x = await ask('exploreView');
  const r = await ask('exploreSave', { screens: x.screens.map((s) => names.screens[s.i] || s.name), elements: names.elements });
  console.log(`added ${r.added} locator(s) for ${r.elements} element(s); skipped ${r.skipped}`);
}

if (require.main === module) {
  const [clientId, dir] = process.argv.slice(2);
  if (!clientId || !dir) { console.error('usage: node scripts/save-recording.js <client id> <recording folder>'); process.exit(2); }
  main(clientId, path.resolve(dir)).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { main };
