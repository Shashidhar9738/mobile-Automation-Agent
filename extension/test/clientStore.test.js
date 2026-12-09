'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ClientStore, slugify, validateClient } = require('../src/core/clientStore');

const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ma-home-'));

test('slugify', () => {
  assert.equal(slugify('ACME Bank – Consumer'), 'acme-bank-consumer');
  assert.equal(slugify('  Client_B  '), 'client-b');
  assert.equal(slugify('***'), '');
});

test('create, list, get, save; clients isolated in their own folders', () => {
  const s = new ClientStore(tmpHome());
  const a = s.create('Client A', { locatorForgeUrl: 'http://lf:8000' });
  s.create('Client B');
  assert.deepEqual(s.list().map((c) => c.id), ['client-a', 'client-b']);
  assert.equal(s.get('client-a').locatorForge.url, 'http://lf:8000');
  a.projects.push({ name: 'Consumer', apps: [{ name: 'App', androidPackage: 'com.a' }] });
  s.save(a);
  assert.equal(s.get('client-a').projects[0].apps[0].androidPackage, 'com.a');
  assert.equal(s.get('client-b').projects.length, 0, 'other client untouched');
  assert.ok(fs.existsSync(path.join(s.root, 'client-a', 'client.json')));
});

test('duplicate and empty names rejected with plain messages', () => {
  const s = new ClientStore(tmpHome());
  s.create('Acme');
  assert.throws(() => s.create('ACME'), /already exists/);
  assert.throws(() => s.create('   '), /enter a client name/);
});

test('literal secrets are rejected; env: references accepted', () => {
  const s = new ClientStore(tmpHome());
  const c = s.create('Acme');
  c.environments = [{ name: 'QA', secrets: { PIN: '1234' } }]; // secret-scan: ignore (fake value: tests that literals are refused)
  assert.throws(() => s.save(c), /must be a reference like env:MY_PASSWORD/);
  c.environments = [{ name: 'QA', secrets: { PIN: 'env:ACME_QA_PIN' } }];
  s.save(c);
  assert.equal(s.get('acme').environments[0].secrets.PIN, 'env:ACME_QA_PIN');
});

test('invalid ids cannot escape the clients folder', () => {
  const s = new ClientStore(tmpHome());
  assert.throws(() => s.dir('../evil'), /Invalid client id/);
  assert.equal(s.get('../evil'), null);
});

test('validateClient checks LocatorForge URL', () => {
  const errs = validateClient({ id: 'a', name: 'A', environments: [], locatorForge: { url: 'ftp://x' } });
  assert.ok(errs.some((e) => /http/.test(e)));
});
