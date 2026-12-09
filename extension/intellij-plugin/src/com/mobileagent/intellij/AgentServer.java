package com.mobileagent.intellij;

import com.intellij.openapi.diagnostic.Logger;

import java.io.File;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Starts (or finds) the local agent (standalone/server.js, the same code as the VS Code extension) and gives the
 * address for the tool window. The agent only listens on 127.0.0.1 and needs the per-start key from server.json.
 */
final class AgentServer {
    private static final Logger LOG = Logger.getInstance(AgentServer.class);
    private static Process started;
    private static boolean hook;

    record Info(int port, String token) { }

    private AgentServer() { }

    static Path home() {
        String h = System.getenv("MAA_HOME");
        return h != null && !h.isBlank() ? Path.of(h) : Path.of(System.getProperty("user.home"), "MobileAutomationAgent");
    }

    static Path app() {
        String a = System.getenv("MAA_APP");
        if (a != null && !a.isBlank()) return Path.of(a);
        // Marketplace install: the agent ships inside the plugin (<plugin>/app next to <plugin>/lib/*.jar)
        try {
            Path jar = Path.of(AgentServer.class.getProtectionDomain().getCodeSource().getLocation().toURI());
            Path bundled = jar.getParent().getParent().resolve("app");
            if (Files.isRegularFile(bundled.resolve("standalone").resolve("server.js"))) return bundled;
        } catch (Exception ignored) { /* not a plugin folder: use the installed copy */ }
        String la = System.getenv("LOCALAPPDATA");
        return la != null ? Path.of(la, "MobileAutomationAgent", "app")
                : Path.of(System.getProperty("user.home"), ".local", "share", "mobile-automation-agent", "app");
    }

    private static Info read() {
        try {
            String s = Files.readString(home().resolve(".standalone").resolve("server.json"), StandardCharsets.UTF_8);
            Matcher p = Pattern.compile("\"port\"\\s*:\\s*(\\d+)").matcher(s);
            Matcher t = Pattern.compile("\"token\"\\s*:\\s*\"([0-9a-f]+)\"").matcher(s);
            return p.find() && t.find() ? new Info(Integer.parseInt(p.group(1)), t.group(1)) : null;
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    private static boolean alive(Info i) {
        try {
            HttpURLConnection c = (HttpURLConnection) URI.create("http://127.0.0.1:" + i.port() + "/ping").toURL().openConnection();
            c.setConnectTimeout(1500);
            c.setReadTimeout(1500);
            c.setRequestProperty("Cookie", "maa=" + i.token());
            int code = c.getResponseCode();
            c.disconnect();
            return code == 200;
        } catch (IOException e) {
            return false;
        }
    }

    private static String node() {
        String exe = System.getProperty("os.name", "").toLowerCase().contains("win") ? "node.exe" : "node";
        String path = System.getenv("PATH");
        if (path != null) {
            for (String d : path.split(File.pathSeparator)) {
                if (d.isBlank()) continue;
                File f = new File(d.replace("\"", ""), exe);
                if (f.isFile()) return f.getAbsolutePath();
            }
        }
        for (String c : new String[]{"C:\\Program Files\\nodejs\\node.exe", "/usr/local/bin/node", "/opt/homebrew/bin/node", "/usr/bin/node"}) {
            if (new File(c).isFile()) return c;
        }
        return null;
    }

    /** Returns a running agent, starting it when needed (call from a background thread). */
    static synchronized Info ensure() throws IOException, InterruptedException {
        Info i = read();
        if (i != null && alive(i)) return i;
        Path server = app().resolve("standalone").resolve("server.js");
        if (!Files.isRegularFile(server)) {
            throw new IOException("The agent is not installed at " + server + ". Run: node standalone/install-intellij.js (from the agent's folder).");
        }
        String node = node();
        if (node == null) throw new IOException("Node.js 18 or newer is needed to run the agent. Install it from nodejs.org and restart IntelliJ.");
        Path dir = home().resolve(".standalone");
        Files.createDirectories(dir);
        Path log = dir.resolve("server.log");
        ProcessBuilder pb = new ProcessBuilder(node, server.toString(), "--no-open")
                .directory(app().toFile()).redirectErrorStream(true).redirectOutput(log.toFile());
        started = pb.start();
        if (!hook) {
            hook = true;
            Runtime.getRuntime().addShutdownHook(new Thread(() -> { if (started != null) started.destroy(); }, "mobile-agent-stop"));
        }
        LOG.info("Mobile Automation Agent started from " + server);
        for (int n = 0; n < 150; n++) {
            Thread.sleep(200);
            Info s = read();
            if (s != null && alive(s)) return s;
            if (!started.isAlive()) throw new IOException("The agent stopped while starting. Details: " + log);
        }
        throw new IOException("The agent did not start within 30 seconds. Details: " + log);
    }

    static String url(Info i, String section, boolean dark) {
        return "http://127.0.0.1:" + i.port() + "/?k=" + i.token() + "&t=" + (dark ? "dark" : "light")
                + (section == null || section.isEmpty() ? "" : "&s=" + section);
    }
}
