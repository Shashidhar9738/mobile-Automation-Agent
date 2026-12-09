package com.mobileagent.runtime.screen;

import com.mobileagent.runtime.locator.LocatorSuggester;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/** One element of a screen, read from Appium's page source. Platform differences are normalised here. */
public final class UiNode {

    final int index;
    final String className;
    final String resourceId;
    final String accessibilityId;
    final String text;
    final String hint;
    final int x;
    final int y;
    final int width;
    final int height;
    final boolean enabled;
    final boolean visible;
    final boolean clickable;
    final boolean focusable;
    final boolean checkable;
    final boolean checked;
    final boolean scrollable;
    final boolean password;
    final int depth;
    final UiNode parent;
    final List<UiNode> children = new ArrayList<>();
    final int siblingIndex;
    ElementKind kind;

    UiNode(Builder b) {
        this.index = b.index;
        this.className = b.className;
        this.resourceId = b.resourceId;
        this.accessibilityId = b.accessibilityId;
        this.text = b.text;
        this.hint = b.hint;
        this.x = b.x;
        this.y = b.y;
        this.width = b.width;
        this.height = b.height;
        this.enabled = b.enabled;
        this.visible = b.visible;
        this.clickable = b.clickable;
        this.focusable = b.focusable;
        this.checkable = b.checkable;
        this.checked = b.checked;
        this.scrollable = b.scrollable;
        this.password = b.password;
        this.depth = b.depth;
        this.parent = b.parent;
        this.siblingIndex = b.siblingIndex;
    }

    public int index() { return index; }
    public String className() { return className; }
    /** Short class name: "android.widget.Button" -> "Button", "XCUIElementTypeButton" -> "Button". */
    public String shortClass() {
        String s = className.substring(className.lastIndexOf('.') + 1);
        return s.startsWith("XCUIElementType") ? s.substring("XCUIElementType".length()) : s;
    }
    public String resourceId() { return resourceId; }
    public String accessibilityId() { return accessibilityId; }
    public String text() { return text; }
    public String hint() { return hint; }
    public int x() { return x; }
    public int y() { return y; }
    public int width() { return width; }
    public int height() { return height; }
    public int centerX() { return x + width / 2; }
    public int centerY() { return y + height / 2; }
    public boolean enabled() { return enabled; }
    public boolean visible() { return visible; }
    public boolean clickable() { return clickable; }
    public boolean checkable() { return checkable; }
    public boolean checked() { return checked; }
    public boolean scrollable() { return scrollable; }
    public boolean password() { return password; }
    public int depth() { return depth; }
    public UiNode parent() { return parent; }
    public List<UiNode> children() { return Collections.unmodifiableList(children); }
    public ElementKind kind() { return kind; }

    /** The most human-readable label for the element (text, then accessibility id, then hint, then resource id name). */
    public String label() {
        if (isInput()) {
            // an input's text is what the user typed: name it by its own/inner label or hint instead
            if (!accessibilityId.isEmpty()) return accessibilityId;
            String inner = innerAccessibilityId();
            if (!inner.isEmpty()) return inner;
            if (!hint.isEmpty()) return hint;
            String innerText = innerText();
            if (!innerText.isEmpty()) return innerText;
            if (!resourceId.isEmpty()) return resourceId.substring(resourceId.indexOf('/') + 1);
            return text;
        }
        // changing text (a countdown like "29:37" on a Resend button) is a poor name when a stable label exists
        if (!text.isEmpty() && !(LocatorSuggester.looksDynamic(text) && !accessibilityId.isEmpty())) return text;
        if (!accessibilityId.isEmpty()) return accessibilityId;
        if (!text.isEmpty()) return text;
        if (!hint.isEmpty()) return hint;
        if (!resourceId.isEmpty()) return resourceId.substring(resourceId.indexOf('/') + 1);
        if (clickable) {
            // unnamed clickable container (Compose): named by the label inside it - unless several rows share that
            // label (apps reuse e.g. content-desc="Next" on every option); then the visible text inside names it
            String inner = innerAccessibilityId();
            String innerText = innerText();
            if (!inner.isEmpty() && (innerText.isEmpty() || !innerAccessibilityIdShared())) return inner;
            return innerText.isEmpty() ? inner : innerText.trim();
        }
        return "";
    }

    /** Text field or password field (its text is user input, not a stable name). */
    public boolean isInput() {
        return kind == ElementKind.TEXT_FIELD || kind == ElementKind.PASSWORD_FIELD;
    }

    /**
     * Accessibility id of the closest descendant (up to 3 levels) when this node has none itself.
     * Jetpack Compose often puts the content-desc on a non-interactive child inside the EditText/clickable row.
     */
    public String innerAccessibilityId() {
        if (!accessibilityId.isEmpty()) return "";
        return findInner(this, 0, true);
    }

    /** true when another clickable element on the same screen contains the same inner accessibility id. */
    public boolean innerAccessibilityIdShared() {
        String inner = innerAccessibilityId();
        if (inner.isEmpty()) return false;
        UiNode root = this;
        while (root.parent != null) root = root.parent;
        return countClickableWithInner(root, inner) > 1;
    }

    private static int countClickableWithInner(UiNode n, String a11y) {
        int c = n.clickable && a11y.equals(n.innerAccessibilityId()) ? 1 : 0;
        for (UiNode k : n.children) c += countClickableWithInner(k, a11y);
        return c;
    }

    /** Text of the closest descendant (up to 3 levels), e.g. a placeholder TextView inside a Compose text field. */
    public String innerText() {
        return findInner(this, 0, false);
    }

    private static String findInner(UiNode n, int level, boolean a11y) {
        if (level >= 3) return "";
        for (UiNode c : n.children) {
            String v = a11y ? c.accessibilityId : c.text;
            if (!v.isEmpty()) return v;
        }
        for (UiNode c : n.children) {
            String v = findInner(c, level + 1, a11y);
            if (!v.isEmpty()) return v;
        }
        return "";
    }

    /** Text of the closest visible label before this element on the same parent (e.g. "Amount" above an input). */
    public String nearbyLabel() {
        if (parent == null) return "";
        List<UiNode> sib = parent.children;
        for (int i = sib.indexOf(this) - 1; i >= 0; i--) {
            UiNode s = sib.get(i);
            if (s.kind == ElementKind.LABEL && !s.text.isEmpty()) return s.text;
        }
        return "";
    }

    public boolean hasArea() { return width > 0 && height > 0; }

    @Override
    public String toString() {
        return String.format(Locale.ROOT, "%s[%s]", shortClass(), label());
    }

    static final class Builder {
        int index;
        String className = "";
        String resourceId = "";
        String accessibilityId = "";
        String text = "";
        String hint = "";
        int x;
        int y;
        int width;
        int height;
        boolean enabled = true;
        boolean visible = true;
        boolean clickable;
        boolean focusable;
        boolean checkable;
        boolean checked;
        boolean scrollable;
        boolean password;
        int depth;
        UiNode parent;
        int siblingIndex;
    }
}
