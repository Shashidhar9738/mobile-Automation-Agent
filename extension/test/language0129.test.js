'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../src/gen/languageSteps');

const node = (a) => `<android.view.View ${Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ')} bounds="[0,0][10,10]" package="com.demo"/>`;
const screen = (...n) => `<?xml version="1.0"?><hierarchy>${n.join('')}</hierarchy>`;

test('language steps: list with row names, opener by its name, translated text ignored', () => {
  const login = screen(node({ text: 'Iniciar sesión', 'content-desc': '' }), node({ text: 'Español', 'content-desc': 'selected language', clickable: 'true' }));
  const list = screen(
    node({ text: 'ELIJA EL IDIOMA', 'content-desc': 'Choose language' }),
    node({ text: '', 'content-desc': 'English' }), node({ text: 'Ínglés', 'content-desc': 'english label' }),
    node({ text: '', 'content-desc': 'French' }), node({ text: 'Français', 'content-desc': 'french label' }), node({ text: 'French', 'content-desc': 'french sub label' }),
    node({ text: '', 'content-desc': 'Spanish' }), node({ text: 'Español', 'content-desc': 'spanish label' }),
    node({ text: 'Español', 'content-desc': 'selected language', clickable: 'true' }));
  const s = L.detect([{ file: 'a.xml', xml: login }, { file: 'b.xml', xml: list }]);
  assert.strictEqual(s.open, 'accessibilityId:selected language');
  assert.deepStrictEqual(Object.keys(s.options).sort(), ['English', 'Español', 'Français']);
  assert.strictEqual(new Set(Object.values(s.options).map((v) => v.replace(/:.*/, ''))).size, 1);   // one way for all entries
});

test('language steps: opener that only shows the current language, plain text list', () => {
  const home = screen(node({ text: 'English', clickable: 'true' }));
  const list = screen(node({ text: 'English', clickable: 'true' }), node({ text: 'Deutsch', clickable: 'true' }), node({ text: 'Italiano', clickable: 'true' }));
  const s = L.detect([{ file: 'h.xml', xml: home }, { file: 'l.xml', xml: list }]);
  assert.deepStrictEqual(s.options, { English: 'text:English', Deutsch: 'text:Deutsch', Italiano: 'text:Italiano' });
  assert.match(s.open, /^xpath:\/\/\*\[@clickable='true' and \(@text='English'/);
});

test('language steps: nothing guessed without a list; stored once, never over a person\'s lines', () => {
  assert.strictEqual(L.detect([{ file: 'x.xml', xml: screen(node({ text: 'English', clickable: 'true' })) }]), null);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'langs-'));
  const cfg = path.join(root, 'src', 'test', 'resources', 'config'); fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, 'uat.properties'), 'platform=android\r\napp.language=\r\n');
  fs.writeFileSync(path.join(cfg, 'qa.properties'), 'language.open=id:mine\n');
  const r = L.store(root, { open: 'accessibilityId:selected language', options: { 'Español': 'text:Español' }, from: 'b.xml' });
  assert.deepStrictEqual(r, { written: ['uat.properties'], skipped: ['qa.properties'] });
  const t = fs.readFileSync(path.join(cfg, 'uat.properties'), 'utf8');
  assert.match(t, /\r\nlanguage\.open=accessibilityId:selected language\r\n/);
  assert.match(t, /language\.option\.Español=text:Español/);
  assert.strictEqual((t.match(/^app\.language=/gm) || []).length, 1);
  assert.strictEqual(fs.readFileSync(path.join(cfg, 'qa.properties'), 'utf8'), 'language.open=id:mine\n');
  assert.deepStrictEqual(L.store(root, { open: 'x', options: { a: 'b' } }).written, []);   // second time: nothing
  fs.rmSync(root, { recursive: true, force: true });
});
