'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseJava, stripComments, callsIn, locatorsFromAnnotation } = require('../src/core/javaParse');

test('stripComments keeps strings that look like comments', () => {
  const out = stripComments('String a = "http://x/*y*/"; // gone\n/* gone */ int b;');
  assert.match(out, /"http:\/\/x\/\*y\*\/"/);
  assert.doesNotMatch(out, /gone/);
});

test('parses package, imports, type and extends', () => {
  const j = parseJava('package a.b;\nimport x.Y;\nimport static z.W.*;\npublic class Foo extends Bar<Baz> implements Q, R { }');
  assert.equal(j.package, 'a.b');
  assert.deepEqual(j.imports, ['x.Y']);
  assert.deepEqual(j.staticImports, ['z.W.*']);
  assert.equal(j.type.name, 'Foo');
  assert.equal(j.type.extends, 'Bar');
  assert.deepEqual(j.type.implements, ['Q', 'R']);
});

test('field annotations: xpath with parentheses, quotes and @ keep their exact value', () => {
  const src = `class P {
    @FindBy(xpath = "//*[contains(@text,'a;b{c}')] | //*[@name='x']")
    private WebElement e1;
    @AndroidFindBy(accessibility = "Log" + "in") @iOSXCUITFindBy(iOSNsPredicate = "label == 'Login'") private WebElement login;
  }`;
  const j = parseJava(src);
  assert.equal(j.fields.length, 2);
  const l1 = j.fields[0].annotations.flatMap(locatorsFromAnnotation);
  assert.deepEqual(l1, [{ platform: 'any', strategy: 'xpath', value: "//*[contains(@text,'a;b{c}')] | //*[@name='x']" }]);
  const l2 = j.fields[1].annotations.flatMap(locatorsFromAnnotation);
  assert.deepEqual(l2, [
    { platform: 'android', strategy: 'accessibilityId', value: 'Login' },
    { platform: 'ios', strategy: 'iosPredicate', value: "label == 'Login'" },
  ]);
});

test('nested FindAll and Selenium how/using', () => {
  const j = parseJava(`class P {
    @AndroidFindAll({@AndroidBy(id = "a:id/x"), @AndroidBy(xpath = "//*[@text='X']")}) WebElement x;
    @FindBy(how = How.ID, using = "legacy") WebElement y;
  }`);
  assert.deepEqual(j.fields[0].annotations.flatMap(locatorsFromAnnotation).map((l) => [l.strategy, l.value, l.combinator]),
    [['id', 'a:id/x', 'any'], ['xpath', "//*[@text='X']", 'any']]);
  assert.deepEqual(j.fields[1].annotations.flatMap(locatorsFromAnnotation), [{ platform: 'any', strategy: 'id', value: 'legacy' }]);
});

test('methods: @Test detection, static flag, bodies; nested classes and initializers skipped', () => {
  const j = parseJava(`public class T extends Base {
    static { init(); }
    private static class Inner { @Test public void notMine() {} }
    @Test(priority = 1) public void A() { if (!x) { foo(); } }
    public static String helper(String s) { return s.replace("}", "{"); }
    T() { }
  }`);
  const names = j.methods.map((m) => m.name);
  assert.deepEqual(names, ['A', 'helper', 'T']);
  assert.ok(j.methods[0].annotations.some((a) => a.name === 'Test'));
  assert.equal(j.methods[1].static, true);
  assert.equal(j.methods[2].constructor, true);
});

test('By-field locators', () => {
  const j = parseJava('class P { private final By s = AppiumBy.accessibilityId("Available " + "Services"); By t = By.xpath("//a"); }');
  assert.deepEqual(j.byLocators, [
    { field: 's', strategy: 'accessibilityId', value: 'Available Services' },
    { field: 't', strategy: 'xpath', value: '//a' },
  ]);
});

test('callsIn counts qualified static calls and bare calls, ignores keywords and string contents', () => {
  const c = callsIn('if (x) { Assertion.verifyEqual(gettext(a), "foo(bar)"); account.getAmount(); }');
  assert.equal(c['Assertion.verifyEqual'], 1);
  assert.equal(c.gettext, 1);
  assert.equal(c.getAmount, 1);
  assert.equal(c.foo, undefined);
  assert.equal(c.if, undefined);
});
