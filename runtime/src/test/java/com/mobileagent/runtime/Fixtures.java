package com.mobileagent.runtime;

import com.mobileagent.runtime.screen.PageSourceParser;
import com.mobileagent.runtime.screen.Screen;
import com.mobileagent.runtime.screen.UiNode;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Loads saved page sources from src/test/resources/screens. */
public final class Fixtures {

    private Fixtures() {
    }

    public static String text(String name) {
        try (InputStream in = Fixtures.class.getResourceAsStream("/screens/" + name)) {
            if (in == null) throw new IllegalStateException("missing fixture " + name);
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    public static Screen screen(String file) {
        return PageSourceParser.parse(text(file));
    }

    /** A screen from android-states.xml by name. */
    public static Screen state(String name) {
        Matcher m = Pattern.compile("<screen name=\"" + Pattern.quote(name) + "\"><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></screen>").matcher(text("android-states.xml"));
        if (!m.find()) throw new IllegalStateException("missing state " + name);
        return PageSourceParser.parse(m.group(1));
    }

    public static UiNode byId(Screen s, String resourceIdSuffix) {
        return s.nodes().stream().filter(n -> n.resourceId().endsWith(resourceIdSuffix)).findFirst()
            .orElseThrow(() -> new IllegalStateException("no element with id " + resourceIdSuffix));
    }

    public static UiNode byA11y(Screen s, String a11y) {
        return s.nodes().stream().filter(n -> n.accessibilityId().equals(a11y)).findFirst()
            .orElseThrow(() -> new IllegalStateException("no element " + a11y));
    }
}
