package com.mobileagent.runtime;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertTrue;

import com.mobileagent.runtime.cli.Main;
import com.mobileagent.runtime.healing.ElementFingerprint;
import com.mobileagent.runtime.util.Json;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.testng.annotations.Test;

public class CliTest {

    @Test
    @SuppressWarnings("unchecked")
    public void analyzeProducesJsonTheExtensionCanRead() {
        String json = Json.write(Main.analyze(Fixtures.text("android-login-v1.xml")));
        Map<String, Object> r = (Map<String, Object>) Json.parse(json);
        assertEquals(r.get("platform"), "ANDROID");
        List<Map<String, Object>> els = (List<Map<String, Object>>) r.get("elements");
        Map<String, Object> login = els.stream().filter(e -> "Log in".equals(e.get("label"))).findFirst().orElseThrow();
        assertEquals(login.get("kind"), "Button");
        Map<String, Object> first = ((List<Map<String, Object>>) login.get("locators")).get(0);
        assertEquals(first.get("java"), "AppiumBy.accessibilityId(\"Login\")");
        assertEquals(first.get("unique"), Boolean.TRUE);
    }

    @Test
    @SuppressWarnings("unchecked")
    public void healAndClassifyRoundTripThroughJson() {
        ElementFingerprint f = ElementFingerprint.of("Login button", "tap", Fixtures.byId(Fixtures.screen("android-login-v1.xml"), "btn_login"), Fixtures.screen("android-login-v1.xml"));
        Map<String, Object> fj = new LinkedHashMap<>();
        fj.put("name", f.name); fj.put("action", f.action); fj.put("resourceId", f.resourceId); fj.put("accessibilityId", f.accessibilityId);
        fj.put("text", f.text); fj.put("className", f.className); fj.put("kindFamily", f.kindFamily); fj.put("nearbyLabel", f.nearbyLabel);
        fj.put("relX", f.relX); fj.put("relY", f.relY); fj.put("screenFingerprint", List.copyOf(f.screenFingerprint));
        Map<String, Object> heal = (Map<String, Object>) Json.parse(Json.write(Main.heal(Json.write(fj), Fixtures.text("android-login-v2.xml"), "Tap Login")));
        assertEquals(heal.get("decision"), "AUTO_RETRY");
        Map<String, Object> best = ((List<Map<String, Object>>) heal.get("candidates")).get(0);
        assertEquals(best.get("resourceId"), "com.acme.pay:id/button_sign_in");
        assertTrue(((Number) best.get("confidence")).doubleValue() >= 0.85);

        Map<String, Object> failure = new LinkedHashMap<>();
        failure.put("exceptionType", "NoSuchElementException");
        failure.put("message", "Element 'Login button' was not visible within 15 s");
        failure.put("fingerprint", fj);
        Map<String, Object> c = (Map<String, Object>) Json.parse(Json.write(Main.classify(Json.write(failure), Fixtures.text("android-login-v2.xml"))));
        assertEquals(c.get("cause"), "LOCATOR_CHANGED");
        assertEquals(c.get("healable"), Boolean.TRUE);
    }

    @Test
    public void jsonEscapingAndNumbers() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("s", "a\"b\\c\nd\u0001");
        m.put("n", 3.0);
        m.put("d", 0.25);
        String j = Json.write(m);
        assertEquals(j, "{\"s\":\"a\\\"b\\\\c\\nd\\u0001\",\"n\":3,\"d\":0.25}");
        assertEquals(Json.parse(j), Map.of("s", "a\"b\\c\nd\u0001", "n", 3.0, "d", 0.25));
    }
}
