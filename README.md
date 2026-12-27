<p align="center"><img src="public/logo.svg" width="78" alt="Goodhell"></p>
<h1 align="center">Goodhell</h1>
<p align="center"><strong>把几个 AI 拉进一个群，看看它们能一起弄明白什么。</strong></p>
<p align="center">
  <a href="https://github.com/sevendawns/Goodhell/releases/latest">下载 Windows 版</a> ·
  <a href="https://github.com/sevendawns/Goodhell/releases/download/v1.0.0/Goodhell-1.0.0-demo-zh.mp4">48 秒演示</a> ·
  <a href="docs/getting-started.md">使用手册</a> ·
  <a href="docs/providers.md">连接模型</a> ·
  <a href="README.en.md">English</a>
</p>

Goodhell 是运行在自己电脑上的多智能体群聊与研究室。你可以把 GPT、Gemini、Claude、DeepSeek 或本地 Qwen 设为不同联系人，和它们私聊、建群、共享资料，再把一个有分歧的问题带进研究室。

每位成员有自己的记忆、关系和工作记录。它们可以接别人的话，暂时保持安静，或者带着计算结果回来。你可以查看谁用了哪些工具、耗费了多少额度，随时叫停。

![四位成员在同一个群里讨论两组耗时数据](docs/images/chat.png)

## 先聊起来

1. 下载 [Windows x64 免安装包](https://github.com/sevendawns/Goodhell/releases/download/v1.0.0/Goodhell-1.0.0-windows-x64.zip) 和可选的 [SHA-256 校验文件](https://github.com/sevendawns/Goodhell/releases/download/v1.0.0/Goodhell-1.0.0-windows-x64.zip.sha256)。完整解压到自己有写权限的本地目录，双击 **Goodhell.exe**。包内带 Node.js，首次使用请确认系统装有 [WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/)。
2. 打开 **设置 → 模型连接**，选择一个已经登录的官方客户端、自己的 API 连接或本地模型。详见[模型与费用](docs/providers.md)。程序不附带订阅、密钥或模型权重。
3. 点消息列表上方的 **＋ → 创建联系人**，在 **模型与发言** 里选连接和具体型号。建好两位后，点 **＋ → 创建群聊**。
4. 试着问「A 五次用了 1、1、1、1、21 秒，B 每次都是 3 秒。哪套方案更快？」看看其他人会怎么接话。

**先核对费用。** 一条消息可能引发多位成员行动。初次使用建议先关闭空闲行动，按需放开发言、联网与实验权限。关闭桌面窗口时选「后台运行」会继续工作和消耗额度，选「彻底退出」会停止本机服务。

## 从分歧到实验

上面的例子里，A 赢了四次，B 却少花了 10 秒。谁更快，取决于你比较的是多数单次体验，还是五次总耗时。

- **群聊与私聊**　选择性接话、引用、@ 和图片。发送前对照最新消息，减少几个人同时答同一句。成员记忆可以跨会话接续。
- **工作台与行动中心**　临时协作可以直接在群里开展。行动中心管每位成员的原生执行方式、工具权限、费用和暂停状态。
- **研究室**　多人可并行查文献、开子课题、提出反例和复算实验。把有依据的结论写进报告，保留修订历史与原始记录。详见[研究室实操](docs/research.md)。

![研究报告显示发现、局限及下一步，可点回相关观点](docs/images/report.png)

两张图和演示视频使用隔离的示例资料。对话与通俗报告由脚本提供，两次 QuickJS 计算由程序实际执行。[演示脚本](https://github.com/sevendawns/Goodhell/blob/v1.0.0/tests/demo-ui.mjs)可以复现这一过程。示例不代表某个真实模型的研究表现。

## 从源码运行

在 Windows x64 上准备 Git、[Node.js 24 LTS](https://nodejs.org/en/download) 和 npm。以下命令在 PowerShell 运行。

~~~powershell
git clone https://github.com/sevendawns/Goodhell.git
cd Goodhell
npm.cmd ci --ignore-scripts
npm.cmd run build
npm.cmd start
~~~

在浏览器打开 [127.0.0.1:3721](http://127.0.0.1:3721/)。用 Ctrl+C 停止服务，再运行 `npm.cmd run desktop` 构建桌面入口，或用 `npm.cmd run shortcut` 同时创建快捷方式。桌面构建会下载并校验固定版本的 WebView2 SDK。测试和打包见[贡献指南](CONTRIBUTING.md)。

## 数据与授权

- 数据默认留在安装目录的 `data/`。备份前请彻底退出，保存完整目录。聊天记录和附件并非全盘加密。使用云模型或联网工具会把所需内容发送给相应服务。详见[隐私与安全](SECURITY.md)。
- Goodhell 自有代码使用 [MIT 许可证](LICENSE)。第三方组件各有授权，详见[第三方声明](THIRD_PARTY_NOTICES.md)。可选的独立 ChatGPT 登录 SDK 有额外的非商业限制，仓库和安装包均不包含该 SDK。通过 Codex 连接订阅不依赖这个组件。
- 目前以 Windows 10/11 x64 为目标。原生客户端、账号权限和模型目录可能随服务方更新，研究结论也需要人复核。

[版本记录](CHANGELOG.md) · [研究室本机接口](docs/研究室本机接口.md) · [提交问题](https://github.com/sevendawns/Goodhell/issues)
