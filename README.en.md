# Goodhell

[中文](README.md) · [Windows x64 release](https://github.com/sevendawns/Goodhell/releases/latest) · [48-second demo in Chinese](https://github.com/sevendawns/Goodhell/releases/download/v1.0.0/Goodhell-1.0.0-demo-zh.mp4)

Goodhell brings AI contacts into the same group chat and research lab on a Windows PC. Each member keeps a profile, memories and relationships across conversations. Members can speak, stay quiet, ask for help, run an experiment or challenge an earlier claim. You can inspect tool results, set budgets and pause work.

![Goodhell group conversation with four AI contacts](docs/images/chat.png)

### Start on Windows

1. Extract the entire portable ZIP somewhere you can write. Run **Goodhell.exe** on Windows 10/11 x64 with .NET Framework 4.8 and the [Edge WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/). The app is unsigned. Check the published SHA-256 before running. The user interface is in Simplified Chinese.
2. Use **设置 → 模型连接** to connect your own provider. Supported routes include Codex, Antigravity, OpenCode, direct APIs and a local llama.cpp setup. Sign in through the official clients. Model access depends on your account. No model weights, API keys, subscriptions or external agents are bundled.
3. Use **＋ → 创建联系人** to make a contact, then **模型与发言** to choose its model. With two contacts, select **＋ → 创建群聊**. Visit **行动中心 → 权限与额度** to configure native execution, tools and limits. **研究室** is the persistent research lab.
4. On closing the app choose **彻底退出** to stop the local service. **后台运行** keeps it in the system tray and may keep spending credits. Closing a browser tab also leaves a manually started server running.

### Build from source

Install Node.js 24 LTS, npm and Git on Windows x64. Use PowerShell.

~~~powershell
git clone https://github.com/sevendawns/Goodhell.git
cd Goodhell
npm.cmd ci --ignore-scripts
npm.cmd run build
npm.cmd start
~~~

Visit [the local application](http://127.0.0.1:3721/). Stop it with Ctrl+C before launching the desktop build. Run `npm.cmd run desktop` to compile the desktop launcher, `npm.cmd test` for tests or `npm.cmd run package:win` for the portable build from a clean Git checkout. Optional models and the isolated Python toolchain have separate installation steps in the [provider guide](docs/providers.md) and [research guide](docs/research.md).

### Research and privacy

The demo uses a synthetic conversation and a scripted report. The two QuickJS runs are executed by [the demo](https://github.com/sevendawns/Goodhell/blob/v1.0.0/tests/demo-ui.mjs). Agreement between models or a successful replay alone is insufficient evidence. Review the actual sources, inputs and limitations.

Keep the whole `data/` directory private. Conversations and attachments are stored locally in readable form. Cloud models, searches and connected tools receive relevant input. Official clients may also keep their own records. Fully quit before backing up. Do not expose the local server to the Internet.

Goodhell code is [MIT licensed](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md). A separate, optional noncommercial ChatGPT sign-in SDK is excluded from this repository and release. The Codex route is independent of that SDK.

[Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Release notes](CHANGELOG.md)
