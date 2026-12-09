package com.mobileagent.runtime.device;

import com.mobileagent.runtime.util.Json;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Captures what is on the device screen right now through Appium's W3C HTTP API (JDK HttpClient only, no extra
 * libraries): starts a short session that does NOT launch, reset or stop any app, reads the page source and a
 * screenshot, and always closes the session again.
 */
public final class ScreenCapture {

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    private final String base;

    public ScreenCapture(String appiumUrl) {
        this.base = appiumUrl.replaceAll("/+$", "");
    }

    /** Result of one capture. */
    public static final class Capture {
        public final String pageSource;
        public final byte[] screenshot;
        public final Map<String, Object> deviceInfo;

        Capture(String pageSource, byte[] screenshot, Map<String, Object> deviceInfo) {
            this.pageSource = pageSource;
            this.screenshot = screenshot;
            this.deviceInfo = deviceInfo;
        }
    }

    /**
     * @param platform "android" or "ios"
     * @param udid     device id (e.g. emulator-5556); empty = Appium picks the only connected device
     */
    @SuppressWarnings("unchecked")
    public Capture captureCurrentScreen(String platform, String udid) throws IOException, InterruptedException {
        Map<String, Object> caps = new LinkedHashMap<>();
        boolean android = !"ios".equalsIgnoreCase(platform);
        caps.put("platformName", android ? "Android" : "iOS");
        caps.put("appium:automationName", android ? "UiAutomator2" : "XCUITest");
        caps.put("appium:noReset", true);
        caps.put("appium:newCommandTimeout", 60);
        if (android) {
            caps.put("appium:skipUnlock", true);
            caps.put("appium:dontStopAppOnReset", true);
        }
        if (udid != null && !udid.isEmpty()) caps.put("appium:udid", udid);
        Map<String, Object> body = Map.of("capabilities", Map.of("alwaysMatch", caps, "firstMatch", List.of(Map.of())));
        Map<String, Object> created = call("POST", "/session", Json.write(body), Duration.ofMinutes(4));
        Map<String, Object> value = (Map<String, Object>) created.get("value");
        String sessionId = (String) (value.containsKey("sessionId") ? value.get("sessionId") : created.get("sessionId"));
        if (sessionId == null) throw new IOException("Appium did not start a session: " + Json.write(created));
        try {
            String source = (String) call("GET", "/session/" + sessionId + "/source", null, Duration.ofSeconds(60)).get("value");
            String shot = (String) call("GET", "/session/" + sessionId + "/screenshot", null, Duration.ofSeconds(60)).get("value");
            Map<String, Object> info = new LinkedHashMap<>();
            Object caps2 = value.get("capabilities");
            if (caps2 instanceof Map) {
                Map<String, Object> c = (Map<String, Object>) caps2;
                for (String k : new String[] {"deviceName", "platformVersion", "deviceModel", "deviceManufacturer", "deviceScreenSize", "udid", "appium:udid"}) {
                    if (c.get(k) != null) info.put(k.replace("appium:", ""), c.get(k));
                }
            }
            if (android) {
                try {
                    Map<String, Object> pkg = call("GET", "/session/" + sessionId + "/appium/device/current_package", null, Duration.ofSeconds(20));
                    info.put("currentPackage", pkg.get("value"));
                    Map<String, Object> act = call("GET", "/session/" + sessionId + "/appium/device/current_activity", null, Duration.ofSeconds(20));
                    info.put("currentActivity", act.get("value"));
                } catch (IOException e) {
                    info.put("currentPackage", "");
                }
            }
            return new Capture(source, Base64.getMimeDecoder().decode(shot), info);
        } finally {
            try {
                call("DELETE", "/session/" + sessionId, null, Duration.ofSeconds(30));
            } catch (IOException e) {
                // the session times out by itself after newCommandTimeout
            }
        }
    }

    public static void save(Capture c, Path dir, String name) throws IOException {
        Files.createDirectories(dir);
        Files.write(dir.resolve(name + ".xml"), c.pageSource.getBytes(StandardCharsets.UTF_8));
        Files.write(dir.resolve(name + ".png"), c.screenshot);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> call(String method, String path, String json, Duration timeout) throws IOException, InterruptedException {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(base + path)).timeout(timeout).header("Content-Type", "application/json; charset=utf-8");
        b = json == null ? b.method(method, HttpRequest.BodyPublishers.noBody()) : b.method(method, HttpRequest.BodyPublishers.ofString(json, StandardCharsets.UTF_8));
        HttpResponse<String> r;
        try {
            r = http.send(b.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        } catch (java.net.ConnectException e) {
            throw new IOException("Appium is not running at " + base + ". Start it from the agent's Computer setup page.", e);
        }
        Object parsed = r.body().isEmpty() ? new LinkedHashMap<>() : Json.parse(r.body());
        Map<String, Object> m = parsed instanceof Map ? (Map<String, Object>) parsed : new LinkedHashMap<>();
        if (r.statusCode() >= 400) {
            Object v = m.get("value");
            String msg = v instanceof Map ? String.valueOf(((Map<String, Object>) v).get("message")) : r.body();
            throw new IOException("Appium error (" + r.statusCode() + "): " + msg.split("\n")[0]);
        }
        return m;
    }
}
