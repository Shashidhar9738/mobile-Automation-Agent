package com.mobileagent.runtime.healing;

import com.mobileagent.runtime.locator.LocatorSuggester;
import com.mobileagent.runtime.screen.PageSourceParser;
import com.mobileagent.runtime.screen.Screen;
import com.mobileagent.runtime.util.Json;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Self-healing while tests run. Called by a generated test framework when every locator of an element failed.
 * 1. Finds out WHY (FailureClassifier) — only a changed locator is healed.
 * 2. Scores every element on the current screen against the element's fingerprint (HealingScorer).
 * 3. AUTO_RETRY: returns the replacement so the test can continue. Otherwise returns nothing and the test fails.
 * Every attempt is written to target/healing/ (JSON + screenshot + the screen's element tree) for a person to approve or reject in the agent.
 * Fingerprints come from src/test/resources/healing/fingerprints.json (written by the agent from captured screens).
 */
public final class LiveHealer {

    private static final String FINGERPRINTS = "healing/fingerprints.json";
    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss-SSS");
    private static Map<String, Object> fingerprints;

    private LiveHealer() {
    }

    /** What the test should do next. */
    public static final class Outcome {
        public final String decision;      // AUTO_RETRY | NEEDS_APPROVAL | STOP | NOT_A_LOCATOR_PROBLEM | NO_FINGERPRINT
        public final String strategy;      // replacement (only for AUTO_RETRY)
        public final String value;
        public final double confidence;
        public final String explanation;
        public final Path record;

        Outcome(String decision, String strategy, String value, double confidence, String explanation, Path record) {
            this.decision = decision;
            this.strategy = strategy;
            this.value = value;
            this.confidence = confidence;
            this.explanation = explanation;
            this.record = record;
        }

        public boolean healed() {
            return "AUTO_RETRY".equals(decision) && strategy != null;
        }
    }

    /**
     * @param elementName   the Locator's name (key in fingerprints.json)
     * @param action        tap | type | read | check
     * @param pageSource    driver.getPageSource()
     * @param screenshot    PNG bytes (may be null)
     * @param exceptionType simple name of the exception that ended the search
     * @param triedLocators human-readable list of the locators that failed
     * @param testName      current test (may be empty)
     */
    @SuppressWarnings("unchecked")
    public static synchronized Outcome attempt(String elementName, String action, String pageSource, byte[] screenshot,
                                               String exceptionType, String triedLocators, String testName) {
        Map<String, Object> rec = new LinkedHashMap<>();
        rec.put("time", LocalDateTime.now().toString());
        rec.put("element", elementName);
        rec.put("action", action);
        rec.put("test", testName == null ? "" : testName);
        rec.put("failedLocators", triedLocators);
        rec.put("status", "pending");
        Object raw = loadFingerprints().get(elementName);
        if (!(raw instanceof Map)) {
            rec.put("decision", "NO_FINGERPRINT");
            rec.put("explanation", "No fingerprint was captured for '" + elementName + "', so it cannot be recognised again. Capture its screen in the agent.");
            Path p = write(rec, screenshot, pageSource);
            return new Outcome("NO_FINGERPRINT", null, null, 0, (String) rec.get("explanation"), p);
        }
        ElementFingerprint fp = fromJson((Map<String, Object>) raw, elementName, action);
        Object repoKey = ((Map<String, Object>) raw).get("repoKey");
        if (repoKey != null) rec.put("repoKey", String.valueOf(repoKey));   // exact element in the agent's locator repository
        Screen screen;
        try {
            screen = PageSourceParser.parse(pageSource);
        } catch (IllegalArgumentException e) {
            screen = null;
        }
        FailureClassifier.Diagnosis dx = FailureClassifier.classify(exceptionType, "", fp, screen, true);
        rec.put("cause", dx.cause.name());
        rec.put("causeExplanation", dx.cause.explanation());
        rec.put("evidence", dx.evidence);
        if (!dx.cause.healable() || screen == null) {
            rec.put("decision", "NOT_A_LOCATOR_PROBLEM");
            rec.put("explanation", "Not healed: " + dx.cause.explanation() + ". " + dx.evidence);
            Path p = write(rec, screenshot, pageSource);
            return new Outcome("NOT_A_LOCATOR_PROBLEM", null, null, 0, (String) rec.get("explanation"), p);
        }
        HealingScorer.Result r = HealingScorer.heal(fp, screen, HealingPolicy.defaults(), testName);
        rec.put("decision", r.decision.name());
        rec.put("explanation", r.reason);
        rec.put("sensitive", r.sensitive);
        rec.put("screenSimilarity", r.screenSimilarity);
        List<Object> cands = new ArrayList<>();
        for (HealingScorer.Candidate c : r.candidates) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("label", c.node.label());
            m.put("kind", c.node.kind().label());
            m.put("confidence", c.score);
            m.put("evidence", c.evidence);
            List<Object> locs = new ArrayList<>();
            for (LocatorSuggester.Suggestion s : c.locators) {
                Map<String, Object> l = new LinkedHashMap<>();
                l.put("strategy", s.strategy);
                l.put("value", s.value);
                l.put("unique", s.unique());
                locs.add(l);
            }
            m.put("locators", locs);
            cands.add(m);
        }
        rec.put("candidates", cands);
        HealingScorer.Candidate best = r.best();
        LocatorSuggester.Suggestion use = null;
        if (r.decision == HealingPolicy.Decision.AUTO_RETRY && best != null) {
            use = best.locators.stream().filter(LocatorSuggester.Suggestion::unique).findFirst().orElse(null);
        }
        if (use != null) {
            rec.put("replacement", Map.of("strategy", use.strategy, "value", use.value));
        }
        Path p = write(rec, screenshot, pageSource);
        return use == null
            ? new Outcome(r.decision.name(), null, null, best == null ? 0 : best.score, r.reason, p)
            : new Outcome("AUTO_RETRY", use.strategy, use.value, best.score, r.reason, p);
    }

    @SuppressWarnings("unchecked")
    private static ElementFingerprint fromJson(Map<String, Object> j, String name, String action) {
        ElementFingerprint f = new ElementFingerprint();
        f.name = name;
        f.action = action;
        f.resourceId = str(j.get("resourceId"));
        f.accessibilityId = str(j.get("accessibilityId"));
        f.text = str(j.get("text"));
        f.hint = str(j.get("hint"));
        f.className = str(j.get("className"));
        f.kindFamily = str(j.get("kindFamily"));
        f.nearbyLabel = str(j.get("nearbyLabel"));
        f.label = str(j.get("label"));
        f.relX = j.get("relX") instanceof Number ? ((Number) j.get("relX")).doubleValue() : -1;
        f.relY = j.get("relY") instanceof Number ? ((Number) j.get("relY")).doubleValue() : -1;
        if (j.get("screenFingerprint") instanceof List) f.screenFingerprint = new LinkedHashSet<>((List<String>) j.get("screenFingerprint"));
        return f;
    }

    private static String str(Object o) {
        return o == null ? "" : String.valueOf(o);
    }

    @SuppressWarnings("unchecked")
    private static synchronized Map<String, Object> loadFingerprints() {
        if (fingerprints != null) return fingerprints;
        fingerprints = new LinkedHashMap<>();
        try (InputStream in = LiveHealer.class.getClassLoader().getResourceAsStream(FINGERPRINTS)) {
            if (in != null) {
                Object o = Json.parse(new String(in.readAllBytes(), StandardCharsets.UTF_8));
                if (o instanceof Map) fingerprints = (Map<String, Object>) o;
            }
        } catch (IOException | IllegalArgumentException e) {
            fingerprints = new LinkedHashMap<>();
        }
        return fingerprints;
    }

    private static Path write(Map<String, Object> rec, byte[] screenshot, String pageSource) {
        try {
            Path dir = Paths.get("target", "healing");
            Files.createDirectories(dir);
            String base = LocalDateTime.now().format(STAMP) + "-" + String.valueOf(rec.get("element")).replaceAll("[^A-Za-z0-9]+", "_").toLowerCase(Locale.ROOT);
            if (screenshot != null) {
                Files.write(dir.resolve(base + ".png"), screenshot);
                rec.put("screenshot", base + ".png");
            }
            // the screen as it was when the element was not found: compared with the recorded screen in the agent
            if (pageSource != null && !pageSource.isEmpty()) {
                Files.write(dir.resolve(base + ".xml"), pageSource.getBytes(StandardCharsets.UTF_8));
                rec.put("pageSource", base + ".xml");
            }
            Path file = dir.resolve(base + ".json");
            Files.write(file, Json.write(rec).getBytes(StandardCharsets.UTF_8));
            return file;
        } catch (IOException e) {
            return null;
        }
    }
}
