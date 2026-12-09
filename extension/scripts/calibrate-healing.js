'use strict';
/** Command line for the offline self-healing calibration (src/run/healingCalibration.js):
 *   node scripts/calibrate-healing.js <client id> [--json out.json] */
const C = require('../src/run/healingCalibration');
module.exports = C;
if (require.main === module) {
  const [clientId, flag, out] = process.argv.slice(2);
  if (!clientId) { console.error('usage: node scripts/calibrate-healing.js <client id> [--json out.json]'); process.exit(2); }
  C.main(clientId, flag === '--json' ? out : null).catch((e) => { console.error(e.message); process.exit(1); });
}
