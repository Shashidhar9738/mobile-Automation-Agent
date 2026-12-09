package com.mobileagent.runtime.locator;

import com.mobileagent.runtime.screen.Platform;
import com.mobileagent.runtime.screen.Screen;
import com.mobileagent.runtime.screen.UiNode;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Suggests ways to find an element, best first, and checks on the given screen how many elements each
 * way matches. Stable native locators (accessibility id, resource id) come before XPath.
 */
public final class LocatorSuggester {

    /** Text that probably changes between runs (amounts, dates, counters, ids). */
    private static final Pattern DYNAMIC = Pattern.compile(".*(\\d{3,}|\\d+[.,]\\d+|\\d{1,2}[/:-]\\d{1,2}|[$€£₹]|\\bMAD\\b|\\bUSD\\b).*", Pattern.CASE_INSENSITIVE);

    private LocatorSuggester() {
    }

    /** One way to find an element. */
    public static final class Suggestion {
        public final String strategy;   // accessibilityId | id | androidUiAutomator | iosPredicate | iosClassChain | xpath
        public final String value;
        public final int matches;       // how many elements on this screen it matches (1 = unique)
        public final boolean stable;    // false when based on text that looks like changing data
        public final int rank;          // lower is better

        Suggestion(String strategy, String value, int matches, boolean stable, int rank) {
            this.strategy = strategy;
            this.value = value;
            this.matches = matches;
            this.stable = stable;
            this.rank = rank;
        }

        public boolean unique() {
            return matches == 1;
        }

        /** Java code for this locator, e.g. AppiumBy.accessibilityId("Login"). */
        public String javaBy() {
            String v = javaString(value);
            switch (strategy) {
                case "accessibilityId": return "AppiumBy.accessibilityId(" + v + ")";
                case "id": return "AppiumBy.id(" + v + ")";
                case "androidUiAutomator": return "AppiumBy.androidUIAutomator(" + v + ")";
                case "iosPredicate": return "AppiumBy.iOSNsPredicateString(" + v + ")";
                case "iosClassChain": return "AppiumBy.iOSClassChain(" + v + ")";
                default: return "AppiumBy.xpath(" + v + ")";
            }
        }
    }

    public static List<Suggestion> suggest(Screen screen, UiNode n) {
        List<Suggestion> out = new ArrayList<>();
        List<UiNode> all = screen.nodes();
        // an input's text is the value typed into it, so it never identifies the field
        boolean textStable = !n.text().isEmpty() && !DYNAMIC.matcher(n.text()).matches() && !n.isInput();
        String inner = n.innerAccessibilityId();
        if (!inner.isEmpty() && n.resourceId().isEmpty()) {
            // Compose: content-desc sits on a child inside the field/row -> target the element that contains it
            String attr = screen.platform() == Platform.ANDROID ? "content-desc" : "name";
            boolean anyClickable = n.clickable() && !n.isInput();   // unnamed clickable rows/buttons: class varies (View, ViewGroup...)
            String head = anyClickable ? "//*[@clickable='true']" : "//" + n.className();
            String xp = head + "[.//*[@" + attr + "=" + xpathString(inner) + "]]";
            int m = count(all, x -> (anyClickable ? x.clickable() : x.className().equals(n.className())) && hasInner(x, inner, true));
            out.add(new Suggestion("xpath", xp, m, !DYNAMIC.matcher(inner).matches(), 15));
        }
        // unnamed clickable row named by visible text inside it: when it has no inner label, or that label is shared
        if (n.clickable() && !n.isInput() && n.resourceId().isEmpty() && n.accessibilityId().isEmpty() && n.text().isEmpty()
            && (inner.isEmpty() || n.innerAccessibilityIdShared())) {
            // unnamed clickable row whose only name is visible text inside it (depends on the app language: ranked lower)
            String innerText = n.innerText();
            if (!innerText.isEmpty()) {
                String attr = screen.platform() == Platform.ANDROID ? "text" : "label";
                String xp = "//*[@clickable='true'][.//*[@" + attr + "=" + xpathString(innerText) + "]]";
                int m = count(all, x -> x.clickable() && hasInner(x, innerText, false));
                out.add(new Suggestion("xpath", xp, m, !DYNAMIC.matcher(innerText).matches(), 25));
            }
        }
        if (!n.accessibilityId().isEmpty()) {
            int m = count(all, x -> x.accessibilityId().equals(n.accessibilityId()));
            out.add(new Suggestion("accessibilityId", n.accessibilityId(), m, !DYNAMIC.matcher(n.accessibilityId()).matches(), 10));
        }
        if (screen.platform() == Platform.ANDROID) {
            if (!n.resourceId().isEmpty()) {
                int m = count(all, x -> x.resourceId().equals(n.resourceId()));
                out.add(new Suggestion("id", n.resourceId(), m, true, 20));
                if (m > 1 && !n.text().isEmpty()) {
                    int m2 = count(all, x -> x.resourceId().equals(n.resourceId()) && x.text().equals(n.text()));
                    out.add(new Suggestion("androidUiAutomator", "new UiSelector().resourceId(" + javaString(n.resourceId()) + ").text(" + javaString(n.text()) + ")", m2, textStable, 30));
                }
            }
            if (!n.text().isEmpty()) {
                int m = count(all, x -> x.text().equals(n.text()));
                out.add(new Suggestion("androidUiAutomator", "new UiSelector().text(" + javaString(n.text()) + ")", m, textStable, 40));
            }
            String xp = androidXpath(n);
            if (xp != null) out.add(new Suggestion("xpath", xp, countXpath(all, n), textStable || n.text().isEmpty(), 60));
            // inside a scrolling list: a locator that scrolls the list until the element is visible
            if (inScrollable(n) && (!n.text().isEmpty() || !n.accessibilityId().isEmpty())) {
                String sel = !n.text().isEmpty() ? "new UiSelector().text(" + javaString(n.text()) + ")" : "new UiSelector().description(" + javaString(n.accessibilityId()) + ")";
                int m = !n.text().isEmpty() ? count(all, x -> x.text().equals(n.text())) : count(all, x -> x.accessibilityId().equals(n.accessibilityId()));
                out.add(new Suggestion("androidUiAutomator", "new UiScrollable(new UiSelector().scrollable(true)).scrollIntoView(" + sel + ")", m,
                    !n.text().isEmpty() ? textStable : true, 50));
            }
        } else {
            String type = n.className();
            if (!n.text().isEmpty()) {
                int m = count(all, x -> x.className().equals(type) && x.text().equals(n.text()));
                out.add(new Suggestion("iosPredicate", "type == " + predString(type) + " AND label == " + predString(n.text()), m, textStable, 30));
                out.add(new Suggestion("iosClassChain", "**/" + type + "[`label == " + predString(n.text()) + "`]", m, textStable, 35));
            }
            String xp = iosXpath(n);
            if (xp != null) out.add(new Suggestion("xpath", xp, countXpath(all, n), textStable || n.text().isEmpty(), 60));
        }
        // unique and stable first, then by rank
        out.sort(Comparator.comparingInt((Suggestion s) -> s.unique() ? 0 : 1).thenComparingInt(s -> s.stable ? 0 : 1).thenComparingInt(s -> s.rank));
        return out;
    }

    /** true when a descendant (any depth, as XPath .//* does) has this accessibility id (byA11y) or text */
    private static boolean hasInner(UiNode n, String value, boolean byA11y) {
        for (UiNode c : n.children()) if ((byA11y ? c.accessibilityId() : c.text()).equals(value) || hasInner(c, value, byA11y)) return true;
        return false;
    }

    private static boolean inScrollable(UiNode n) {
        for (UiNode p = n.parent(); p != null; p = p.parent()) if (p.scrollable()) return true;
        return false;
    }

    private interface Match {
        boolean test(UiNode n);
    }

    private static int count(List<UiNode> all, Match m) {
        int c = 0;
        for (UiNode n : all) if (m.test(n)) c++;
        return c;
    }

    // XPath we generate always uses the most specific attribute available; count equivalently.
    private static String androidXpath(UiNode n) {
        if (!n.resourceId().isEmpty()) return "//" + n.className() + "[@resource-id=" + xpathString(n.resourceId()) + "]";
        if (!n.accessibilityId().isEmpty()) return "//" + n.className() + "[@content-desc=" + xpathString(n.accessibilityId()) + "]";
        if (!n.text().isEmpty()) return "//" + n.className() + "[@text=" + xpathString(n.text()) + "]";
        return null;
    }

    private static String iosXpath(UiNode n) {
        if (!n.accessibilityId().isEmpty()) return "//" + n.className() + "[@name=" + xpathString(n.accessibilityId()) + "]";
        if (!n.text().isEmpty()) return "//" + n.className() + "[@label=" + xpathString(n.text()) + "]";
        return null;
    }

    private static int countXpath(List<UiNode> all, UiNode n) {
        if (!n.resourceId().isEmpty()) return count(all, x -> x.className().equals(n.className()) && x.resourceId().equals(n.resourceId()));
        if (!n.accessibilityId().isEmpty()) return count(all, x -> x.className().equals(n.className()) && x.accessibilityId().equals(n.accessibilityId()));
        return count(all, x -> x.className().equals(n.className()) && x.text().equals(n.text()));
    }

    static String javaString(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            switch (c) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                default: b.append(c);
            }
        }
        return b.append('"').toString();
    }

    private static String predString(String s) {
        return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }

    /** XPath string literal; uses concat() when the value contains both quote types. */
    static String xpathString(String s) {
        if (!s.contains("'")) return "'" + s + "'";
        if (!s.contains("\"")) return "\"" + s + "\"";
        StringBuilder b = new StringBuilder("concat(");
        String[] parts = s.split("'", -1);
        for (int i = 0; i < parts.length; i++) {
            if (i > 0) b.append(", \"'\", ");
            b.append('\'').append(parts[i]).append('\'');
        }
        return b.append(')').toString();
    }

    /** true for text that probably changes between runs (timers, amounts, dates, counters, ids). */
    public static boolean looksDynamic(String text) {
        return DYNAMIC.matcher(text.toLowerCase(Locale.ROOT)).matches();
    }
}
