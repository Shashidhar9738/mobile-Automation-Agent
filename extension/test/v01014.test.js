'use strict';
// 0.10.14: draft scripts can be chosen and run on request (RunDrafts), without changing their code
const test = require('node:test');
const assert = require('node:assert');
const G = require('../src/generator/standardFramework');
const R = require('../src/run/runner');

test('generated project has the RunDrafts hook and its TestNG service file', () => {
  const r = G.generateStandardFramework({ clientName: 'Acme', app: { androidPackage: 'com.acme' }, environments: [{ name: 'QA' }] });
  const file = (p) => (r.files.find((f) => f.path.endsWith(p)) || {}).content;
  const java = file('core/RunDrafts.java');
  assert.match(java, /^\s*package com\.mobileagent\.acme\.core;/);
  assert.match(java, /implements IAnnotationTransformer/);
  assert.match(java, /System\.getProperty\("maa\.runDrafts", ""\)/);
  assert.match(java, /annotation\.setEnabled\(true\)/);
  assert.match(java, /if \(testMethod == null \|\| annotation\.getEnabled\(\) \|\| CHOSEN\.isEmpty\(\)\)/, 'does nothing unless asked');
  assert.strictEqual(file(G.RUN_DRAFTS_SERVICE), 'com.mobileagent.acme.core.RunDrafts\n');
});

test('a run of drafts passes -Dmaa.runDrafts next to the chosen tests', () => {
  const args = R.buildArgs({ tests: ['a.LoginTest#login'], props: { 'maa.runDrafts': '*' } });
  assert.ok(args.includes('-Dtest=a.LoginTest#login'));
  assert.ok(args.includes('-Dmaa.runDrafts=*'));
});
