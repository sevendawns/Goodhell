# 给联系人连接模型

[快速开始](getting-started.md) · [研究室](research.md) · [授权说明](../THIRD_PARTY_NOTICES.md)

连接分两层。先在 **设置 → 模型连接** 确认渠道，再编辑联系人，在 **模型与发言** 里选择厂商、连接方式和具体型号。模型名随账号目录变化，不必抄演示中的型号。

**轻量**适合普通对话。**原生**让外部 Agent 客户端处理多步工作、调用 Goodhell 工具。用 **行动中心 → 权限与额度** 按人切换。研究室的自主研究需要原生模式。已有订阅、API 和本地模型的账单彼此独立，使用订阅时程序不会在耗尽后自动改用 API。

| 想用的渠道 | 先准备什么 | Goodhell 中选择 | 可用方式 |
| --- | --- | --- | --- |
| GPT，ChatGPT 订阅 | 登录本机 Codex CLI | OpenAI → ChatGPT 订阅 · 本机 Codex | 轻量、原生 |
| Gemini，Google 订阅 | 登录 Antigravity CLI | Google → 本机 Antigravity | 轻量、原生 |
| Claude，Google 订阅 | Antigravity 账号中有 Claude 型号 | Anthropic → 本机 Antigravity | 轻量、原生 |
| DeepSeek 官方 API | 自己的密钥 | DeepSeek API | 轻量，原生需 OpenCode |
| Claude API | Anthropic 密钥 | Anthropic → Claude API | 轻量，原生需 OpenCode |
| OpenAI API、Gemini API、兼容接口 | 对应密钥或受支持的本机地址 | 对应 API 连接 | 轻量 |
| 本机 Qwen | llama.cpp 和模型文件 | 本地 4B / 9B | 轻量，原生需 OpenCode |

## 订阅客户端

**Codex**　按 [Codex CLI 安装说明](https://developers.openai.com/codex/cli/) 安装 Windows x64 CLI。Goodhell 1.0 识别默认 npm 全局安装目录。仅安装桌面应用有可能找不到命令行组件。

~~~powershell
npm.cmd install -g @openai/codex
codex.cmd login
codex.cmd --version
~~~

选择使用 ChatGPT 账号登录。Goodhell 通过 [Codex App Server](https://developers.openai.com/codex/app-server/) 或 Codex CLI 使用该登录。日常会话使用临时上下文，研究室按授权和兼容性尝试续用原生会话。官方客户端可能保留记录，清除或归档会话可能影响续用。

**Antigravity**　从 [Google 官方下载页](https://antigravity.google/download) 获取带 `agy` 的 [CLI](https://antigravity.google/docs/cli/)，在官方客户端完成 Google 登录。原生执行经 [ACP](https://antigravity.google/docs/ide/extensions/acp/)。Goodhell 寻找 `%LOCALAPPDATA%\agy\bin\agy.exe`。Gemini 和 Claude 列表、余额及权限由同一登录账号返回。没有列出 Claude 时，不要为了刷新订阅而填写 Claude API 密钥。订阅路径关闭额外 AI 积分。

## API 及 OpenCode

在对应的模型连接页填入密钥并保存。兼容接口请填服务的基础地址，核对目标主机。只需要轻量对话时无需安装 OpenCode。

DeepSeek、Claude API 和本机 Qwen 的原生执行通过 [OpenCode ACP](https://opencode.ai/docs/acp/) 完成。使用 [Windows 客户端](https://opencode.ai/download)，重启 Goodhell 后在行动中心核对识别结果。程序按顺序查找以下位置。

~~~text
%LOCALAPPDATA%\Programs\ai.opencode.desktop\opencode-cli.exe
%USERPROFILE%\.opencode\bin\opencode.exe
%APPDATA%\npm\node_modules\opencode-windows-x64\bin\opencode.exe
~~~

研究室只接受能在本版核算费用的付费型号。DeepSeek 按人民币、Claude API 按美元记录研究经费。订阅或本机的次数上限与付费 API 经费分开。调用前可能保守预留费用，无法为下一次请求预留时会先停。Goodhell 的估算与订阅窗口仅供管理，最终以服务商记录为准。不要把 Token 线性换算为订阅周额度。

## 可选的本地语义检索

完全退出后，在安装目录运行以下命令。下载来自 Hugging Face 的固定版本，程序按 SHA-256 核对文件。按需选一项或两项，随后重启。

| 功能 | Windows 免安装包 | 源码目录 |
| --- | --- | --- |
| 中文记忆、历史及相似提示，约 25 MB | `.\runtime\node\node.exe tools/get-embedding.mjs` | `npm.cmd run model:semantic` |
| 多语言文献匹配，约 136 MB | `.\runtime\node\node.exe tools/get-embedding.mjs --literature` | `npm.cmd run model:literature` |

模型分别来自 [BGE small zh](https://huggingface.co/Xenova/bge-small-zh-v1.5) 和 [multilingual E5 small](https://huggingface.co/intfloat/multilingual-e5-small)。推理在本机 CPU 上执行。未安装时仍可聊天和按关键词查找，语义排序与重复提醒可能不可用。

## 可选的本机聊天模型

从 [llama.cpp 的 Windows x64 发布页](https://github.com/ggml-org/llama.cpp/releases) 取得适合本机的构建，将 `llama-server.exe` 和同包所需 DLL 一起放到 `runtime\llama`。安装 Python 3 后，在程序目录使用以下脚本。每个主模型需要数 GB 磁盘和相应的可用内存，按需运行，别一次下载全部。

~~~powershell
# Qwen3 4B
python.exe -I tools/get-model.py

# Qwen3.5 9B，若需要看图，再单独运行最后一条
python.exe -I tools/get-model.py 9b
python.exe -I tools/get-model.py vision
~~~

下载后的文件和权重会留在 `runtime/`。若校验失败，请检查来源与网络，勿自行跳过校验。不同 CPU、GPU 和驱动的可用上下文和速度会有差异。

## 额外的独立 ChatGPT 登录入口

大多数用户可直接选择上面的 Codex 方案。还有一条可选的轻量登录路径使用独立的 [Sign in with ChatGPT DevKit](https://github.com/openai/sign-in-with-chatgpt-devkit/tree/0a36fefeb913055c8c7a1a29b63d82b96b2e841a)，该版本适用[单独的非商业条款](https://github.com/openai/sign-in-with-chatgpt-devkit/blob/0a36fefeb913055c8c7a1a29b63d82b96b2e841a/LICENSE)。它不包含在 MIT 源码和 Windows 发布包中。

只有在你已自行阅读条款、符合许可并决定安装时，才在**源码目录**完成 `npm.cmd ci --ignore-scripts` 后运行 `npm.cmd run optional:chatgpt -- -AcceptNoncommercial`。脚本校验固定归档，将 SDK、许可与声明存入被 Git 忽略的 `vendor/siwc/`。重启后生效。不要把安装后的目录当作纯 MIT 软件重新分发。这个步骤与 Codex 登录无关。
