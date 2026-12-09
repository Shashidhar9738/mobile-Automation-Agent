'use strict';
// Locator Finder (C57): reading an app build on this computer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const F = require('../src/forge/locatorFinder');
const { checkLocator } = require('../src/gen/locatorRepo');

/** A minimal ZIP writer (deflate) for test builds. */
function zip(files) {
  const locals = []; const central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text); const comp = zlib.deflateRawSync(data); const nb = Buffer.from(name);
    const crc = zlib.crc32 ? zlib.crc32(data) : 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc >>> 0, 14);
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc >>> 0, 16);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nb, comp); central.push(ch, nb); off += 30 + nb.length + comp.length;
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

const g = (p) => `{{$global.${p}}}`;
const SDUI = {
  'assets/init/content_description.json': JSON.stringify({ content_descriptions: { login_page: { next_button: 'Next', pin_edittext: 'Password', username_edittext: 'Username', cancel: 'Login Button', ok: 'Login Button' } } }),
  'assets/init/en.json': JSON.stringify({ strings: { next: 'Next', cancel: 'Cancel', ok: 'OK', mobile: 'Mobile number', welcome: "Who's there" } }),
  'assets/init/ar.json': JSON.stringify({ strings: { next: 'التالي', cancel: 'إلغاء', ok: 'نعم', mobile: 'رقم الجوال', welcome: 'مرحبا' } }),
  'assets/screens/login.json': JSON.stringify({ doc_type: 'screen', url: 'paywave:screen:login', $jason: { head: { title: 'Login', actions: { goHome: [{ type: '$href', options: { url: 'paywave:screen:home' } }] }, templates: { body: { sections: [{ items: [
    { type: 'label', text: g('strings.welcome') },
    { type: 'textfield', placeholder: g('strings.mobile'), contentDescription: g('content_descriptions.login_page.username_edittext') },
    { type: 'textfield', contentDescription: g('content_descriptions.login_page.pin_edittext') },
    { type: 'button', text: g('strings.next'), contentDescription: g('content_descriptions.login_page.next_button'), action: { trigger: 'goHome' } },
    { type: 'button', text: g('strings.cancel'), contentDescription: g('content_descriptions.login_page.cancel') },
    { type: 'button', text: g('strings.ok'), contentDescription: g('content_descriptions.login_page.ok') },
    { type: 'label', text: '{{ function() { return $jason.name; } }}' },
    { type: '$util.popup', options: { item: { components: [{ type: 'button', text: g('strings.ok'), contentDescription: g('content_descriptions.login_page.ok') }] } } },
  ] }] } } } } }),
  'assets/screens/home.json': JSON.stringify({ doc_type: 'screen', url: 'paywave:screen:home', $jason: { head: { title: 'Home' }, body: { sections: [{ items: [{ type: 'image', contentDescription: 'Send Money' }] }] } } }),
};

test('SDUI build: names and texts resolved like the app does, other languages kept, navigation recorded', () => {
  const r = F.analyseBuild(zip(SDUI), { mode: 'sdui' });
  assert.equal(r.appType, 'sdui');
  assert.deepEqual(r.languages.sort(), ['ar', 'en']);
  const login = r.screens.find((s) => s.id === 'login');
  const next = login.elements.find((e) => e.text === 'Next');
  assert.equal(next.contentDesc, 'Next');
  assert.deepEqual(next.opens, ['home'], 'a named head action is followed to the screen it opens');
  assert.equal(next.texts.ar, 'التالي', 'the Arabic text is kept for the same element');
  assert.ok(login.opens.includes('home'));
  assert.ok(!login.elements.some((e) => /function|\{\{/.test(e.text)), 'text computed by code is not taken as a fixed text');
  assert.equal(login.elements.filter((e) => e.text === 'OK').length, 2, 'the OK in the pop-up is a different element (in a pop-up)');
  assert.equal(F.navigation(r).length >= 1, true);
});

test('SDUI locators: unique names → accessibility id; shared names → name + text; quotes escaped; all valid', () => {
  const rows = F.toLocators(F.analyseBuild(zip(SDUI), { mode: 'sdui' }));
  const of = (name) => rows.filter((x) => x.screen === 'Login' && x.name === name);
  assert.ok(of('Next').some((x) => x.strategy === 'accessibilityId' && x.value === 'Next'));
  assert.ok(!of('Cancel').some((x) => x.strategy === 'accessibilityId'), '"Login Button" is shared by Cancel and OK: not used alone');
  assert.ok(of('Cancel').some((x) => x.strategy === 'xpath' && x.value.includes("@content-desc='Login Button'") && x.value.includes("@text='Cancel'")));
  assert.ok(rows.some((x) => x.value.includes(`concat('Who', "'", 's there')`)), 'an apostrophe in a text is escaped in XPath');
  assert.ok(of('Username').some((x) => x.value.includes("@hint='Mobile number'")), 'a field is also found by its hint');
  for (const x of rows) assert.equal(checkLocator(x.strategy, x.value), null, `${x.strategy} ${x.value}`);
  assert.match(F.toCsv(rows).split('\n')[0], /^screen,name,strategy,value,platform,note$/);
});

test('search finds by text, accessibility name and other-language text', () => {
  const r = F.analyseBuild(zip(SDUI), { mode: 'sdui' });
  assert.equal(F.search(r, 'next')[0].contentDesc, 'Next');
  assert.equal(F.search(r, 'send money')[0].screenId, 'home');
  assert.ok(F.search(r, 'التالي').length >= 1);
});

test('auto mode on a build without server-driven screens reads native layouts; an IPA is refused clearly', () => {
  const native = F.analyseBuild(zip({ 'AndroidManifest.xml': 'x', 'classes.dex': 'x' }));
  assert.equal(native.appType, 'native');
  assert.throws(() => F.analyseBuild(zip({ 'Payload/App.app/Info.plist': 'x' })), /iPhone builds/);
  assert.throws(() => F.analyseBuild(Buffer.from('not a zip')), /not an app build/);
  assert.throws(() => F.analyseBuild(zip({ 'classes.dex': 'x' }), { mode: 'sdui' }), /no server-driven screens/);
});

const SAH = process.env.SDUI_APK || '';   // a real server-driven app build (optional)
test('real SDUI build (SDUI_APK, when set): SDUI + native layouts, ids resolved, every locator valid', { skip: !fs.existsSync(SAH) && 'set SDUI_APK to a real build to run this' }, () => {
  const r = F.analyseBuild(SAH);
  assert.equal(r.appType, 'sdui+native');
  const pkg = r.package; assert.match(pkg, /^[a-z][\w.]+$/);
  assert.ok(r.stats.sduiScreens > 300 && r.stats.nativeScreens > 50);
  const pin = r.screens.find((s) => s.id === 'login_pin_screen');
  assert.ok(pin.elements.some((e) => e.type === 'button' && e.contentDesc === 'Login'));
  assert.ok(pin.opens.includes('common-otp-screen'));
  const err = r.screens.find((s) => s.id === 'activity_error_handler');
  assert.ok(err.elements.some((e) => e.resourceId === `${pkg}:id/buttonOk` && e.text === 'Ok'), 'native id and @string resolved');
  const rows = F.toLocators(r);
  assert.equal(rows.filter((x) => checkLocator(x.strategy, x.value)).length, 0);
});
