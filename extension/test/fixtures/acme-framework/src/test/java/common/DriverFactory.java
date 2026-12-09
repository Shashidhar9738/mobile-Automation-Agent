package common;
import io.appium.java_client.android.AndroidDriver;
import java.net.URL;
public class DriverFactory {
    private static AndroidDriver driver;
    public static AndroidDriver get() { return driver; }
    public static void start(URL url, Object caps) { driver = new AndroidDriver(url, null); }
}
