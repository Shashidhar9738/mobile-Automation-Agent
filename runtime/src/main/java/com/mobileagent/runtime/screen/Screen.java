package com.mobileagent.runtime.screen;

import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.Predicate;
import java.util.stream.Collectors;

/** A parsed screen: all elements plus helpers to understand it. */
public final class Screen {

    private final Platform platform;
    private final int width;
    private final int height;
    private final List<UiNode> nodes;

    Screen(Platform platform, int width, int height, List<UiNode> nodes) {
        this.platform = platform;
        this.width = width;
        this.height = height;
        this.nodes = Collections.unmodifiableList(nodes);
    }

    public Platform platform() { return platform; }
    public int width() { return width; }
    public int height() { return height; }
    public List<UiNode> nodes() { return nodes; }

    /** Elements a user could see and use or read (visible, with size, and meaningful). */
    public List<UiNode> meaningful() {
        return nodes.stream()
            .filter(n -> n.visible() && n.hasArea())
            .filter(n -> n.kind().isInteractive() || n.kind() == ElementKind.LABEL && !n.text().isEmpty()
                || n.kind() == ElementKind.IMAGE && !n.accessibilityId().isEmpty()
                || n.kind() == ElementKind.LOADING || n.kind() == ElementKind.DIALOG || n.kind() == ElementKind.WEBVIEW || n.kind() == ElementKind.LIST)
            .collect(Collectors.toList());
    }

    public List<UiNode> find(Predicate<UiNode> p) {
        return nodes.stream().filter(p).collect(Collectors.toList());
    }

    public boolean isLoading() {
        return nodes.stream().anyMatch(n -> n.visible() && n.hasArea() && n.kind() == ElementKind.LOADING);
    }

    public boolean hasDialog() {
        return nodes.stream().anyMatch(n -> n.visible() && n.kind() == ElementKind.DIALOG)
            || platform == Platform.ANDROID && nodes.stream().anyMatch(n -> n.resourceId().startsWith("android:id/alertTitle") || n.resourceId().equals("android:id/message"));
    }

    /** Application package (Android) taken from the first element that has one; empty for iOS. */
    public String visibleTexts() {
        return nodes.stream().filter(n -> n.visible() && !n.text().isEmpty()).map(UiNode::text).collect(Collectors.joining(" | "));
    }

    /**
     * Stable "fingerprint" tokens of the screen: resource ids, accessibility ids and short static texts.
     * Two captures of the same screen share most tokens even if data on it changes.
     */
    public Set<String> fingerprint() {
        Set<String> tokens = new LinkedHashSet<>();
        for (UiNode n : nodes) {
            if (!n.visible()) continue;
            if (!n.resourceId().isEmpty()) tokens.add("id:" + n.resourceId());
            if (!n.accessibilityId().isEmpty()) tokens.add("a11y:" + n.accessibilityId());
            if (n.kind() == ElementKind.LABEL || n.kind() == ElementKind.BUTTON || n.kind() == ElementKind.TAB) {
                String t = n.text().trim();
                if (!t.isEmpty() && t.length() <= 40 && !t.matches(".*\\d{3,}.*")) tokens.add("text:" + t.toLowerCase(Locale.ROOT));
            }
        }
        return tokens;
    }

    /** 0..1: how similar two screens are (Jaccard similarity of their fingerprints). */
    public static double similarity(Set<String> a, Set<String> b) {
        if (a.isEmpty() && b.isEmpty()) return 1;
        Set<String> inter = new LinkedHashSet<>(a);
        inter.retainAll(b);
        Set<String> union = new LinkedHashSet<>(a);
        union.addAll(b);
        return union.isEmpty() ? 0 : (double) inter.size() / union.size();
    }
}
