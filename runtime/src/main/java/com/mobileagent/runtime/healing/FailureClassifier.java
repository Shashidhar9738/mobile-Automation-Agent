package com.mobileagent.runtime.healing;

import com.mobileagent.runtime.screen.ElementKind;
import com.mobileagent.runtime.screen.Screen;
import com.mobileagent.runtime.screen.UiNode;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Decides WHY a step failed before anyone tries to heal it. Healing is only offered for LOCATOR_CHANGED;
 * every other cause is reported as what it is (a wait problem, a crash, wrong screen, bad data...).
 */
public final class FailureClassifier {

    public enum Cause {
        LOCATOR_CHANGED("The element's locator no longer matches, but the screen is the expected one", true),
        STILL_LOADING("The screen was still loading", false),
        APP_CRASHED("The app closed or crashed", false),
        SESSION_LOST("The connection to Appium/the device was lost", false),
        WRONG_SCREEN("The app is on a different screen than expected", false),
        UNEXPECTED_DIALOG("A pop-up or dialog is covering the screen", false),
        ELEMENT_DISABLED("The element is there but disabled", false),
        ELEMENT_NOT_VISIBLE("The element exists but is hidden or off-screen", false),
        NETWORK_PROBLEM("The app shows a network/connection error", false),
        TEST_DATA_PROBLEM("The app rejected the test data (e.g. invalid PIN or amount)", false),
        UNKNOWN("Could not tell why it failed", false);

        private final String explanation;
        private final boolean healable;

        Cause(String explanation, boolean healable) {
            this.explanation = explanation;
            this.healable = healable;
        }

        public String explanation() {
            return explanation;
        }

        public boolean healable() {
            return healable;
        }
    }

    private static final Pattern NETWORK = Pattern.compile(".*(no internet|network error|connection (error|failed|lost|timed out)|unable to connect|you('re| are) offline|check your (internet|connection)|server (error|unavailable)|try again later).*", Pattern.CASE_INSENSITIVE);
    private static final Pattern DATA = Pattern.compile(".*(invalid|incorrect|wrong|not valid|does not match|insufficient|exceeds|must be|required field|not allowed|blocked|expired).*", Pattern.CASE_INSENSITIVE);

    /** Result with the cause and the evidence used. */
    public static final class Diagnosis {
        public final Cause cause;
        public final String evidence;

        Diagnosis(Cause cause, String evidence) {
            this.cause = cause;
            this.evidence = evidence;
        }
    }

    /**
     * @param exceptionType   simple class name of the exception (e.g. NoSuchElementException, TimeoutException)
     * @param exceptionText   its message
     * @param fp              fingerprint of the element the step wanted (may be null)
     * @param screen          the current screen (null when the page source could not be read)
     * @param appInForeground false when the app under test is no longer in front (crash/backgrounded)
     */
    public static Diagnosis classify(String exceptionType, String exceptionText, ElementFingerprint fp, Screen screen, boolean appInForeground) {
        String type = exceptionType == null ? "" : exceptionType;
        String msg = exceptionText == null ? "" : exceptionText.toLowerCase(Locale.ROOT);
        if (type.contains("NoSuchSession") || msg.contains("session is either terminated") || msg.contains("instrumentation process is not running")
            || type.contains("UnreachableBrowser") || msg.contains("connection refused")) {
            return new Diagnosis(Cause.SESSION_LOST, "Appium reported: " + firstLine(exceptionText));
        }
        if (!appInForeground) {
            return new Diagnosis(Cause.APP_CRASHED, "The app under test is not in the foreground any more.");
        }
        if (screen == null) {
            return new Diagnosis(Cause.UNKNOWN, "The screen could not be read.");
        }
        String texts = screen.visibleTexts();
        if (screen.isLoading()) {
            return new Diagnosis(Cause.STILL_LOADING, "A loading indicator is visible.");
        }
        List<UiNode> alerts = screen.find(n -> n.visible() && n.kind() == ElementKind.LABEL && NETWORK.matcher(n.text()).matches());
        if (!alerts.isEmpty()) {
            return new Diagnosis(Cause.NETWORK_PROBLEM, "Screen says: \"" + alerts.get(0).text() + "\"");
        }
        if (screen.hasDialog()) {
            List<UiNode> dataMsgs = screen.find(n -> n.visible() && !n.text().isEmpty() && DATA.matcher(n.text()).matches());
            if (!dataMsgs.isEmpty()) {
                return new Diagnosis(Cause.TEST_DATA_PROBLEM, "Screen says: \"" + dataMsgs.get(0).text() + "\"");
            }
            return new Diagnosis(Cause.UNEXPECTED_DIALOG, "A dialog is shown: " + trim(texts, 160));
        }
        List<UiNode> dataMsgs = screen.find(n -> n.visible() && n.kind() == ElementKind.LABEL && DATA.matcher(n.text()).matches());
        if (fp != null) {
            // is the element there under the same ids but disabled/hidden?
            List<UiNode> same = screen.find(n -> !fp.resourceId.isEmpty() && n.resourceId().equals(fp.resourceId)
                || !fp.accessibilityId.isEmpty() && n.accessibilityId().equals(fp.accessibilityId));
            if (!same.isEmpty()) {
                UiNode n = same.get(0);
                if (!n.enabled()) return new Diagnosis(Cause.ELEMENT_DISABLED, "'" + fp.name + "' is on screen but disabled.");
                if (!n.visible() || !n.hasArea()) return new Diagnosis(Cause.ELEMENT_NOT_VISIBLE, "'" + fp.name + "' exists but is not visible (may need scrolling).");
            }
            double sim = fp.screenFingerprint.isEmpty() ? 1 : Screen.similarity(fp.screenFingerprint, screen.fingerprint());
            if (!dataMsgs.isEmpty()) {
                return new Diagnosis(Cause.TEST_DATA_PROBLEM, "Screen says: \"" + dataMsgs.get(0).text() + "\"");
            }
            if (sim < 0.3) {
                return new Diagnosis(Cause.WRONG_SCREEN, String.format(Locale.ROOT, "Only %.0f%% of the expected screen's elements are present. Visible: %s", sim * 100, trim(texts, 160)));
            }
            if (type.contains("NoSuchElement") || type.contains("Timeout") || msg.contains("not visible within")) {
                return new Diagnosis(Cause.LOCATOR_CHANGED, String.format(Locale.ROOT, "The screen matches the expected one (%.0f%% similar) but '%s' was not found by its locator.", sim * 100, fp.name));
            }
        }
        if (!dataMsgs.isEmpty()) {
            return new Diagnosis(Cause.TEST_DATA_PROBLEM, "Screen says: \"" + dataMsgs.get(0).text() + "\"");
        }
        return new Diagnosis(Cause.UNKNOWN, firstLine(exceptionText));
    }

    private static String firstLine(String s) {
        if (s == null) return "";
        int i = s.indexOf('\n');
        return i < 0 ? s : s.substring(0, i);
    }

    private static String trim(String s, int max) {
        return s.length() <= max ? s : s.substring(0, max) + "…";
    }

    static String joinTexts(List<UiNode> nodes) {
        return nodes.stream().map(UiNode::text).collect(Collectors.joining(", "));
    }
}
