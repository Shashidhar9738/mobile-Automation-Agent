package framework.AcmeFramework.pageObjects;
import initializers.AppPageInit;
import lombok.Getter;
import org.openqa.selenium.WebElement;
import io.appium.java_client.pagefactory.AndroidFindBy;
import io.appium.java_client.pagefactory.iOSXCUITFindBy;
import static utils.MobileDriverUtility.*;
public class AcmeTopupPageObject extends AppPageInit {
    @Getter
    @AndroidFindBy(xpath = "//*[@content-desc='Top-Up Successful']")
    @iOSXCUITFindBy(xpath = "//*[@name='Top-Up Successful']")
    private WebElement topUpSuccessful;

    @Getter @AndroidFindBy(accessibility = "Amount") private WebElement Amount;
    @Getter @AndroidFindBy(accessibility = "Amount") private WebElement amount;
    @Getter @AndroidFindBy(accessibility = "Next") private WebElement nextBtn;

    public void clickTopUp() { clickOnElement(topUpSuccessful, "Top up"); }

    private static class Inner { @AndroidFindBy(id = "inner") private WebElement shouldNotCount; }
}
