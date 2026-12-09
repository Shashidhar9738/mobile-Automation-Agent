'use strict';
/** Secret scan from the command line: node scripts/scan-secrets.js [folder]. The rules are in src/core/secretScan.js. */
const path = require('path');
const S = require('../src/core/secretScan');

module.exports = S;

if (require.main === module) {
  const root = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
  const f = S.scan(root);
  if (!f.length) { console.log(`Secret scan: nothing found in ${root}`); process.exit(0); }
  console.log(`Secret scan: ${f.length} possible secret(s) in ${root}`);
  for (const x of f) console.log(`  ${x.file}:${x.line}  [${x.rule}]  ${x.text}`);
  process.exit(1);
}
