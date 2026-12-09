package com.mobileagent.runtime.healing;

import com.mobileagent.runtime.screen.Screen;
import com.mobileagent.runtime.screen.UiNode;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * What we remember about an element while its locator still works: its ids, text, type, position, the label next
 * to it and the screen it was on. Used later to recognise the same element after the app changes.
 */
public final class ElementFingerprint {

    public String name = "";             // human name, e.g. "Login button"
    public String action = "tap";        // tap | type | read | check
    public String resourceId = "";
    public String accessibilityId = "";
    public String text = "";
    public String hint = "";
    public String className = "";
    public String kindFamily = "";       // input | tappable | toggle | label ...
    public String nearbyLabel = "";
    /** The element's label from INSIDE it (Jetpack Compose: a tappable container named only by its child). */
    public String label = "";
    public double relX = -1;             // centre position as fraction of screen width (0..1), -1 = unknown
    public double relY = -1;
    public Set<String> screenFingerprint = new LinkedHashSet<>();
    public String appVersion = "";

    public static ElementFingerprint of(String name, String action, UiNode n, Screen screen) {
        ElementFingerprint f = new ElementFingerprint();
        f.name = name;
        f.action = action;
        f.resourceId = n.resourceId();
        f.accessibilityId = n.accessibilityId();
        f.text = n.text();
        f.hint = n.hint();
        f.className = n.className();
        f.kindFamily = n.kind().family();
        f.nearbyLabel = n.nearbyLabel();
        if (f.accessibilityId.isEmpty() && f.text.isEmpty()) f.label = n.label();
        if (screen.width() > 0 && screen.height() > 0) {
            f.relX = (double) n.centerX() / screen.width();
            f.relY = (double) n.centerY() / screen.height();
        }
        f.screenFingerprint = screen.fingerprint();
        return f;
    }

    public Set<String> screenFingerprint() {
        return Collections.unmodifiableSet(screenFingerprint);
    }
}
