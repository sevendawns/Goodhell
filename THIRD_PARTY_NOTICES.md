# 第三方组件及素材

[Goodhell 自有代码的 MIT 许可证](LICENSE)不改变第三方组件、商标、模型权重、服务或外部客户端的许可条件。以下项目与 Goodhell 无官方隶属或背书关系。

## 应用与 Windows 分发

| 组件 | 来源与声明 |
| --- | --- |
| Node.js 24.24.0 Windows x64 | [发行包](https://nodejs.org/dist/v24.24.0/) 中的 node.exe 与完整授权位于免安装包 `runtime/node/` |
| Microsoft WebView2 SDK 1.0.3650.58 | 来自 [NuGet](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3650.58)。随包保留 `vendor/WebView2/LICENSE.txt` 和 `NOTICE.txt`。系统 WebView2 Runtime 由用户或系统提供 |
| ONNX Runtime | [MIT](licenses/onnxruntime.txt) · [第三方声明](licenses/onnxruntime-notices.txt)。免安装包保留 Windows x64 CPU 推理所需文件 |
| @napi-rs/canvas | [项目与 Skia 声明](licenses/canvas.txt) |
| saxes | [许可证与声明](licenses/saxes.txt) |
| Noto Sans SC | [SIL Open Font License 1.1](licenses/noto-sans-sc.txt)，通过 Fontsource 使用，字体未单独销售 |
| Noto Color Emoji | [SIL Open Font License 1.1](src/fonts/NotoColorEmoji-OFL.txt) |

前端使用 React、React DOM、Lucide 和 Fontsource，后端与工具依赖包括 Express、Zod、Agent Client Protocol SDK、OpenAI SDK、QuickJS Emscripten、PDF.js、Hugging Face Tokenizers、WebSocket 等。[锁文件](package-lock.json)列出精确版本与包来源。Windows 免安装包保留生产包中的授权文件，并生成 `licenses/npm-packages.txt` 作为检索目录。开发时还会使用 TypeScript、Vite、esbuild、Playwright 和 Prettier 等工具。

仓库内的 Goodhell 图标和内置头像用于本项目，头像图集含生成式图像。界面中的服务名和标识仅用于识别用户选择的服务。文档截图来自隔离演示环境，不含真实用户的研究资料。

## 用户自行安装的组件

- Codex、Antigravity、OpenCode、llama.cpp、Python 及科研包有自己的条款。Windows 发布包不捆绑这些客户端，也不附带登录、密钥和模型权重。
- 可选语义模型和聊天权重在用户执行下载命令时从相应发布方取得。请先阅读对应模型卡和许可。下载地址与命令见[模型连接说明](docs/providers.md)。
- 独立的 [OpenAI Sign in with ChatGPT DevKit](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE) 版本限非商业用途。此仓库仅含可选安装脚本和适配入口，不含该 SDK 源码或构建物。安装时单独取得并保留其许可和第三方声明。Codex 路径无需安装该组件。
