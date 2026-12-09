# Mobile Automation Agent

Turns your existing test cases into **Java + Appium + TestNG** mobile automation, written in your team's own framework
style, and runs it on an emulator, a phone or a cloud device (LambdaTest, BrowserStack, Sauce Labs). AI help comes from
your existing **GitHub Copilot** through VS Code. Also available inside IntelliJ IDEA.

| Folder | What it is |
|---|---|
| [`extension/`](extension) | The VS Code extension (and the IntelliJ plugin in `extension/intellij-plugin`), Node.js, no dependencies |
| [`runtime/`](runtime) | Java library the agent and generated projects use: screen analysis and locator suggestions |

## Build

```
cd extension
npm test          # unit and UI-protocol tests (device / cloud tests run only when a device or account is there)
npm run package   # builds runtime/ with Maven, the IntelliJ plugin, and the .vsix
```

Requirements to build: Node.js 18+, Java 11+ and Maven; IntelliJ IDEA for the IntelliJ plugin.

## License

[MIT](LICENSE)
