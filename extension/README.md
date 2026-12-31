# Mobile Automation Agent

Turns the test cases you already have into **Java + Appium** mobile automation. It reads your team's existing
automation project, looks at your app's screens, writes test code **in your team's own style**, runs it on an
emulator, a phone or a cloud device, and shows why a test failed. AI help comes from **your existing GitHub
Copilot**. No other AI subscription or key is needed.

## What it does

| Menu | What you do there |
|---|---|
| Clients & apps | One client per company/app; each client's data is kept apart |
| Automation framework | Upload your existing project: the agent learns its style and changes nothing. No project? Create a standard one (Java, Appium, TestNG, Allure, Maven), or copy another client's framework |
| Framework Doctor | Finds tests that give false confidence (never fail, check nothing, empty catch, fixed sleeps…), proves a fix on a private copy, applies it only when you approve, with undo |
| Computer setup | Checks and installs Java, Maven, Android tools, Appium and the emulator |
| GitHub Copilot | Shows the models your Copilot account offers; falls back to another model if one refuses |
| Import test cases | Excel / ODS / CSV, columns matched for you |
| Screen analyzer | Capture the phone screen and save its elements' locators |
| Generate scripts | Understand → answer only what is unclear → preview → write → compile |
| Reviewer | Reviews generated and existing tests, with "Correct it for me" for clear problems |
| Locator repository | Every element and its locators, with the source and device results; download as CSV/JSON |
| Run tests | Pick test cases or a suite, a device (local or LambdaTest, with tunnel) and run with a live log |
| Reports & history, Dashboard | Results, failure reasons, screenshots, pass rate, failing and unstable tests |

### 0.10.30

| Where | What changed |
|---|---|
| Run tests: App language | **All languages, one run after another**: the same tests in every language the project knows, each its own run, a summary at the end. The framework **learns what shows the app is in each language** while it switches (a button text only that language shows) and the agent stores it in the config, so later runs prove the switch and skip it when the app already is in that language |
| Run tests | **Phones at once** (cloud runs): test classes side by side on 2 or 3 cloud phones, each its own session, all closed at the end of the run |
| Run tests | **The tunnel watch**: when the LambdaTest tunnel stops in the middle of a run (low memory, VPN drop) the agent says so at once, and the failures after it are put down to the tunnel, not the app |
| Generated tests | **Login guard** (framework v10): when the app refuses a login ("Something went wrong", "Wrong PIN", "Account blocked") the test fails at once with that message and every other login of the run is skipped, so the test account is never locked by a run. A test case that expects a refused login (wrong PIN) is marked so and its message can be checked. One such run is enough for the warning before the next run |
| Generated tests | **Two users in one test**: "Log in as the receiver" / "as user B" resets the app and logs in as the second user (users.receiver.user / users.receiver.secret in testdata.properties), e.g. send money from one customer and check it arrived for the other |
| Dashboard | **Health**: pass rate of the last runs against the runs before, why tests failed lately, the slowest tests, the latest result per app language, runs hurt by the network or the tunnel, logins the framework stopped, unstable tests |

### App Lab (0.10.29)

| Page | What it does |
|---|---|
| Bug reproducer | Paste a bug report or a Jira ticket: the agent follows its steps on the cloud phone and says whether the bug shows (with a screenshot of every step). A reproduced bug becomes a regression test in one click |
| Build compare | Compare two recordings of the app (old build, new build): new / removed / changed screens, the locators that will break with their fix (added only when you approve), draft test cases for new screens |
| Bug hunter | The agent explores the app by itself for some minutes: taps, odd values, turning the phone, background, network cuts. Crashes, frozen screens, error messages and developer text are reported with the steps to get there. Never pays, confirms, sends, deletes, logs out or submits a form |
| Network lab | Plays a test case with the network lost mid-flow, switched off, and unstable (LambdaTest), and says how the app copes, including the double-transaction risk on payment steps |
| Language check | Untranslated text, mixed languages, developer text (%s, null, keys), text cut off, number and money formats — from recordings, no phone needed |
| Record a new test (Screen analyzer) | A manual tester uses the phone from the panel; taps, typing and "✓ check it is shown" become a new test case, its test data and its script |

### Everyday improvements (0.10.29)

| Where | What changed |
|---|---|
| Run tests | Before a run: a warning when the last runs failed at login with the app's own error (another PIN attempt may lock the test account), when the app's servers are not reachable (VPN off), or when the computer is low on memory |
| Run tests | Failures that look like timing (element late or not found) run once more by themselves; a test that then passes is marked **unstable**, not failed. Never for money, account or login tests, a failed check or the app's own error |
| Reports & history | **Failures by cause**: "12 of 14 failures have one cause", with one thing to do per cause |
| Reports & history | Per failed test: the **LambdaTest video**, **what is on the screen instead** of a missing element (pick it as its new locator), and a **Jira bug** in one click (steps, expected, actual, the app's message, device, screenshot), or the text to paste |
| Run tests: App language | Run the tests in any of the app's languages. The agent finds how to change the language in your captured screens (the language button and the list) and stores the steps in the project's config by itself; choose **App language** on the Run page and the app is switched before every test (framework v9, agent-made projects) |
| Generate scripts | **Try it now**: run a freshly generated test straight away on the device of your last run |
| Run tests | **Run on several devices** one after another, results side by side; **Jenkins / GitHub Actions** pipeline files to run every night |
| Getting started | A **demo client** with LambdaTest's sample app (the whole flow without VPN or test accounts), a **diagnostics file** without secrets, and a notice when a newer version is available |

## Getting started

1. Open the **Mobile Agent** view (status bar, or the command **Mobile Automation Agent: Open**).
2. Follow **Getting started**. It always shows your next step.

## Requirements

- VS Code 1.101 or newer. GitHub Copilot signed in, for the AI features.
- To run tests: Java 11+, Maven, Appium and an Android emulator or phone (or a LambdaTest account).
  The **Computer setup** screen checks these and installs most of them with one click.
- Windows is the main tested platform.

## Privacy and safety

- Your team's project is only read, unless you approve a change; every change keeps a backup and can be undone.
- PINs, passwords and access keys are kept in VS Code's secure storage or as `env:NAME` references, never written into
  generated code or logs.
- Nothing is sent anywhere except to GitHub Copilot (through VS Code), the cloud device service you configure, Jira
  when you set it up and press "Create a Jira bug", and once a day the extension's own name to the VS Code Marketplace
  to look for a newer version (switch off with the setting `mobileAgent.checkForUpdates`).

## IntelliJ IDEA

The same tool runs in IntelliJ IDEA as a plugin panel (see the JetBrains Marketplace listing "Mobile Automation
Agent"). The in-panel Copilot features need VS Code; in IntelliJ, Copilot Chat can use the agent's tools.

## License

MIT
