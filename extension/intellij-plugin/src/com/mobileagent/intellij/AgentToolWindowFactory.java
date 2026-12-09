package com.mobileagent.intellij;

import com.intellij.icons.AllIcons;
import com.intellij.ide.BrowserUtil;
import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.project.DumbAware;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.util.Key;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowFactory;
import com.intellij.ui.JBColor;
import com.intellij.ui.components.JBLabel;
import com.intellij.ui.content.Content;
import com.intellij.ui.content.ContentFactory;
import com.intellij.ui.jcef.JBCefApp;
import com.intellij.ui.jcef.JBCefBrowser;
import org.jetbrains.annotations.NotNull;

import java.util.List;

/** The "Mobile Agent" tool window: the agent's screens inside IntelliJ (embedded Chromium, JCEF). */
public final class AgentToolWindowFactory implements ToolWindowFactory, DumbAware {
    static final String ID = "Mobile Agent";
    static final Key<JBCefBrowser> BROWSER = Key.create("mobileAgent.browser");

    @Override
    public void createToolWindowContent(@NotNull Project project, @NotNull ToolWindow toolWindow) {
        if (!JBCefApp.isSupported()) {
            JBLabel l = new JBLabel("<html><body style='padding:12px'>This IntelliJ cannot show web pages inside the IDE (JCEF is turned off).<br>"
                    + "Use Tools ▸ External Tools ▸ Mobile Automation Agent ▸ Open Mobile Automation Agent to open it in your browser.</body></html>");
            toolWindow.getContentManager().addContent(ContentFactory.getInstance().createContent(l, "", false));
            return;
        }
        JBCefBrowser browser = JBCefBrowser.createBuilder().build();
        Content content = ContentFactory.getInstance().createContent(browser.getComponent(), "", false);
        content.setDisposer(browser);
        toolWindow.getContentManager().addContent(content);
        toolWindow.getComponent().putClientProperty(BROWSER, browser);
        AnAction reload = new DumbAwareAction("Reload", "Reload the agent (starts it again if it was stopped)", AllIcons.Actions.Refresh) {
            @Override public void actionPerformed(@NotNull AnActionEvent e) { load(browser, null); }
            @Override public @NotNull ActionUpdateThread getActionUpdateThread() { return ActionUpdateThread.BGT; }
        };
        AnAction external = new DumbAwareAction("Open in Browser", "Open the agent in your web browser", AllIcons.General.Web) {
            @Override public void actionPerformed(@NotNull AnActionEvent e) {
                ApplicationManager.getApplication().executeOnPooledThread(() -> {
                    try { BrowserUtil.browse(AgentServer.url(AgentServer.ensure(), null, !JBColor.isBright())); } catch (Exception ex) { /* shown in the tool window on reload */ }
                });
            }
            @Override public @NotNull ActionUpdateThread getActionUpdateThread() { return ActionUpdateThread.BGT; }
        };
        toolWindow.setTitleActions(List.of(reload, external));
        load(browser, null);
    }

    static void load(JBCefBrowser browser, String section) {
        browser.loadHTML(page("Starting the Mobile Automation Agent…", false));
        ApplicationManager.getApplication().executeOnPooledThread(() -> {
            try {
                AgentServer.Info i = AgentServer.ensure();
                String u = AgentServer.url(i, section, !JBColor.isBright());
                ApplicationManager.getApplication().invokeLater(() -> browser.loadURL(u));
            } catch (Exception e) {
                String msg = e.getMessage() == null ? e.toString() : e.getMessage();
                ApplicationManager.getApplication().invokeLater(() -> browser.loadHTML(page("The agent could not start: " + msg, true)));
            }
        });
    }

    private static String page(String text, boolean error) {
        boolean dark = !JBColor.isBright();
        String esc = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        return "<!doctype html><html><body style=\"margin:0;padding:24px;font:13px 'Segoe UI',system-ui,sans-serif;background:"
                + (dark ? "#1e1f22;color:#dfe1e5" : "#ffffff;color:#1f2328") + "\"><p style=\"" + (error ? "color:#e55765" : "") + "\">" + esc
                + "</p>" + (error ? "<p>Press Reload (↻) at the top of this panel to try again.</p>" : "") + "</body></html>";
    }
}
