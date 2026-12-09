'use strict';
/**
 * Write AUTOMATION_STATUS.md into the client's project (developer tool; the same as Test cases → "Write the status report").
 *
 *   node scripts/status-report.js <client id>
 */
const { ask } = require('./headless');

async function main(clientId) {
  await ask('selectClient', { id: clientId });
  const r = await ask('statusReport');
  console.log(`${r.file}: ${r.ready} ready, ${r.drafts} draft, ${r.cannot} cannot be automated`);
}

if (require.main === module) {
  const [clientId] = process.argv.slice(2);
  if (!clientId) { console.error('usage: node scripts/status-report.js <client id>'); process.exit(2); }
  main(clientId).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { main };
