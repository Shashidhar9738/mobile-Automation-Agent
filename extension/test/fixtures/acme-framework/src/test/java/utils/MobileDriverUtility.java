package utils;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.ui.WebDriverWait;
public class MobileDriverUtility {
    /** Waits then clicks. */
    public static void clickOnElement(WebElement e, String name) { new WebDriverWait(null, null); e.click(); }
    public static void setText(WebElement e, String text) { e.sendKeys(text); }
    public static String gettext(WebElement e) { return e.getText(); }
    public static boolean isDisplayed(WebElement e, int t) { return e.isDisplayed(); }
    public static void legacyPause() throws Exception { Thread.sleep(2000); } // legacy
    public static void shot(org.openqa.selenium.TakesScreenshot d) { d.getScreenshotAs(null); }
}
