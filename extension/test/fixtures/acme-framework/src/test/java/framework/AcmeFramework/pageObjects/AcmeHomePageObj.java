package framework.AcmeFramework.pageObjects;
import initializers.AppPageInit;
import org.openqa.selenium.By;
import io.appium.java_client.AppiumBy;
public class AcmeHomePageObj extends AppPageInit {
    private final By services = AppiumBy.accessibilityId("Available " + "Services");
    public static void clickAccountTopup() { }
}
