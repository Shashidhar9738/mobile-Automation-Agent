package com.mobileagent.runtime;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertTrue;

import com.mobileagent.runtime.healing.ElementFingerprint;
import com.mobileagent.runtime.healing.FailureClassifier;
import com.mobileagent.runtime.healing.FailureClassifier.Cause;
import com.mobileagent.runtime.healing.HealingPolicy;
import com.mobileagent.runtime.healing.HealingPolicy.Decision;
import com.mobileagent.runtime.healing.HealingScorer;
import com.mobileagent.runtime.screen.Screen;
import com.mobileagent.runtime.screen.UiNode;
import org.testng.annotations.Test;

public class HealingTest {

    private final Screen v1 = Fixtures.screen("android-login-v1.xml");
    private final Screen v2 = Fixtures.screen("android-login-v2.xml");
    private final HealingPolicy policy = HealingPolicy.defaults();

    private ElementFingerprint fp(String name, String action, String idSuffix) {
        return ElementFingerprint.of(name, action, Fixtures.byId(v1, idSuffix), v1);
    }

    @Test
    public void renamedLoginButtonIsHealedAutomatically() {
        HealingScorer.Result r = HealingScorer.heal(fp("Login button", "tap", "btn_login"), v2, policy, "Tap Login");
        UiNode best = r.best().node;
        assertEquals(best.resourceId(), "com.acme.pay:id/button_sign_in", "the real Log in button, not the new Sign up button");
        assertTrue(r.best().score >= 0.85, "confidence " + r.best().score);
        assertEquals(r.decision, Decision.AUTO_RETRY, r.reason);
        assertTrue(r.candidates.size() < 2 || r.candidates.get(1).score < r.best().score - policy.minMargin);
        assertEquals(r.best().locators.get(0).value, "Log in button", "new locator suggested");
    }

    @Test
    public void renamedMobileFieldIsFoundByItsHintAndLabel() {
        HealingScorer.Result r = HealingScorer.heal(fp("Mobile number field", "type", "et_msisdn"), v2, policy, "Enter mobile number");
        assertEquals(r.best().node.resourceId(), "com.acme.pay:id/input_mobile");
        assertEquals(r.decision, Decision.AUTO_RETRY, r.reason);
    }

    @Test
    public void pinFieldIsSensitiveSoItNeedsApproval() {
        HealingScorer.Result r = HealingScorer.heal(fp("PIN field", "type", "et_pin"), v2, policy, "Enter PIN");
        assertEquals(r.best().node.resourceId(), "com.acme.pay:id/input_pin");
        assertTrue(r.sensitive);
        assertEquals(r.decision, Decision.NEEDS_APPROVAL, "never typed into automatically: " + r.reason);
    }

    @Test
    public void typingNeverHealsOntoAButton() {
        HealingScorer.Result r = HealingScorer.heal(fp("Mobile number field", "type", "et_msisdn"), v2, policy, "");
        assertTrue(r.candidates.stream().allMatch(c -> c.node.kind().acceptsText()));
    }

    @Test
    public void onAnotherScreenNothingIsGuessed() {
        HealingScorer.Result r = HealingScorer.heal(fp("Login button", "tap", "btn_login"), Fixtures.state("home"), policy, "Tap Login");
        assertTrue(r.screenSimilarity < 0.1);
        assertFalse(r.decision == Decision.AUTO_RETRY, r.reason);
    }

    @Test
    public void textInsideAClickableListRowCanBeHealedForATap() {
        // like Android Settings: the row (LinearLayout) is clickable, the text inside it is not
        Screen home = Fixtures.state("home");
        UiNode text = home.nodes().stream().filter(n -> n.text().equals("Pay merchant")).findFirst().orElseThrow();
        ElementFingerprint f = ElementFingerprint.of("Pay merchant", "tap", text, home);
        f.resourceId = "com.acme.pay:id/old_merchant_row";      // the old locator no longer exists
        HealingScorer.Result r = HealingScorer.heal(f, home, policy, "Tap Pay merchant");
        assertEquals(r.best().node.text(), "Pay merchant");
        assertTrue(r.best().score >= 0.85, "score " + r.best().score + " " + r.best().evidence);
    }

    @Test
    public void realAndroidSettingsRowsSharingOneIdAreNotConfused() {
        // captured from a real Android 13 emulator: every row title has resource-id android:id/title
        Screen s = Fixtures.screen("real-android13-settings.xml");
        UiNode net = s.nodes().stream().filter(n -> n.text().equals("Network & internet")).findFirst().orElseThrow();
        ElementFingerprint f = ElementFingerprint.of("Network & internet", "tap", net, s);
        HealingScorer.Result r = HealingScorer.heal(f, s, policy, "Tap Network & internet");
        assertEquals(r.best().node.text(), "Network & internet");
        assertEquals(r.decision, Decision.AUTO_RETRY, r.reason);
        double second = r.candidates.get(1).score;
        assertTrue(second < 0.6, "other rows must not look alike just because they share android:id/title: " + second + " " + r.candidates.get(1).evidence);
    }

    @Test
    public void unchangedElementScoresPerfectly() {
        HealingScorer.Result r = HealingScorer.heal(fp("Remember me", "tap", "cb_remember"), v2, policy, "");
        assertEquals(r.best().node.resourceId(), "com.acme.pay:id/cb_remember");
        assertTrue(r.best().score > 0.97, "score " + r.best().score);
    }

    @Test
    public void lookAlikeCandidatesNeedAPerson() {
        String xml = "<hierarchy width=\"1000\" height=\"1000\">"
            + "<android.widget.Button class=\"android.widget.Button\" resource-id=\"a:id/ok_1\" text=\"OK\" clickable=\"true\" bounds=\"[0,400][500,500]\"/>"
            + "<android.widget.Button class=\"android.widget.Button\" resource-id=\"a:id/ok_2\" text=\"OK\" clickable=\"true\" bounds=\"[500,400][1000,500]\"/></hierarchy>";
        Screen s = com.mobileagent.runtime.screen.PageSourceParser.parse(xml);
        ElementFingerprint f = new ElementFingerprint();
        f.name = "OK";
        f.text = "OK";
        f.resourceId = "a:id/ok";
        f.className = "android.widget.Button";
        f.kindFamily = "tappable";
        HealingScorer.Result r = HealingScorer.heal(f, s, policy, "");
        assertEquals(r.decision, Decision.NEEDS_APPROVAL, r.reason);
        assertTrue(r.reason.contains("look alike"), r.reason);
    }

    @Test
    public void thresholdsAreConfigurable() {
        HealingPolicy strict = HealingPolicy.defaults();
        strict.autoThreshold = 0.999;
        HealingScorer.Result r = HealingScorer.heal(fp("Login button", "tap", "btn_login"), v2, strict, "Tap Login");
        assertEquals(r.decision, Decision.NEEDS_APPROVAL);
    }

    @Test
    public void sensitiveWordsAreRecognisedInIdsAndSteps() {
        assertTrue(policy.isSensitive("btn_confirm_payment"));
        assertTrue(policy.isSensitive("sendMoneyButton"));
        assertTrue(policy.isSensitive("Enter the OTP"));
        assertTrue(policy.isSensitive("Delete account"));
        assertFalse(policy.isSensitive("Sign in"));
        assertFalse(policy.isSensitive("spinner"), "'pin' inside another word does not count");
        assertFalse(policy.isSensitive("Log in"));
    }

    // ---------------------------------------------------------------- failure classification

    @Test
    public void locatorChangeIsOnlyDiagnosedWhenTheScreenIsRight() {
        ElementFingerprint login = fp("Login button", "tap", "btn_login");
        assertEquals(FailureClassifier.classify("NoSuchElementException", "no such element", login, v2, true).cause, Cause.LOCATOR_CHANGED);
        assertEquals(FailureClassifier.classify("NoSuchElementException", "no such element", login, Fixtures.state("home"), true).cause, Cause.WRONG_SCREEN);
    }

    @Test
    public void otherCausesAreNotTreatedAsLocatorProblems() {
        ElementFingerprint login = fp("Login button", "tap", "btn_login");
        assertEquals(FailureClassifier.classify("TimeoutException", "", login, Fixtures.state("loading"), true).cause, Cause.STILL_LOADING);
        assertEquals(FailureClassifier.classify("NoSuchElementException", "", login, Fixtures.state("offline"), true).cause, Cause.NETWORK_PROBLEM);
        FailureClassifier.Diagnosis pin = FailureClassifier.classify("NoSuchElementException", "", login, Fixtures.state("pin-error-dialog"), true);
        assertEquals(pin.cause, Cause.TEST_DATA_PROBLEM);
        assertTrue(pin.evidence.contains("incorrect"));
        assertEquals(FailureClassifier.classify("NoSuchElementException", "", login, v2, false).cause, Cause.APP_CRASHED);
        assertEquals(FailureClassifier.classify("NoSuchSessionException", "A session is either terminated or not started", login, null, true).cause, Cause.SESSION_LOST);
        assertFalse(Cause.STILL_LOADING.healable());
        assertTrue(Cause.LOCATOR_CHANGED.healable());
    }

    @Test
    public void disabledElementIsReportedAsDisabled() {
        Screen home = Fixtures.state("home");
        ElementFingerprint send = ElementFingerprint.of("Send money", "tap", Fixtures.byId(home, "btn_transfer"), home);
        assertEquals(FailureClassifier.classify("ElementNotInteractableException", "", send, home, true).cause, Cause.ELEMENT_DISABLED);
    }

    /**
     * Real GLOBEX (Jetpack Compose) Home screen: the side-menu button has no name of its own, only "Hamburger icon" on its
     * child. Its description keeps that inner label, so it is found again, and nothing else is taken when it is gone.
     */
    @Test
    public void composeElementNamedOnlyByItsChildIsHealedByThatLabelAndNeverReplacedWhenGone() {
        Screen home = Fixtures.screen("android-compose-home.xml");
        UiNode menu = home.find(n -> n.clickable() && "Hamburger icon".equals(n.label())).get(0);
        ElementFingerprint f = ElementFingerprint.of("Hamburger", "tap", menu, home);
        assertTrue(f.accessibilityId.isEmpty() && f.text.isEmpty(), "the container itself has no name");
        assertEquals(f.label, "Hamburger icon");
        HealingScorer.Result same = HealingScorer.heal(f, home, policy, "Open the menu");
        assertEquals(same.decision, Decision.AUTO_RETRY, same.reason);
        assertEquals(same.candidates.get(0).node, menu);
        f.label = "Navigation drawer button";   // nothing on the screen carries this label any more
        HealingScorer.Result gone = HealingScorer.heal(f, home, policy, "Open the menu");
        assertTrue(gone.decision != Decision.AUTO_RETRY, "an unrelated element is never tapped: " + gone.reason);
    }
}
