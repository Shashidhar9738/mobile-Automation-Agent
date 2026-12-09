package com.mobileagent.runtime.screen;

import java.io.IOException;
import java.io.StringReader;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.parsers.ParserConfigurationException;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NamedNodeMap;
import org.w3c.dom.Node;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;

/** Reads Appium page source (UiAutomator2 for Android, XCUITest for iOS) into a {@link Screen}. */
public final class PageSourceParser {

    private static final Pattern BOUNDS = Pattern.compile("\\[(-?\\d+),(-?\\d+)\\]\\[(-?\\d+),(-?\\d+)\\]");

    private PageSourceParser() {
    }

    public static Screen parse(String xml) {
        Document doc = read(xml);
        Element root = doc.getDocumentElement();
        Platform platform = root.getTagName().startsWith("XCUIElementType") || root.getElementsByTagName("XCUIElementTypeApplication").getLength() > 0
            || root.getTagName().equals("AppiumAUT") ? Platform.IOS : Platform.ANDROID;
        List<UiNode> nodes = new ArrayList<>();
        int width = intAttr(root, "width", 0);
        int height = intAttr(root, "height", 0);
        for (Element child : childElements(root)) {
            walk(child, null, 0, 0, platform, nodes);
        }
        if (root.getTagName().startsWith("XCUIElementType")) {     // iOS source whose root is the application itself
            nodes.clear();
            walk(root, null, 0, 0, platform, nodes);
        }
        if ((width == 0 || height == 0) && !nodes.isEmpty()) {
            for (UiNode n : nodes) {
                width = Math.max(width, n.x + n.width);
                height = Math.max(height, n.y + n.height);
            }
        }
        for (UiNode n : nodes) {
            n.kind = ElementKind.classify(n);
        }
        return new Screen(platform, width, height, nodes);
    }

    private static void walk(Element e, UiNode parent, int depth, int siblingIndex, Platform platform, List<UiNode> out) {
        UiNode.Builder b = new UiNode.Builder();
        b.index = out.size();
        b.depth = depth;
        b.parent = parent;
        b.siblingIndex = siblingIndex;
        if (platform == Platform.ANDROID) {
            b.className = firstNonEmpty(attr(e, "class"), e.getTagName());
            b.resourceId = attr(e, "resource-id");
            b.accessibilityId = attr(e, "content-desc");
            b.text = attr(e, "text");
            b.hint = attr(e, "hint");
            b.enabled = bool(e, "enabled", true);
            b.visible = bool(e, "displayed", true);
            b.clickable = bool(e, "clickable", false) || bool(e, "long-clickable", false);
            b.focusable = bool(e, "focusable", false);
            b.checkable = bool(e, "checkable", false);
            b.checked = bool(e, "checked", false);
            b.scrollable = bool(e, "scrollable", false);
            b.password = bool(e, "password", false);
            Matcher m = BOUNDS.matcher(attr(e, "bounds"));
            if (m.matches()) {
                b.x = Integer.parseInt(m.group(1));
                b.y = Integer.parseInt(m.group(2));
                b.width = Integer.parseInt(m.group(3)) - b.x;
                b.height = Integer.parseInt(m.group(4)) - b.y;
            }
        } else {
            b.className = firstNonEmpty(attr(e, "type"), e.getTagName());
            String name = attr(e, "name");
            String label = attr(e, "label");
            String value = attr(e, "value");
            b.accessibilityId = name;
            b.text = !label.isEmpty() ? label : value;
            b.hint = attr(e, "placeholderValue");
            b.enabled = bool(e, "enabled", true);
            b.visible = bool(e, "visible", true);
            // iOS marks static text "accessible" too, so tappability comes from the element type (or "hittable" when present)
            b.clickable = bool(e, "hittable", false) || b.className.matches("XCUIElementType(Button|Cell|Link|Switch|TextField|SecureTextField|SearchField|Tab|SegmentedControl|MenuItem|Key)");
            b.checkable = b.className.endsWith("Switch") || b.className.endsWith("CheckBox");
            b.checked = "1".equals(value) && b.checkable;
            b.scrollable = b.className.endsWith("ScrollView") || b.className.endsWith("Table") || b.className.endsWith("CollectionView");
            b.password = b.className.endsWith("SecureTextField");
            b.x = intAttr(e, "x", 0);
            b.y = intAttr(e, "y", 0);
            b.width = intAttr(e, "width", 0);
            b.height = intAttr(e, "height", 0);
        }
        UiNode node = new UiNode(b);
        if (parent != null) {
            parent.children.add(node);
        }
        out.add(node);
        int i = 0;
        for (Element child : childElements(e)) {
            walk(child, node, depth + 1, i++, platform, out);
        }
    }

    private static Document read(String xml) {
        try {
            DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
            f.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
            f.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            f.setExpandEntityReferences(false);
            DocumentBuilder db = f.newDocumentBuilder();
            db.setErrorHandler(null);
            return db.parse(new InputSource(new StringReader(xml)));
        } catch (ParserConfigurationException | SAXException | IOException e) {
            throw new IllegalArgumentException("This is not a valid Appium page source (XML): " + e.getMessage(), e);
        }
    }

    private static List<Element> childElements(Element e) {
        List<Element> list = new ArrayList<>();
        for (Node n = e.getFirstChild(); n != null; n = n.getNextSibling()) {
            if (n.getNodeType() == Node.ELEMENT_NODE) {
                list.add((Element) n);
            }
        }
        return list;
    }

    static String attr(Element e, String name) {
        NamedNodeMap a = e.getAttributes();
        Node n = a.getNamedItem(name);
        return n == null ? "" : n.getNodeValue();
    }

    private static boolean bool(Element e, String name, boolean def) {
        String v = attr(e, name);
        return v.isEmpty() ? def : "true".equalsIgnoreCase(v) || "1".equals(v);
    }

    private static int intAttr(Element e, String name, int def) {
        String v = attr(e, name);
        try {
            return v.isEmpty() ? def : (int) Math.round(Double.parseDouble(v));
        } catch (NumberFormatException ex) {
            return def;
        }
    }

    private static String firstNonEmpty(String a, String b) {
        return a == null || a.isEmpty() ? b : a;
    }
}
