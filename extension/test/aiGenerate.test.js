'use strict';
// C64: checks on what Copilot returns before anything is written
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseBlocks, insertMethods, check } = require('../src/gen/aiGenerate');
const { BEGIN, END, unmerge } = require('../src/gen/mergeTeam');

test('file blocks are read from Copilot\'s answer, with or without code fences', () => {
  const text = 'Sure!\n=== FILE: src/test/java/a/HomeTest.java | MODE: new ===\n```java\nclass HomeTest {}\n```\n=== END FILE ===\n'
    + '=== FILE: src/test/java/a/LoginTest.java | MODE: methods ===\nimport x.Y;\n@Test public void a() {}\n=== END FILE ===';
  const b = parseBlocks(text);
  assert.strictEqual(b.length, 2);
  assert.deepStrictEqual([b[0].mode, b[0].content.trim()], ['new', 'class HomeTest {}']);
  assert.strictEqual(b[1].path, 'src/test/java/a/LoginTest.java');
});

test('unsafe or out-of-place blocks are refused', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maa-ai-'));
  fs.mkdirSync(path.join(root, 'src/test/java/t'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/test/java/t/TeamTest.java'), 'class TeamTest {}');
  const owned = new Set();
  assert.match(check(root, { path: 'pom.xml', mode: 'new', content: '' }, owned), /only Java files/);
  assert.match(check(root, { path: 'src/test/java/../x.java', mode: 'new', content: '' }, owned), /only Java files/);
  assert.match(check(root, { path: 'src/test/java/t/N.java', mode: 'new', content: `String pin = "${'7'.repeat(4)}";` }, owned), /PIN/);
  assert.match(check(root, { path: 'src/test/java/t/N.java', mode: 'new', content: 'new X509TrustManager()' }, owned), /certificate/);
  assert.match(check(root, { path: 'src/test/java/t/TeamTest.java', mode: 'new', content: 'x' }, owned), /belongs to the team/);
  assert.match(check(root, { path: 'src/test/java/t/Missing.java', mode: 'methods', content: 'x' }, owned), /does not exist/);
  assert.strictEqual(check(root, { path: 'src/test/java/t/TeamTest.java', mode: 'methods', content: '@Test void a(){}' }, owned), null);
  assert.strictEqual(check(root, { path: 'src/test/java/t/New.java', mode: 'new', content: 'class New {}' }, owned), null);
});

test('methods go into the marked block of a team class and come out again exactly', () => {
  const team = 'package t;\r\n\r\nimport a.B;\r\n\r\npublic class LoginTest {\r\n    void team() {}\r\n}\r\n';
  const r = insertMethods(team, 'import c.D;\n/**\n * TC_23 - Home\n */\n@Test\npublic void home() {}');
  assert.ok(r.text.includes(BEGIN) && r.text.includes(END));
  assert.ok(r.text.includes('    @Test') && r.text.includes('void team() {}'));
  assert.deepStrictEqual(r.addedImports, ['import c.D;']);
  assert.ok(r.text.includes('\r\n'), 'keeps Windows line endings');
  assert.strictEqual(unmerge(r.text.replace(/\r\n/g, '\n'), r.addedImports).replace(/\n/g, '\r\n'), team, 'Start over gives back the team file');
});
