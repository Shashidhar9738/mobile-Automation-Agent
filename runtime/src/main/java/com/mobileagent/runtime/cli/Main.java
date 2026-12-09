package com.mobileagent.runtime.cli;

import com.mobileagent.runtime.healing.ElementFingerprint;
import com.mobileagent.runtime.healing.FailureClassifier;
import com.mobileagent.runtime.healing.HealingPolicy;
import com.mobileagent.runtime.healing.HealingScorer;
import com.mobileagent.runtime.locator.LocatorSuggester;
import com.mobileagent.runtime.screen.PageSourceParser;
import com.mobileagent.runtime.screen.Screen;
import com.mobileagent.runtime.screen.UiNode;
import com.mobileagent.runtime.util.Json;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;

/**
 * Command line used by the VS Code extension (JSON in, JSON out):
 *   analyze  &lt;page-source.xml&gt;                      -> screen elements with kinds and ranked locators
 *   heal     &lt;fingerprint.json&gt; &lt;page-source.xml&gt; [step text] -> replacement candidates + decision
 *   classify &lt;failure.json&gt; [page-source.xml]         -> why a step failed
 */
public final class Main {

    private Main() {
    }

    public static void main(String[] args) throws IOException {
        PrintStream out = new PrintStream(System.out, true, StandardCharsets.UTF_8.name());
        try {
            if (args.length < 2) throw new IllegalArgumentException("Usage: analyze <page.xml> | heal <fingerprint.json> <page.xml> [step] | classify <failure.json> [page.xml]");
            switch (args[0]) {
                case "analyze": out.println(Json.write(analyze(read(args[1])))); break;
                case "heal": out.println(Json.write(heal(read(args[1]), read(args[2]), args.length > 3 ? args[3] : ""))); break;
                case "classify": out.println(Json.write(classify(read(args[1]), args.length > 2 ? read(args[2]) : null))); break;
                case "capture": out.println(Json.write(capture(args))); break;
                default: throw new IllegalArgumentException("Unknown command " + args[0]);
            }
        } catch (RuntimeException | IOException e) {
            Map<String, Object> err = new LinkedHashMap<>();
            err.put("error", e.getMessage());
            out.println(Json.write(err));
            System.exit(2);
        }
    }

    /** capture &lt;appiumUrl&gt; &lt;outDir&gt; &lt;name&gt; [android|ios] [udid] -> saves name.xml + name.png, returns the analysis. */
    static Map<String, Object> capture(String[] args) throws IOException {
        if (args.length < 4) throw new IllegalArgumentException("Usage: capture <appiumUrl> <outDir> <name> [android|ios] [udid]");
        com.mobileagent.runtime.device.ScreenCapture.Capture c;
        try {
            c = new com.mobileagent.runtime.device.ScreenCapture(args[1]).captureCurrentScreen(args.length > 4 ? args[4] : "android", args.length > 5 ? args[5] : "");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("Capture interrupted", e);
        }
        java.nio.file.Path dir = Paths.get(args[2]);
        com.mobileagent.runtime.device.ScreenCapture.save(c, dir, args[3]);
        Map<String, Object> r = analyze(c.pageSource);
        r.put("device", c.deviceInfo);
        r.put("sourceFile", dir.resolve(args[3] + ".xml").toAbsolutePath().toString());
        r.put("screenshotFile", dir.resolve(args[3] + ".png").toAbsolutePath().toString());
        return r;
    }

    private static String read(String path) throws IOException {
        return new String(Files.readAllBytes(Paths.get(path)), StandardCharsets.UTF_8);
    }

    public static Map<String, Object> analyze(String xml) {
        Screen s = PageSourceParser.parse(xml);
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("platform", s.platform());
        r.put("width", s.width());
        r.put("height", s.height());
        r.put("loading", s.isLoading());
        r.put("dialog", s.hasDialog());
        r.put("fingerprint", new ArrayList<>(s.fingerprint()));
        List<Object> els = new ArrayList<>();
        for (UiNode n : s.meaningful()) els.add(node(s, n));
        r.put("elements", els);
        r.put("totalNodes", s.nodes().size());
        return r;
    }

    static Map<String, Object> node(Screen s, UiNode n) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("index", n.index());
        m.put("kind", n.kind().label());
        m.put("label", n.label());
        m.put("class", n.className());
        m.put("resourceId", n.resourceId());
        m.put("accessibilityId", n.accessibilityId());
        m.put("text", n.text());
        m.put("hint", n.hint());
        m.put("nearbyLabel", n.nearbyLabel());
        m.put("enabled", n.enabled());
        m.put("bounds", List.of(n.x(), n.y(), n.width(), n.height()));
        List<Object> locs = new ArrayList<>();
        for (LocatorSuggester.Suggestion sg : LocatorSuggester.suggest(s, n)) locs.add(suggestion(sg));
        m.put("locators", locs);
        return m;
    }

    static Map<String, Object> suggestion(LocatorSuggester.Suggestion sg) {
        Map<String, Object> l = new LinkedHashMap<>();
        l.put("strategy", sg.strategy);
        l.put("value", sg.value);
        l.put("matches", sg.matches);
        l.put("unique", sg.unique());
        l.put("stable", sg.stable);
        l.put("java", sg.javaBy());
        return l;
    }

    @SuppressWarnings("unchecked")
    static ElementFingerprint fingerprint(Map<String, Object> j) {
        ElementFingerprint f = new ElementFingerprint();
        f.name = str(j, "name");
        f.action = str(j, "action").isEmpty() ? "tap" : str(j, "action");
        f.resourceId = str(j, "resourceId");
        f.accessibilityId = str(j, "accessibilityId");
        f.text = str(j, "text");
        f.hint = str(j, "hint");
        f.className = str(j, "className");
        f.kindFamily = str(j, "kindFamily");
        f.nearbyLabel = str(j, "nearbyLabel");
        f.label = str(j, "label");
        f.relX = j.get("relX") instanceof Number ? ((Number) j.get("relX")).doubleValue() : -1;
        f.relY = j.get("relY") instanceof Number ? ((Number) j.get("relY")).doubleValue() : -1;
        if (j.get("screenFingerprint") instanceof List) f.screenFingerprint = new LinkedHashSet<>((List<String>) j.get("screenFingerprint"));
        return f;
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> heal(String fingerprintJson, String xml, String step) {
        ElementFingerprint f = fingerprint((Map<String, Object>) Json.parse(fingerprintJson));
        Screen s = PageSourceParser.parse(xml);
        HealingScorer.Result r = HealingScorer.heal(f, s, HealingPolicy.defaults(), step);
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("decision", r.decision);
        m.put("decisionLabel", r.decision.label());
        m.put("reason", r.reason);
        m.put("sensitive", r.sensitive);
        m.put("screenSimilarity", r.screenSimilarity);
        List<Object> cands = new ArrayList<>();
        for (HealingScorer.Candidate c : r.candidates) {
            Map<String, Object> cm = node(s, c.node);
            cm.put("confidence", c.score);
            cm.put("evidence", c.evidence);
            cands.add(cm);
        }
        m.put("candidates", cands);
        return m;
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> classify(String failureJson, String xml) {
        Map<String, Object> j = (Map<String, Object>) Json.parse(failureJson);
        ElementFingerprint f = j.get("fingerprint") instanceof Map ? fingerprint((Map<String, Object>) j.get("fingerprint")) : null;
        Screen s = xml == null ? null : PageSourceParser.parse(xml);
        boolean fg = !(j.get("appInForeground") instanceof Boolean) || (Boolean) j.get("appInForeground");
        FailureClassifier.Diagnosis d = FailureClassifier.classify(str(j, "exceptionType"), str(j, "message"), f, s, fg);
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("cause", d.cause);
        m.put("explanation", d.cause.explanation());
        m.put("healable", d.cause.healable());
        m.put("evidence", d.evidence);
        return m;
    }

    private static String str(Map<String, Object> j, String k) {
        Object v = j.get(k);
        return v == null ? "" : String.valueOf(v);
    }
}
