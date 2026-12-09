package com.mobileagent.runtime;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertTrue;
import static org.testng.Assert.expectThrows;

import com.mobileagent.runtime.locator.LocatorSuggester;
import com.mobileagent.runtime.screen.ElementKind;
import com.mobileagent.runtime.screen.PageSourceParser;
import com.mobileagent.runtime.screen.Platform;
import com.mobileagent.runtime.screen.Screen;
import com.mobileagent.runtime.screen.UiNode;
import java.util.List;
import java.util.stream.Collectors;
import org.testng.annotations.Test;

public class ScreenTest {

    @Test
    public void androidElementsAreClassifiedInPlainTerms() {
        Screen s = Fixtures.screen("android-login-v1.xml");
        assertEquals(s.platform(), Platform.ANDROID);
        assertEquals(s.width(), 1080);
        assertEquals(Fixtures.byId(s, "et_msisdn").kind(), ElementKind.TEXT_FIELD);
        assertEquals(Fixtures.byId(s, "et_pin").kind(), ElementKind.PASSWORD_FIELD);
        assertEquals(Fixtures.byId(s, "cb_remember").kind(), ElementKind.CHECKBOX);
        assertEquals(Fixtures.byId(s, "btn_login").kind(), ElementKind.BUTTON);
        assertEquals(Fixtures.byId(s, "tv_forgot").kind(), ElementKind.BUTTON, "tappable text is a button");
        assertEquals(Fixtures.byId(s, "title").kind(), ElementKind.LABEL);
        assertEquals(Fixtures.byId(s, "logo").kind(), ElementKind.IMAGE);
        assertEquals(Fixtures.byId(s, "et_msisdn").nearbyLabel(), "Mobile number", "label above a field is found");
        assertEquals(Fixtures.byId(s, "et_pin").nearbyLabel(), "PIN");
        assertEquals(Fixtures.byId(s, "et_msisdn").hint(), "e.g. 0612345678");
        List<String> meaningful = s.meaningful().stream().map(UiNode::label).collect(Collectors.toList());
        assertTrue(meaningful.contains("Log in"));
        assertFalse(meaningful.contains(""), "containers without meaning are left out");
    }

    @Test
    public void iosSourceIsNormalisedToTheSameModel() {
        Screen s = Fixtures.screen("ios-login.xml");
        assertEquals(s.platform(), Platform.IOS);
        assertEquals(s.width(), 390, "size taken from the application element");
        UiNode field = Fixtures.byA11y(s, "msisdn_field");
        assertEquals(field.kind(), ElementKind.TEXT_FIELD);
        assertEquals(field.hint(), "e.g. 0612345678");
        assertEquals(field.nearbyLabel(), "Mobile number");
        assertEquals(Fixtures.byA11y(s, "pin_field").kind(), ElementKind.PASSWORD_FIELD);
        assertEquals(Fixtures.byA11y(s, "remember_switch").kind(), ElementKind.SWITCH);
        assertEquals(Fixtures.byA11y(s, "login_button").kind(), ElementKind.BUTTON);
        assertEquals(Fixtures.byA11y(s, "login_button").text(), "Log in");
        assertFalse(s.isLoading(), "an invisible spinner does not count as loading");
    }

    @Test
    public void screenStates() {
        assertTrue(Fixtures.state("loading").isLoading());
        assertTrue(Fixtures.state("pin-error-dialog").hasDialog());
        Screen home = Fixtures.state("home");
        assertEquals(Fixtures.byId(home, "services").kind(), ElementKind.LIST);
        assertEquals(Fixtures.byA11y(home, "Pay merchant").kind(), ElementKind.LIST_ITEM);
        assertFalse(Fixtures.byId(home, "btn_transfer").enabled());
    }

    @Test
    public void sameScreenIsRecognisedAfterAnUpdateAndDifferentScreensAreNot() {
        Screen v1 = Fixtures.screen("android-login-v1.xml");
        Screen v2 = Fixtures.screen("android-login-v2.xml");
        Screen home = Fixtures.state("home");
        assertTrue(Screen.similarity(v1.fingerprint(), v2.fingerprint()) > 0.5, "login v1 vs v2");
        assertTrue(Screen.similarity(v1.fingerprint(), home.fingerprint()) < 0.1, "login vs home");
        assertFalse(v1.fingerprint().stream().anyMatch(t -> t.contains("4.2.0")), "changing numbers are not part of the fingerprint");
    }

    @Test
    public void locatorsPreferStableUniqueNativeStrategies() {
        Screen s = Fixtures.screen("android-login-v1.xml");
        List<LocatorSuggester.Suggestion> login = LocatorSuggester.suggest(s, Fixtures.byId(s, "btn_login"));
        assertEquals(login.get(0).strategy, "accessibilityId");
        assertEquals(login.get(0).value, "Login");
        assertTrue(login.get(0).unique());
        assertEquals(login.get(0).javaBy(), "AppiumBy.accessibilityId(\"Login\")");
        List<LocatorSuggester.Suggestion> pin = LocatorSuggester.suggest(s, Fixtures.byId(s, "et_pin"));
        assertEquals(pin.get(0).strategy, "id");
        assertEquals(pin.get(0).value, "com.acme.pay:id/et_pin");
        List<LocatorSuggester.Suggestion> version = LocatorSuggester.suggest(s, Fixtures.byId(s, "tv_version"));
        assertTrue(version.stream().filter(x -> x.strategy.equals("androidUiAutomator")).noneMatch(x -> x.stable), "text with version numbers is marked unstable");
        assertEquals(version.get(0).strategy, "id", "so the id comes first");

        Screen ios = Fixtures.screen("ios-login.xml");
        List<LocatorSuggester.Suggestion> btn = LocatorSuggester.suggest(ios, Fixtures.byA11y(ios, "login_button"));
        assertEquals(btn.get(0).javaBy(), "AppiumBy.accessibilityId(\"login_button\")");
        assertTrue(btn.stream().anyMatch(x -> x.strategy.equals("iosPredicate") && x.value.equals("type == \"XCUIElementTypeButton\" AND label == \"Log in\"")));
    }

    @Test
    public void itemsInScrollingListsGetASelfScrollingLocator() {
        Screen home = Fixtures.state("home");
        UiNode item = home.nodes().stream().filter(n -> n.text().equals("Pay merchant")).findFirst().orElseThrow();
        List<LocatorSuggester.Suggestion> sg = LocatorSuggester.suggest(home, item);
        assertTrue(sg.stream().anyMatch(x -> x.value.equals("new UiScrollable(new UiSelector().scrollable(true)).scrollIntoView(new UiSelector().text(\"Pay merchant\"))") && x.unique()));
        UiNode outside = Fixtures.byId(home, "greeting");
        assertTrue(LocatorSuggester.suggest(home, outside).stream().noneMatch(x -> x.value.contains("UiScrollable")), "not for elements outside lists");
    }

    @Test
    public void duplicateLocatorsAreReportedAsNotUnique() {
        String xml = "<hierarchy width=\"100\" height=\"100\">"
            + "<android.widget.Button class=\"android.widget.Button\" resource-id=\"a:id/ok\" text=\"OK\" clickable=\"true\" bounds=\"[0,0][50,50]\"/>"
            + "<android.widget.Button class=\"android.widget.Button\" resource-id=\"a:id/ok\" text=\"OK\" clickable=\"true\" bounds=\"[50,50][100,100]\"/></hierarchy>";
        Screen s = PageSourceParser.parse(xml);
        List<LocatorSuggester.Suggestion> sg = LocatorSuggester.suggest(s, s.nodes().get(0));
        assertTrue(sg.stream().noneMatch(LocatorSuggester.Suggestion::unique));
        assertEquals(sg.get(0).matches, 2);
    }

    @Test
    public void unsafeXmlIsRejected() {
        String xxe = "<?xml version=\"1.0\"?><!DOCTYPE x [<!ENTITY e SYSTEM \"file:///c:/windows/win.ini\">]><hierarchy>&e;</hierarchy>";
        expectThrows(IllegalArgumentException.class, () -> PageSourceParser.parse(xxe));
        expectThrows(IllegalArgumentException.class, () -> PageSourceParser.parse("not xml"));
    }

    /** Real Jetpack Compose login (GLOBEX Sah): content-desc sits on a non-editable child inside each EditText. */
    @Test
    public void composeFieldsAreNamedAndFoundByTheLabelInsideThem() {
        Screen s = Fixtures.screen("android-compose-login.xml");
        List<UiNode> inputs = s.find(n -> n.isInput());
        assertEquals(inputs.size(), 2);
        UiNode mobile = inputs.get(0), pin = inputs.get(1);
        assertEquals(mobile.label(), "Username", "named by its inner label, not by the typed number");
        assertEquals(pin.label(), "Password");
        List<LocatorSuggester.Suggestion> m = LocatorSuggester.suggest(s, mobile);
        assertEquals(m.get(0).value, "//android.widget.EditText[.//*[@content-desc='Username']]");
        assertTrue(m.get(0).unique() && m.get(0).stable);
        assertTrue(m.stream().filter(x -> x.value.contains("0900000000")).noneMatch(x -> x.stable), "the typed value is never a stable locator");
        assertEquals(LocatorSuggester.suggest(s, pin).get(0).value, "//android.widget.EditText[.//*[@content-desc='Password']]");
    }

    @Test
    public void unnamedClickableContainerIsAButtonNamedByItsInnerLabel() {
        Screen s = Fixtures.screen("android-compose-login.xml");
        List<UiNode> signIn = s.find(n -> n.clickable() && "Next".equals(n.label()));
        assertEquals(signIn.size(), 1, "one Sign in button (the clickable parent), not parent + child");
        assertEquals(signIn.get(0).kind(), ElementKind.BUTTON);
        assertEquals(LocatorSuggester.suggest(s, signIn.get(0)).get(0).value, "//*[@clickable='true'][.//*[@content-desc='Next']]");
        assertEquals(Fixtures.byA11y(s, "Login").kind(), ElementKind.LABEL, "the welcome title is still just text");

        Screen home = Fixtures.screen("android-compose-home.xml");
        UiNode menu = home.find(n -> n.clickable() && "Hamburger icon".equals(n.label())).get(0);
        assertEquals(menu.kind(), ElementKind.BUTTON);
        assertEquals(LocatorSuggester.suggest(home, menu).get(0).value, "//*[@clickable='true'][.//*[@content-desc='Hamburger icon']]");
    }

    /** Real OTP screen: the Resend button shows a countdown ("29:37"); it is named by its stable label instead. */
    @Test
    public void buttonWithCountdownTextIsNamedByItsStableLabel() {
        Screen s = Fixtures.screen("android-compose-otp.xml");
        UiNode resend = Fixtures.byA11y(s, "Resend OTP");
        assertEquals(resend.label(), "Resend OTP");
        assertEquals(Fixtures.byA11y(s, "Verification").label(), Fixtures.byA11y(s, "Verification").text(), "ordinary text still wins");
    }

    /** Real Send Money screen: each option is an unnamed clickable row whose only name is the visible text inside it. */
    @Test
    public void clickableRowNamedOnlyByInnerTextIsAButtonFoundByThatText() {
        Screen s = Fixtures.screen("android-compose-send-money.xml");
        List<UiNode> rows = s.find(n -> n.clickable() && n.kind() == ElementKind.BUTTON && n.label().contains("التحويل عبر"));
        assertEquals(rows.size(), 3, "by mobile number, by account name, by QR");
        for (UiNode r : rows) {
            LocatorSuggester.Suggestion best = LocatorSuggester.suggest(s, r).get(0);
            assertTrue(best.value.startsWith("//*[@clickable='true'][.//*[@text="), best.value);
            assertTrue(best.unique() && best.stable, best.value);
        }
    }
}
