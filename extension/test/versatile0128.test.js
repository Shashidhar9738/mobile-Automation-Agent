// 0.10.28: more phrasings understood, one answer reused across test cases, plain-language failures
const test = require('node:test');
const assert = require('node:assert');
const U = require('../src/gen/understand');
const RUN = require('../src/run/runner');

const parts = (t) => U.splitCompound(t).map((p) => { const a = U.parseAction(p, {}); return `${a.action}:${a.target || a.value || ''}`; });

test('everyday phrasings become actions the generators already write', () => {
  assert.deepEqual(parts('Search for Send money'), ['type:Search']);
  assert.equal(U.parseAction('Search for Send money', {}).value, 'Send money');
  assert.deepEqual(parts('Swipe banners'), ['swipe:left']);
  assert.deepEqual(parts('Pull to refresh'), ['swipe:down']);
  assert.deepEqual(parts('Select India from the Country dropdown'), ['tap:Country', 'tap:India']);
  assert.deepEqual(parts('Enter accept T&C'), ['check:Terms and conditions']);
  assert.deepEqual(parts('Accept the terms and conditions'), ['check:Terms and conditions']);
  assert.deepEqual(parts('Logout'), ['tap:Logout']);
  for (const t of ['Search for Send money', 'Swipe banners', 'Logout']) assert.equal(U.parseAction(t, {}).category, U.CATEGORY.INTERPRETED, `${t} is shown as interpreted`);
});

test('an answer to a step is reused for the same step wording in another test case', () => {
  assert.equal(U.normStep('3. Confirm with PIN.'), U.normStep('confirm with PIN'));
  const tc = { key: 'k2', id: 'TC_2', fields: { title: 't', steps: 'Tap Pay\n3. Confirm with PIN.', expected: '"Done" text is shown' } };
  const a = U.analyzeCase(tc, { client: { steps: { [U.normStep('Confirm with PIN.')]: 'Tap Confirm' } }, case: {} }, {});
  assert.equal(a.ready, true);
  assert.deepEqual([a.steps[1].action, a.steps[1].target, a.steps[1].reusedAnswer], ['tap', 'Confirm', true]);
  assert.match(a.steps[1].note, /Answered in another test case/);
  const own = U.analyzeCase(tc, { client: { steps: { 'confirm with pin': 'Tap Confirm' } }, case: { 'check:step2': 'Tap OK' } }, {});
  assert.equal(own.steps[1].target, 'OK', 'the test case\'s own answer wins');
  const unk = U.analyzeCase({ key: 'k3', id: 'TC_3', fields: { title: 't', steps: 'Tap Pay\nopen it.', expected: '"Done" text is shown' } }, { client: { steps: { 'open it': 'Tap Wallets' } }, case: {} }, {});
  assert.equal(unk.steps[1].target, 'Wallets');
});

test('failures are explained in plain words; only "session never started" is marked safe to retry by itself', () => {
  const sess = RUN.explainFailure({ type: 'org.openqa.selenium.SessionNotCreatedException', message: 'Could not start a new session.' });
  assert.deepEqual([sess.infra, sess.noStepRan], [true, true]);
  const lost = RUN.explainFailure({ type: 'org.openqa.selenium.NoSuchSessionException', message: 'invalid session id' });
  assert.equal(lost.infra, true); assert.ok(!lost.noStepRan, 'a lost connection mid-test is never retried automatically');
  assert.match(RUN.explainFailure({ type: 'org.openqa.selenium.NoSuchElementException', message: 'Element "Send money" not found' }).text, /"Send money" was not found/);
  assert.match(RUN.explainFailure({ type: 'org.openqa.selenium.TimeoutException', message: 'Expected condition failed: waiting for "Home" (tried for 15 second(s))' }).text, /Waited 15 s but "Home" did not appear/);
  assert.match(RUN.explainFailure({ type: 'java.lang.AssertionError', message: 'Welcome is displayed expected [true] but found [false]' }).text, /A check failed/);
  assert.equal(RUN.explainFailure({ type: 'java.lang.IllegalStateException', message: 'something odd' }), null);
  const xml = `<testng-results><suite><test><class name="a.B"><test-method name="t1" status="FAIL" duration-ms="5"><exception class="org.openqa.selenium.SessionNotCreatedException"><message><![CDATA[Could not start a new session]]></message></exception></test-method></class></test></suite></testng-results>`;
  assert.equal(RUN.parseTestngResults(xml).tests[0].error.plain.noStepRan, true);
});

test('servers the cloud phone could not reach through the tunnel are named (VPN off)', () => {
  const log = [
    'INFO\tYou can start testing now',
    'ERROR\tError Response context canceled for http request from host 10.1.2.3:9911\t{"tunnelID": "1"}',
    'ERROR\tError Response dial tcp 10.1.2.3:9911: i/o timeout for http request from host 10.1.2.3:9911\t{"tunnelID": "1"}',
    'ERROR\tError Response dial tcp 10.1.2.3:9911: i/o timeout for http request from host 10.1.2.3:9911\t{"tunnelID": "1"}',
    'ERROR\tError Response dial tcp uat.example.test:443: connect: connection refused for http request\t{}',
  ].join('\n');
  assert.deepEqual(RUN.tunnelUnreachable(log), [{ host: '10.1.2.3:9911', count: 2 }, { host: 'uat.example.test:443', count: 1 }]);
  assert.deepEqual(RUN.tunnelUnreachable('INFO\tYou can start testing now'), []);
});

test('requests that reached the server but got no answer are named (server slow / login back-end down)', () => {
  const log = 'INFO\tTunnel ID: 1\nERROR\tError Response context canceled for http request from host 10.1.2.3:9911\t{"tunnelID": "1"}\n';
  assert.deepEqual(RUN.tunnelNoAnswer(log), [{ host: '10.1.2.3:9911', count: 1 }]);
  assert.deepEqual(RUN.tunnelUnreachable(log), [], 'not a VPN problem: the server was reached');
});

test('the app\'s own error message on the failure screen is picked out', () => {
  const xml = '<hierarchy><android.widget.TextView text="Iniciar sesión" /><android.widget.TextView text="Error" /><android.widget.TextView text="Something went wrong" /><android.widget.Button text="Ok" /></hierarchy>';
  assert.equal(RUN.appMessage(xml), 'Error - Something went wrong');
  assert.equal(RUN.appMessage('<hierarchy><android.widget.TextView text="PIN incorrecto. Le quedan 2 intentos" /></hierarchy>'), 'PIN incorrecto. Le quedan 2 intentos');
  assert.equal(RUN.appMessage('<hierarchy><android.widget.TextView text="Enviar dinero" /></hierarchy>'), null);
});
