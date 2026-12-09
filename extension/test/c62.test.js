'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { LocatorRepo } = require('../src/gen/locatorRepo'); const { RULES } = require('../src/mcp/aiTools');
const row = (cls, field, value, platform = 'android') => ({ class: cls, field, strategy: 'accessibilityId', value, platform });

test('a locator the team moved to CommonPageObj is reused from there after a re-read', () => {
  const repo = new LocatorRepo(fs.mkdtempSync(path.join(os.tmpdir(), 'ma-c62-')));
  repo.importFromScan([row('GimtelPageObj', 'sendButton', 'next button'), row('GimtelPageObj', 'sendButton', 'next button', 'ios'), row('OldPageObj', 'gone', 'gone button')]);
  repo.importFromScan([row('ZPageObj', 'other', 'next button'), row('CommonPageObj', 'nextActionButton', 'next button'), row('CommonPageObj', 'nextActionButton', 'next button', 'ios')]);
  const els = Object.values(repo.load().elements);
  assert.ok(!els.some((e) => e.field === 'GimtelPageObj.sendButton'));
  assert.ok(els.some((e) => e.name === 'Send' && e.field === 'CommonPageObj.nextActionButton'), JSON.stringify(els.map((e) => [e.name, e.field])));
  assert.ok(els.some((e) => e.field === 'OldPageObj.gone'), 'no match: left as it is');
});
test('Copilot is told to reuse common locators when generating', () => { assert.ok(RULES.some((r) => /more than 2 places belongs in CommonPageObj/.test(r))); });
