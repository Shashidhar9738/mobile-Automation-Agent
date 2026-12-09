package com.mobileagent.runtime.screen;

import java.util.Locale;

/** What an element is, in plain words. Decided from the native class name plus its properties. */
public enum ElementKind {
    TEXT_FIELD("Text field"),
    PASSWORD_FIELD("Password field"),
    BUTTON("Button"),
    CHECKBOX("Checkbox"),
    SWITCH("Switch"),
    RADIO_BUTTON("Radio button"),
    DROPDOWN("Dropdown"),
    TAB("Tab"),
    LIST("List"),
    LIST_ITEM("List item"),
    IMAGE("Image / icon"),
    LABEL("Text"),
    DIALOG("Dialog"),
    LOADING("Loading indicator"),
    WEBVIEW("Web content"),
    NAVIGATION("Navigation bar"),
    MENU("Menu"),
    CONTAINER("Container"),
    OTHER("Other");

    private final String label;

    ElementKind(String label) {
        this.label = label;
    }

    public String label() {
        return label;
    }

    public boolean isInteractive() {
        switch (this) {
            case TEXT_FIELD: case PASSWORD_FIELD: case BUTTON: case CHECKBOX: case SWITCH: case RADIO_BUTTON:
            case DROPDOWN: case TAB: case LIST_ITEM: case MENU:
                return true;
            default:
                return false;
        }
    }

    public boolean acceptsText() {
        return this == TEXT_FIELD || this == PASSWORD_FIELD;
    }

    /** Families used when comparing elements: a Button and an ImageButton are both "tappable". */
    public String family() {
        switch (this) {
            case TEXT_FIELD: case PASSWORD_FIELD: return "input";
            case BUTTON: case TAB: case LIST_ITEM: case MENU: case IMAGE: return "tappable";
            case CHECKBOX: case SWITCH: case RADIO_BUTTON: return "toggle";
            default: return name().toLowerCase(Locale.ROOT);
        }
    }

    static ElementKind classify(UiNode n) {
        String c = n.shortClass();
        String lc = c.toLowerCase(Locale.ROOT);
        if (n.password || lc.contains("securetextfield")) return PASSWORD_FIELD;
        if (lc.contains("edittext") || lc.equals("textfield") || lc.equals("searchfield") || lc.equals("textview") && n.className.startsWith("XCUIElementType")
            || lc.contains("autocompletetextview") || lc.contains("textinputedittext")) return TEXT_FIELD;
        if (lc.contains("switch") || lc.contains("togglebutton")) return SWITCH;
        if (lc.contains("checkbox") || lc.contains("checkedtextview")) return CHECKBOX;
        if (lc.contains("radiobutton")) return RADIO_BUTTON;
        if (lc.contains("spinner") || lc.equals("picker") || lc.equals("pickerwheel") || lc.equals("popupbutton") || lc.equals("combobox")) return DROPDOWN;
        if (lc.contains("progressbar") || lc.equals("activityindicator") || lc.equals("progressindicator")) return LOADING;
        if (lc.contains("webview") || lc.equals("webview")) return WEBVIEW;
        if (lc.equals("tab") || lc.equals("tabbar") || lc.contains("tabview") || lc.contains("tablayout") || lc.equals("segmentedcontrol")) return TAB;
        if (lc.equals("alert") || lc.equals("sheet") || lc.contains("dialog")) return DIALOG;
        if (lc.equals("navigationbar") || lc.equals("toolbar") || lc.contains("actionbar")) return NAVIGATION;
        if (lc.contains("menu")) return MENU;
        if (lc.contains("recyclerview") || lc.equals("listview") || lc.equals("table") || lc.equals("collectionview") || lc.contains("gridview")
            || n.scrollable && !lc.contains("webview")) return LIST;
        if (lc.equals("cell")) return LIST_ITEM;
        if (lc.contains("button") || lc.equals("link")) return BUTTON;
        if (lc.contains("imageview") || lc.equals("image") || lc.equals("icon")) return n.clickable ? BUTTON : IMAGE;
        if (lc.equals("textview") || lc.equals("statictext") || lc.equals("text")) {
            return n.clickable && n.enabled && !n.text.isEmpty() && n.height < 200 ? BUTTON : LABEL;
        }
        if (n.clickable && (!n.text.isEmpty() || !n.accessibilityId.isEmpty())) {
            return n.parent != null && n.parent.scrollable ? LIST_ITEM : BUTTON;
        }
        // Jetpack Compose: an unnamed clickable container whose label (content-desc/text) sits on a child -> it is the button
        if (n.clickable && n.enabled && n.resourceId.isEmpty() && (!n.innerAccessibilityId().isEmpty() || !n.innerText().isEmpty())) {
            return n.parent != null && n.parent.scrollable ? LIST_ITEM : BUTTON;
        }
        if (n.checkable) return CHECKBOX;
        if (!n.children.isEmpty()) return CONTAINER;
        return OTHER;
    }
}
