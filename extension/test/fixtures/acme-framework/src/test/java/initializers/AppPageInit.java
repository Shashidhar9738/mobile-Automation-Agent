package initializers;
import io.appium.java_client.pagefactory.AppiumFieldDecorator;
import org.openqa.selenium.support.PageFactory;
public abstract class AppPageInit {
    protected AppPageInit() { PageFactory.initElements(new AppiumFieldDecorator(common.DriverFactory.get()), this); }
}
