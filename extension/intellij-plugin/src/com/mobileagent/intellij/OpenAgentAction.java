package com.mobileagent.intellij;

import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowManager;
import com.intellij.ui.jcef.JBCefBrowser;
import org.jetbrains.annotations.NotNull;

/** Tools ▸ Mobile Automation Agent ▸ … : shows the Mobile Agent tool window, optionally on a section. */
public class OpenAgentAction extends DumbAwareAction {
    protected String section() { return null; }

    @Override
    public void actionPerformed(@NotNull AnActionEvent e) {
        Project p = e.getProject();
        if (p == null) return;
        ToolWindow tw = ToolWindowManager.getInstance(p).getToolWindow(AgentToolWindowFactory.ID);
        if (tw == null) return;
        String s = section();
        tw.activate(() -> {
            if (s == null) return;
            Object b = tw.getComponent().getClientProperty(AgentToolWindowFactory.BROWSER);
            if (b instanceof JBCefBrowser browser) AgentToolWindowFactory.load(browser, s);
        });
    }

    @Override
    public void update(@NotNull AnActionEvent e) { e.getPresentation().setEnabled(e.getProject() != null); }

    @Override
    public @NotNull ActionUpdateThread getActionUpdateThread() { return ActionUpdateThread.BGT; }

    public static final class Generate extends OpenAgentAction { @Override protected String section() { return "generator"; } }
    public static final class Run extends OpenAgentAction { @Override protected String section() { return "execution"; } }
    public static final class Finder extends OpenAgentAction { @Override protected String section() { return "locatorforge"; } }
}
