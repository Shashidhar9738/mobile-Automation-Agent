package com.mobileagent.runtime;

import static org.testng.Assert.assertEquals;
import static org.testng.Assert.assertFalse;
import static org.testng.Assert.assertNotNull;
import static org.testng.Assert.assertTrue;

import com.mobileagent.runtime.healing.LiveHealer;
import com.mobileagent.runtime.util.Json;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Map;
import org.testng.annotations.Test;

public class LiveHealerTest {

    @Test
    @SuppressWarnings("unchecked")
    public void renamedButtonIsHealedAndRecordedForReview() throws Exception {
        LiveHealer.Outcome o = LiveHealer.attempt("Login button", "tap", Fixtures.text("android-login-v2.xml"), new byte[] {1, 2, 3},
            "NoSuchElementException", "[By.accessibilityId: Login]", "loginTest");
        assertTrue(o.healed(), o.explanation);
        assertEquals(o.strategy, "accessibilityId");
        assertEquals(o.value, "Log in button");
        assertNotNull(o.record);
        Map<String, Object> rec = (Map<String, Object>) Json.parse(new String(Files.readAllBytes(o.record), StandardCharsets.UTF_8));
        assertEquals(rec.get("status"), "pending", "a person still reviews automatic healing");
        assertEquals(rec.get("cause"), "LOCATOR_CHANGED");
        assertEquals(((Map<String, Object>) rec.get("replacement")).get("value"), "Log in button");
        assertTrue(Files.exists(o.record.resolveSibling(String.valueOf(rec.get("screenshot")))), "screenshot kept");
        // D66: the screen's element tree at the failure is kept too, for the "then and now" comparison
        assertTrue(Files.exists(o.record.resolveSibling(String.valueOf(rec.get("pageSource")))), "page source kept");
        assertEquals(new String(Files.readAllBytes(o.record.resolveSibling(String.valueOf(rec.get("pageSource")))), StandardCharsets.UTF_8), Fixtures.text("android-login-v2.xml"));
    }

    @Test
    public void loadingScreenIsNotTreatedAsALocatorChange() {
        String loading = Fixtures.text("android-states.xml").replaceAll("(?s).*<screen name=\"loading\"><!\\[CDATA\\[(.*?)\\]\\]></screen>.*", "$1");
        LiveHealer.Outcome o = LiveHealer.attempt("Login button", "tap", loading, null, "TimeoutException", "", "");
        assertFalse(o.healed());
        assertEquals(o.decision, "NOT_A_LOCATOR_PROBLEM");
        assertTrue(o.explanation.contains("loading"), o.explanation);
    }

    @Test
    public void elementWithoutFingerprintIsReportedNotGuessed() {
        LiveHealer.Outcome o = LiveHealer.attempt("Unknown thing", "tap", Fixtures.text("android-login-v2.xml"), null, "NoSuchElementException", "", "");
        assertFalse(o.healed());
        assertEquals(o.decision, "NO_FINGERPRINT");
    }
}
