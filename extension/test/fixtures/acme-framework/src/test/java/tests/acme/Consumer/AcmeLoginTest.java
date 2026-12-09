package tests.acme.Consumer;
import initializers.TestInit;
import org.testng.annotations.Test;
import static framework.AcmeFramework.common.features.CommonFeature.*;
public class AcmeLoginTest extends TestInit {
    @Test public void Login() { if (!sessionErrors) { ExtentManager.startTestFromProperty(pNode, TestCases.getTestCase("ACME_Login_01")); Consumerlogin("a","b"); } else { failTestCases("ACME_Login_01"); } }
}
