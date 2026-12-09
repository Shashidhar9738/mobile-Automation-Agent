package com.mobileagent.runtime.healing;

import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Configurable self-healing rules.
 * - confidence >= autoThreshold and clearly better than the runner-up: retry automatically (still logged for review)
 * - confidence >= approvalThreshold: suggest, a person approves
 * - below: stop and report
 * Sensitive actions (payments, transfers, OTP, deletion, account changes...) are never healed automatically.
 */
public final class HealingPolicy {

    public double autoThreshold = 0.85;
    public double approvalThreshold = 0.60;
    /** The best candidate must beat the second best by at least this much to count as certain. */
    public double minMargin = 0.10;
    public final Set<String> sensitiveWords = new LinkedHashSet<>(Arrays.asList(
        "pay", "payment", "transfer", "send money", "withdraw", "deposit", "purchase", "buy", "checkout", "confirm payment",
        "delete", "remove", "close account", "deactivate", "cancel subscription", "reset", "otp", "one time", "pin", "password",
        "authorize", "authorise", "biometric"));

    public enum Decision {
        AUTO_RETRY("Healed automatically (logged for review)"),
        NEEDS_APPROVAL("Suggested — needs a person to approve"),
        STOP("Not healed — reported");

        private final String label;

        Decision(String label) {
            this.label = label;
        }

        public String label() {
            return label;
        }
    }

    public static HealingPolicy defaults() {
        return new HealingPolicy();
    }

    /** True when the element or the test step looks like a sensitive/irreversible action. */
    public boolean isSensitive(String... texts) {
        for (String t : texts) {
            if (t == null) continue;
            String s = " " + t.replaceAll("([a-z])([A-Z])", "$1 $2").toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}]+", " ") + " ";
            for (String w : sensitiveWords) {
                if (s.contains(" " + w + " ") || s.contains(" " + w + "s ")) return true;
            }
        }
        return false;
    }

    public Decision decide(double best, double second, boolean sensitive) {
        if (best < approvalThreshold) return Decision.STOP;
        boolean certain = best >= autoThreshold && best - second >= minMargin;
        if (certain && !sensitive) return Decision.AUTO_RETRY;
        return Decision.NEEDS_APPROVAL;
    }

    public Set<String> sensitiveWords() {
        return Collections.unmodifiableSet(sensitiveWords);
    }
}
