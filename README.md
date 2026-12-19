# 悬浮待办 · Floating Todo Agent

Windows 桌面悬浮待办，支持日历选日、精确到分钟的提醒、重复任务和本地 Agent 接口。保留原版的迷你悬浮条、置顶和透明度设置。

<p>
  <img src="docs/images/agenda-panel.png" width="325" alt="悬浮窗日程与重复待办" />
  <img src="docs/images/agenda-plan.png" width="325" alt="选择具体日期、时分、重复和提前提醒" />
</p>

## 记一条待办

展开悬浮窗，输入 **下周一下午3点27分开会 提前10分钟**，按回车。应用会把“开会”排在下周一 15:27，并在 15:17 和 15:27 各提醒一次。

- **选日期**　点“今天 / 明天 / 后天”旁的“更多”，可以翻月或直接输入未来日期。
- **定时间**　点输入框旁的时钟，按 24 小时制设置时、分。只想记录当天的事项，可以不设时间。
- **设重复**　支持每天、工作日、每周、每月。工作日按周一至周五计算，不处理节假日调休。每月 31 日的任务在短月落到该月最后一天，之后回到 31 日。
- **收通知**　设定时间后默认到点提醒，也可加一次提前提醒。请保持应用在后台运行，开启应用内提醒和 Windows 通知。电脑休眠或系统屏蔽通知时，无法保证准时显示。

## 让本机 Agent 添加和查询

把 [skills/floating-todo](skills/floating-todo) 整个目录放入 `%USERPROFILE%\.codex\skills\`，新开会话后可以这样说。

> 用 $floating-todo 帮我加个待办，下周一下午 3 点 27 分开会，提前 10 分钟提醒。

> 看看明天悬浮窗里有哪些待办。

技能默认调用 `D:\Apps\FloatingTodo\cli.mjs`。安装在其他位置时可通过环境变量 `FLOATING_TODO_CLI` 指向 CLI 的完整路径。其他能在本机执行命令的 Agent 可以直接使用下列接口。

## 命令行

需要 Node.js 25 和本项目的 Windows 桌面程序。把 `cli.mjs` 放到 `floating-todo.exe` 同目录，CLI 仅使用 Node.js 内置模块。在 PowerShell 中运行以下示例，其中两条 `add` 会创建真实任务。

```powershell
$cli = 'D:\Apps\FloatingTodo\cli.mjs'
node $cli status
node $cli add '下周一下午3点27分开会 提前10分钟'
node $cli add '提交周报' --date 2027-01-08 --time 17:05 --repeat weekly --lead 10
node $cli list --date 2027-01-08
node $cli --help
```

| 选项 | 含义 |
| --- | --- |
| `--date` | 日期 `YYYY-MM-DD`，`list` 省略时查询今天 |
| `--time` | 24 小时制 `HH:mm` |
| `--repeat` | `none`、`daily`、`weekdays`、`weekly`、`monthly` |
| `--lead` | 提前 0 至 1440 分钟，0 表示仅到点提醒 |
| `--id` | 一次请求的 UUID。重试时复用同一编号与相同参数 |

显式选项优先于文本解析。命令返回 JSON，退出码 0 表示成功，1 表示错误，2 表示结果待确认。遇到超时，用 `node $cli result <返回的UUID>` 查询原请求。不要为同一条待办重新生成 UUID。

CLI 与桌面程序通过当前 Windows 用户的本地文件队列通信，按需启动同目录的应用。应用通过自己的存储流程处理请求，CLI 不直接写入 SQLite，也不监听网络端口。队列位于 `%APPDATA%\com.gaopengfei.floating-todo\agent\`，回执可能含有待办内容，约 7 天后在后续调用时清理。不要将应用数据目录提交到仓库。

## 构建和测试

目标平台为 Windows x64。准备 Rust stable、匹配的 C++ 构建工具和 Windows SDK、WebView2 Runtime、Node.js 25 及 Edge。前端为静态资源，构建时由 Tauri 嵌入。

```powershell
npm ci
node --test --test-isolation=none tests/*.test.js
node tests/local-agenda.mjs
cargo build --manifest-path src-tauri/Cargo.toml --locked --release --features tauri/custom-protocol --bin floating-todo
```

浏览器测试使用隔离的示例数据，截图保存在 `test-results/previews/`。如需检查已运行的 Windows 版，可执行 `npm run test:native`。它只查询程序状态，不创建待办。

默认构建输出位于 `src-tauri/target/release/`。部署时将程序、根目录的 `cli.mjs` 和构建所需的动态库放在一起。动态加载 WebView2 时还需对应架构的 `WebView2Loader.dll`。

## 版本与来源

此版本为 `0.4.1+local.1`，基于 [pisceskkk/floating-todo v0.4.1](https://github.com/pisceskkk/floating-todo/tree/63c7b7f6cf49684f74683cee0b40468e231e7f5d)，原项目见 [BUG-gao/floating-todo](https://github.com/BUG-gao/floating-todo)。保留原项目作者信息。本仓库只维护 Windows 定制版。

沿用原版应用标识和数据目录。替换前先退出应用，备份程序与 `%APPDATA%\com.gaopengfei.floating-todo\`，避免同时运行两个版本。应用内更新链接仍指向上游，安装上游版本可能覆盖本版的日程和 Agent 功能。
