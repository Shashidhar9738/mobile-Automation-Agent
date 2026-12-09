package framework.AcmeFramework.common.pageObject;
import initializers.AppPageInit;
import lombok.Getter;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.support.FindBy;
import io.appium.java_client.pagefactory.*;
public class CommonPageObj extends AppPageInit {
    // OR-chain xpath with parentheses, semicolons and braces inside strings
    @Getter
    @FindBy(xpath = "//*[@content-desc='Back Button'] | //*[@name='Back Button'] | //*[contains(@text,'Back;{x}')]")
    private static WebElement backButton;

    @Getter
    @AndroidFindBy(accessibility = "Next")
    @iOSXCUITFindBy(accessibility = "Next")
    private static WebElement next;

    @Getter
    @AndroidFindAll({@AndroidBy(id = "com.acme:id/otp"), @AndroidBy(xpath = "//*[@text='OTP']")})
    private static WebElement otp;

    /* @FindBy(id = "commented_out") private WebElement ghost; */
}
