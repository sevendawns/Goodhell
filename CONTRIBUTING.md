# 参与开发

[使用手册](docs/getting-started.md) · [安全报告](SECURITY.md)

## 工程结构

| 目录 | 职责 |
| --- | --- |
| `src/`、`public/` | React 和 TypeScript，群聊、记忆、设置、用量及研究界面 |
| `server/main.mjs`、`server/store.mjs` | 仅本机访问的 HTTP 服务、SQLite 和负责人操作 |
| `server/harness/` | 原生适配、成员工具、调用权限与预算 |
| `server/context/` | 检索、保留、上下文预算和工作接续 |
| `server/lab/` | 课题、研究调度、证据关系、原生研究环境与报告 |
| `tools/` | 桌面外壳、独立组件安装、研究控制与发布脚本 |
| `tests/` | 单元测试、模拟客户端、合成会话与浏览器场景 |

在 Windows x64 使用 Node.js 24、npm 和 PowerShell。开发时请用单独的工作副本，避免接入日常账户。以仓库根目录为当前路径。

~~~powershell
npm.cmd ci --ignore-scripts
npm.cmd run build
npm.cmd test
npm.cmd run desktop
npm.cmd run check:desktop
~~~

前端经 Vite 构建到 `dist/`，服务读构建结果。修改前端后需重新构建。桌面编译需要系统的 .NET Framework x64 C# 编译器与 curl。第一次构建会按哈希获取 WebView2 SDK。

## 验证范围

- `npm.cmd test` 使用临时数据。缺少可选 BGE 或科研工具链时会注明跳过的测试。有权重但无法加载时测试应失败。请同时报告通过、跳过与失败。
- 构建后，有 Edge 的 Windows 桌面可运行 `npm.cmd run check:parallel`、`check:usage`、`check:lab`、`check:native-ui`。运行 `node.exe tests/demo-ui.mjs` 可在 `test-artifacts/demo/` 重建合成截图。演示用脚本模拟发言与撰稿，并在 QuickJS 中执行实验和复算。
- `check:brief`、`check:lab-acp` 和 `check:native-lab` 还依赖相应本机客户端或可选能力，使用模拟响应。需按[模型说明](docs/providers.md)和[研究说明](docs/research.md)准备对应依赖。请单列真实模型试验，事先明确账号、资料和费用边界。
- 请不要为了演示把个人数据复制到源码目录。自建测试使用独立的 `dir`、随机端口 `port: 0`，关闭空闲与研究定时器，替换模型、额度和外部网络调用。

## 打包

在 Git 工作副本中执行。先审查提交内容，保证被跟踪的文件与索引一致。

~~~powershell
npm.cmd run check:release
npm.cmd run package:win
~~~

脚本重新构建前端与桌面入口，按锁文件在空目录独立安装生产依赖，按 SHA-256 校验固定的 Node.js Windows 发行包和 WebView2 SDK，写入 `releases/`。仅复制程序与许可文件，不从运行中的用户目录复制数据。重新打包的时间戳和编译产物可能不同。

发布前请在安装目录以外重新解压测试，核对版本、无初始联系人、无密钥、能启动和彻底退出。例如在源码目录执行 `D:\qa\Goodhell\runtime\node\node.exe tests/portable.mjs D:\qa\Goodhell` 检查刚解压的包。此命令需要 Edge，将在该测试副本中创建临时资料，拒绝已使用的安装目录。运行隐私扫描后仍需逐项审查要发布的源码、截图、演示、依赖许可和打包内容。

## 提交更改

1. 从 main 创建小分支。尽量为行为更改加一条覆盖正常和失败情况的测试。
2. 保持既有计费渠道。成员身份、授权、预算、会话范围和写入校验由服务端负责。改动数据库时须考虑已有安装的升级。
3. PR 写清现象、修改、验证和局限。UI 变更请使用合成截图。不要提交运行数据、API 凭据、原生会话、完整日志、下载权重、未经授权的论文或第三方 SDK。
4. 提交前确认自己有权贡献相关代码和素材，注明第三方来源和许可。Goodhell 自有代码采用 [MIT](LICENSE)。
