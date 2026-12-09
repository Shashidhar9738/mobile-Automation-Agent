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
- Nothing is sent anywhere except to GitHub Copilot (through VS Code) and to the cloud device service you configure.

## IntelliJ IDEA

The same tool runs in IntelliJ IDEA as a plugin panel (see the JetBrains Marketplace listing "Mobile Automation
Agent"). The in-panel Copilot features need VS Code; in IntelliJ, Copilot Chat can use the agent's tools.

## License

MIT
