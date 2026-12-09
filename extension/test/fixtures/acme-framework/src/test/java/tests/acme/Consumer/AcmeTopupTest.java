package tests.acme.Consumer;
import initializers.TestInit;
import org.testng.annotations.Test;
import common.Assertion;
import framework.AcmeFramework.pageObjects.*;
import static framework.AcmeFramework.common.features.CommonFeature.*;
import static utils.MobileDriverUtility.*;
public class AcmeTopupTest extends TestInit {
    AcmeTopupPageObject account = new AcmeTopupPageObject();

    @Test(priority = 1, groups = {"Smoke"})
    public void ValidTopup() {
        if (!sessionErrors) {
            ExtentManager.startTestFromProperty(pNode, TestCases.getTestCase("ACME_Consumer_Topup_01"));
            Consumerlogin(DataDriven.getUserByStatus("SY1"), DataDriven.getUserPinByStatus("SY1"));
            AcmeHomePageObj.clickAccountTopup();
            Assertion.verifyEqual(gettext(account.getTopUpSuccessful()), MessageReader.getMessage("TopUp"));
        } else {
            failTestCases("ACME_Consumer_Topup_01");
        }
    }

    @Test(priority = 2)
    public void AmountValidation() {
        if (!sessionErrors) {
            ExtentManager.startTestFromProperty(pNode, TestCases.getTestCase("ACME_Consumer_Topup_02"));
            Consumerlogin(DataDriven.getUserByStatus("SY1"), DataDriven.getUserPinByStatus("SY1"));
            Assertion.verifyEqual(gettext(account.getAmount()), MessageReader.getMessage("Amount"));
        } else {
            failTestCases("ACME_Consumer_Topup_02");
        }
    }
}
