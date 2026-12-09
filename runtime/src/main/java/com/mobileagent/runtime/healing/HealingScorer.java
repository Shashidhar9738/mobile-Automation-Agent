package com.mobileagent.runtime.healing;

import com.mobileagent.runtime.locator.LocatorSuggester;
import com.mobileagent.runtime.screen.ElementKind;
import com.mobileagent.runtime.screen.Screen;
import com.mobileagent.runtime.screen.UiNode;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Finds the element on the current screen that is most likely the one a broken locator was looking for.
 * Every candidate gets a 0..1 confidence from weighted evidence; only evidence that exists in the fingerprint counts.
 */
public final class HealingScorer {

    private static final double W_ID = 0.30;
    private static final double W_A11Y = 0.25;
    private static final double W_TEXT = 0.20;
    private static final double W_CLASS = 0.08;
    private static final double W_POSITION = 0.10;
    private static final double W_LABEL = 0.07;

    private HealingScorer() {
    }

    /** One possible replacement. */
    public static final class Candidate {
        public final UiNode node;
        public final double score;
        public final Map<String, Double> evidence;
        public final List<LocatorSuggester.Suggestion> locators;

        Candidate(UiNode node, double score, Map<String, Double> evidence, List<LocatorSuggester.Suggestion> locators) {
            this.node = node;
            this.score = score;
            this.evidence = evidence;
            this.locators = locators;
        }
    }

    /** Result of a healing attempt. */
    public static final class Result {
        public final List<Candidate> candidates;    // best first (max 5)
        public final double screenSimilarity;       // 0..1: is this still the expected screen?
        public final boolean sensitive;
        public final HealingPolicy.Decision decision;
        public final String reason;

        Result(List<Candidate> candidates, double screenSimilarity, boolean sensitive, HealingPolicy.Decision decision, String reason) {
            this.candidates = candidates;
            this.screenSimilarity = screenSimilarity;
            this.sensitive = sensitive;
            this.decision = decision;
            this.reason = reason;
        }

        public Candidate best() {
            return candidates.isEmpty() ? null : candidates.get(0);
        }
    }

    /** True when `inner` is `outer` or inside it. */
    static boolean isWithin(UiNode inner, UiNode outer) {
        for (UiNode p = inner; p != null; p = p.parent()) if (p == outer) return true;
        return false;
    }

    public static Result heal(ElementFingerprint fp, Screen screen, HealingPolicy policy, String stepText) {
        double screenSim = fp.screenFingerprint.isEmpty() ? 1 : Screen.similarity(fp.screenFingerprint, screen.fingerprint());
        List<Candidate> scored = new ArrayList<>();
        for (UiNode n : screen.nodes()) {
            if (!n.visible() || !n.hasArea()) continue;
            if (!compatible(fp, n)) continue;
            Map<String, Double> ev = new LinkedHashMap<>();
            double score = score(fp, n, screen, ev);
            if (score > 0.05) scored.add(new Candidate(n, round(score), ev, null));
        }
        scored.sort(Comparator.comparingDouble((Candidate c) -> -c.score));
        // a tappable container and the labelled child inside it are ONE element on screen (Compose): keep the one the
        // action needs (the tappable one for a tap) so they do not look like two equally good, different elements
        List<Candidate> merged = new ArrayList<>();
        for (Candidate c : scored) {
            Candidate kin = merged.stream().filter(m -> isWithin(c.node, m.node) || isWithin(m.node, c.node)).findFirst().orElse(null);
            if (kin == null) { merged.add(c); continue; }
            boolean wantTap = !"type".equals(fp.action);
            if (wantTap && c.node.clickable() && !kin.node.clickable() && c.score >= kin.score - 0.15) merged.set(merged.indexOf(kin), new Candidate(c.node, Math.max(c.score, kin.score), c.evidence, null));
        }
        scored = merged;
        List<Candidate> top = new ArrayList<>();
        for (Candidate c : scored.subList(0, Math.min(5, scored.size()))) {
            top.add(new Candidate(c.node, c.score, c.evidence, LocatorSuggester.suggest(screen, c.node)));
        }
        // only the element's own id part counts ("com.acme.pay:id/btn_login" -> "btn_login"): an app package such as
        // "...pay" must not make every element look like a payment
        String localId = fp.resourceId.substring(fp.resourceId.indexOf('/') + 1);
        boolean sensitive = policy.isSensitive(fp.name, fp.text, fp.accessibilityId, fp.label, localId, stepText);
        if (top.isEmpty()) {
            return new Result(top, screenSim, sensitive, HealingPolicy.Decision.STOP, "No element on the screen resembles '" + fp.name + "'.");
        }
        double best = top.get(0).score;
        double second = top.size() > 1 ? top.get(1).score : 0;
        HealingPolicy.Decision d = policy.decide(best, second, sensitive);
        if (screenSim < 0.3 && d == HealingPolicy.Decision.AUTO_RETRY) {
            d = HealingPolicy.Decision.NEEDS_APPROVAL;     // the screen itself looks different: don't guess automatically
        }
        String reason;
        switch (d) {
            case AUTO_RETRY:
                reason = String.format(Locale.ROOT, "Very likely the same element (confidence %.0f%%, next best %.0f%%).", best * 100, second * 100);
                break;
            case NEEDS_APPROVAL:
                reason = sensitive ? "Possible match, but this is a sensitive action (" + fp.name + "), so a person must approve."
                    : best - second < policy.minMargin ? String.format(Locale.ROOT, "Two or more elements look alike (%.0f%% vs %.0f%%). Please choose.", best * 100, second * 100)
                    : screenSim < 0.3 ? "The screen looks different from when the test last passed. Please check before using this match."
                    : String.format(Locale.ROOT, "Possible match (confidence %.0f%%). Please confirm.", best * 100);
                break;
            default:
                reason = String.format(Locale.ROOT, "No convincing match (best %.0f%%). The test is reported as failed.", best * 100);
        }
        return new Result(top, screenSim, sensitive, d, reason);
    }

    /** Hard filters: a "type" action needs an input; a tap needs something tappable and enabled. */
    private static boolean compatible(ElementFingerprint fp, UiNode n) {
        ElementKind k = n.kind();
        switch (fp.action) {
            case "type":
                return k.acceptsText();
            case "tap":
            case "check":
                // in lists the clickable thing is the row; tapping its text works, so a clickable parent counts
                return k.isInteractive() || k == ElementKind.IMAGE || n.clickable() || clickableAncestor(n, 3);
            case "read":
                return !n.text().isEmpty() || !n.accessibilityId().isEmpty();
            default:
                return true;
        }
    }

    /**
     * score = 0.65 x identity + 0.35 x context.
     * identity (who it is): resource id, accessibility id, text/hint. The strongest signal counts most, so a renamed id
     *   does not hide an unchanged text: identity = 0.7 x best + 0.3 x weighted mean.
     * context (where/what it is): element type, position, the label next to it. Never enough on its own.
     */
    private static boolean clickableAncestor(UiNode n, int levels) {
        UiNode p = n.parent();
        for (int i = 0; i < levels && p != null; i++, p = p.parent()) {
            if (p.clickable() && p.enabled()) return true;
        }
        return false;
    }

    private static double score(ElementFingerprint fp, UiNode n, Screen screen, Map<String, Double> ev) {
        double idSum = 0;
        double idW = 0;
        double idBest = 0;
        double ctxSum = 0;
        double ctxW = 0;
        if (!fp.resourceId.isEmpty()) {
            double s = idSimilarity(fp.resourceId, n.resourceId());
            long shared = n.resourceId().isEmpty() ? 0 : screen.nodes().stream().filter(x -> x.resourceId().equals(n.resourceId())).count();
            if (shared > 1) {
                // an id shared by many elements (e.g. every list row's "android:id/title") does not say WHICH one it is:
                // it only supports the match, it does not identify it
                ev.put("resource id (shared by " + shared + ")", round(s));
                ctxSum += W_CLASS * s; ctxW += W_CLASS;
            } else {
                ev.put("resource id", round(s));
                idSum += W_ID * s; idW += W_ID; idBest = Math.max(idBest, s);
            }
        }
        if (!fp.accessibilityId.isEmpty()) {
            double s = Math.max(textSimilarity(fp.accessibilityId, n.accessibilityId()), 0.8 * textSimilarity(fp.accessibilityId, n.text()));
            ev.put("accessibility id", round(s));
            idSum += W_A11Y * s; idW += W_A11Y; idBest = Math.max(idBest, s);
        }
        if (!fp.text.isEmpty() || !fp.hint.isEmpty()) {
            double s = Math.max(textSimilarity(fp.text, n.text()), Math.max(0.9 * textSimilarity(fp.text, n.accessibilityId()), textSimilarity(fp.hint, n.hint())));
            ev.put("text", round(s));
            idSum += W_TEXT * s; idW += W_TEXT; idBest = Math.max(idBest, s);
        }
        if (!fp.label.isEmpty() && fp.accessibilityId.isEmpty() && fp.text.isEmpty()) {
            // Compose: the element has no name of its own, only the label of its child ("Hamburger icon" inside a View)
            double s = textSimilarity(fp.label, n.label());
            ev.put("label inside it", round(s));
            idSum += W_A11Y * s; idW += W_A11Y; idBest = Math.max(idBest, s);
        }
        if (!fp.className.isEmpty()) {
            double s = fp.className.equals(n.className()) ? 1 : fp.kindFamily.equals(n.kind().family()) ? 0.7 : 0;
            ev.put("element type", round(s));
            ctxSum += W_CLASS * s; ctxW += W_CLASS;
        }
        if (fp.relX >= 0 && screen.width() > 0) {
            double dx = fp.relX - (double) n.centerX() / screen.width();
            double dy = fp.relY - (double) n.centerY() / screen.height();
            double s = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / 0.5);
            ev.put("position", round(s));
            ctxSum += W_POSITION * s; ctxW += W_POSITION;
        }
        if (!fp.nearbyLabel.isEmpty()) {
            double s = textSimilarity(fp.nearbyLabel, n.nearbyLabel());
            ev.put("label next to it", round(s));
            ctxSum += W_LABEL * s; ctxW += W_LABEL;
        }
        if (idW == 0) return 0;                                   // nothing that identifies the element: never guess
        double identity = 0.7 * idBest + 0.3 * (idSum / idW);
        double context = ctxW == 0 ? identity : ctxSum / ctxW;
        double score = 0.65 * identity + 0.35 * context;
        if (identity < 0.3) score *= 0.5;                         // type/position alone are never enough
        if (!n.enabled()) {
            score *= 0.8;
            ev.put("disabled (penalty)", 0.8);
        }
        return score;
    }

    /** "com.app:id/btn_login" vs "com.app:id/login_button" -> token overlap of the part after ":id/". */
    static double idSimilarity(String a, String b) {
        if (a.isEmpty() || b.isEmpty()) return 0;
        if (a.equals(b)) return 1;
        String sa = a.substring(a.indexOf('/') + 1);
        String sb = b.substring(b.indexOf('/') + 1);
        if (sa.equalsIgnoreCase(sb)) return 0.95;
        return 0.9 * Math.max(jaccard(tokens(sa), tokens(sb)), ratio(norm(sa), norm(sb)) - 0.15);
    }

    static double textSimilarity(String a, String b) {
        if (a == null || b == null || a.isEmpty() || b.isEmpty()) return 0;
        if (a.equals(b)) return 1;
        String na = norm(a);
        String nb = norm(b);
        if (na.equals(nb)) return 0.95;
        return Math.max(0.9 * jaccard(tokens(a), tokens(b)), 0.85 * ratio(na, nb));
    }

    static Set<String> tokens(String s) {
        String spaced = s.replaceAll("([a-z])([A-Z])", "$1 $2").toLowerCase(Locale.ROOT);
        Set<String> out = Arrays.stream(spaced.split("[^\\p{L}\\p{N}]+")).filter(t -> !t.isEmpty())
            .filter(t -> !STOP.contains(t)).collect(Collectors.toCollection(LinkedHashSet::new));
        return out;
    }

    private static final Set<String> STOP = new LinkedHashSet<>(Arrays.asList("btn", "button", "txt", "text", "lbl", "label", "iv", "img", "et", "tv", "view", "the", "a", "an"));

    static double jaccard(Set<String> a, Set<String> b) {
        if (a.isEmpty() || b.isEmpty()) return 0;
        Set<String> i = new LinkedHashSet<>(a);
        i.retainAll(b);
        Set<String> u = new LinkedHashSet<>(a);
        u.addAll(b);
        return (double) i.size() / u.size();
    }

    static String norm(String s) {
        return s.toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}]", "");
    }

    /** 1 - Levenshtein distance / longer length. */
    static double ratio(String a, String b) {
        if (a.isEmpty() && b.isEmpty()) return 1;
        int[] prev = new int[b.length() + 1];
        int[] cur = new int[b.length() + 1];
        for (int j = 0; j <= b.length(); j++) prev[j] = j;
        for (int i = 1; i <= a.length(); i++) {
            cur[0] = i;
            for (int j = 1; j <= b.length(); j++) {
                int cost = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
                cur[j] = Math.min(Math.min(cur[j - 1] + 1, prev[j] + 1), prev[j - 1] + cost);
            }
            int[] t = prev;
            prev = cur;
            cur = t;
        }
        return 1 - (double) prev[b.length()] / Math.max(a.length(), b.length());
    }

    private static double round(double v) {
        return Math.round(v * 1000) / 1000.0;
    }
}
