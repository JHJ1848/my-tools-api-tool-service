# 连接本机工作台

工作台通过 stdio 向 MCP 客户端提供当前项目已授权的操作。适配器使用 Node.js 内置模块，可单文件运行。建议使用 Node.js 22 或 24。客户端和工作台需要运行在同一台机器上。无需打开局域网共享。

## 让 Codex 发现工作台

1. 在桌面应用中切换到需要授权的项目，打开「设置 → AI 与 Agent」。
2. 在「授权新客户端」填写名称并创建授权。先选「只读」，需要修改文档或控制窗口时使用单独的「允许修改」授权。令牌仅在创建时显示。
3. 用客户端的密钥管理方式向其进程环境提供 `MDP_AGENT_TOKEN`。不要将令牌填入仓库、命令行参数或发现文件。
4. 在 Codex 的配置中加入下列条目。用「AI 与 Agent → 复制配置」核对本机适配器的实际位置。源码运行时可指向项目的 `scripts/workbench-mcp.mjs`，绿色版使用可执行文件同级的 `resources/workbench-mcp.mjs`。

```toml
[mcp_servers.mdpreviewtool]
command = "node"
args = ['C:\Apps\MDPreviewTool\resources\workbench-mcp.mjs']
env_vars = ["MDP_AGENT_TOKEN"]
```

这是 [Codex 的本机 stdio 配置](https://learn.chatgpt.com/docs/config-file/config-reference)。其他客户端同样使用 `node`、脚本绝对路径和环境变量。更新令牌后让客户端重新启动适配器进程。修改授权范围时，先在桌面端撤销旧授权。

## 首次调用

可让 Agent 执行以下只读任务。

> 调用 workspace_get 核对授权工作区。列出 Markdown 文档，读取其中一份，按章节总结并指出引用路径。不要修改文件或打开新窗口。

适配器将原生操作名中的点替换为下划线。例如 `document.read` 暴露为 `document_read`。具体工具和参数以 `tools/list` 返回的描述与 JSON Schema 为准。只读客户端只能发现和调用只读操作。读写客户端可以申请创建或撤销授权。批准权与新令牌只留在桌面端。

| 目的 | 工具与参数 |
| --- | --- |
| 查看工作区与文档 | `workspace_get {}`、`document_list {}`、`document_read {"path":"README.md"}` |
| 在指定窗口定位 | `window_list {}` 获取窗口编号，再用 `view_open {"windowId":1,"path":"README.md"}`，替换示例编号与路径 |
| 修改阅读偏好 | `settings_get {}` 获取当前 revision，再用 `settings_update {"revision":"实际版本","changes":{"fontSize":18}}` |
| 后台搜索 | `task_search {"query":"接口"}` 返回任务 id。使用 `task_status {"id":"返回的任务 ID"}` 查询结果，或用 `task_cancel` 和相同参数取消 |
| 处理审批结果 | 若返回 `result.pending`，用 `approval_status {"id":"返回的 approvalId"}` 查询最终状态 |
| 获取变化 | `events_read {"after":0}` 读取事件，下次传入返回的 cursor。若 truncated 为真，请重新读取有关状态 |

### 双方同时修改字号的处理示例

1. Agent 调用 `settings_get` 记住当前字号和 revision，用户此时在界面另存字号。
2. Agent 沿用先前 revision 调用 `settings_update` 时得到 `CONFLICT`。读取 `error.details.current` 核对最新字号，向用户说明冲突，保留用户刚做出的选择。
3. 只有确实需要重新应用时才用新 revision 和新请求编号重提。不要自动覆盖或循环重试。

### 调试接口并核对结果

先通过 `view_api_state` 查询指定窗口的请求版本，核对目标服务和方法。使用 `view_api_edit` 修改草稿，再把返回的新 revision 和本次唯一的 requestId 传给 `view_api_send`。分别查询每次待决申请的最终结果。发送完成后重新读取状态，用当前 revision 和 lastRequestId 调用 `view_api_result` 获取已脱敏的响应。正文另需用户批准。原文可能包含业务数据，批准前请核对调用方与数据范围。

完整字段、权限以及哪些操作必须有人参与，见[操作验证矩阵](./evidence/operations.md)和[验收边界](./NATIVE_OPERATIONS.md)。

工具同时返回 JSON 文本和 `structuredContent`。后者包含 `ok`、`requestId` 和 `result` 或 `error`。当结果为等待审批时，操作尚未执行。用户拒绝、审批过期或执行失败时应向用户说明实际状态。

## 并发、取消与重连

- 每次调用自动生成独立的请求编号。需要显式标识同一次操作时，可在工具参数中传入 `_requestId`，长度 8 至 96，支持字母、数字、点、冒号、连字符和下划线。此编号在转发前移到原生请求外层，与具体工具里的业务参数 `requestId` 独立。
- 同一操作重试须使用相同的编号和参数。遇到 `CONFLICT` 先读取最新版本，确认合并内容后再用新编号提交。请勿假定工作台重启或记录过期后仍能返回此前的结果。
- 适配器允许独立请求并发执行。每次调用最多等待 30 秒。客户端的 `notifications/cancelled` 会中止适配器的等待和本机 HTTP 请求，无法撤销已经发生的外部操作。收到 `UNKNOWN_OUTCOME` 应先核对结果。适配器不会自动重发。
- 每次调用都会读取 `~/.tool-service/agent.json`。连接固定使用回环地址，先匿名核对实例编号，再沿同一条连接发送凭据。发现文件只包含端口和实例标识。请仅使用本用户受信任的发现文件。多实例调试时可追加 `--endpoint <发现文件绝对路径>`。
- 工作台重启后若提示 `INSTANCE_CHANGED`，重新获取工具列表并核对工作区。工作区变化后，旧令牌不获得新目录的权限。遇到 `UNAUTHORIZED` 或 `FORBIDDEN`，请在桌面端核对授权状态。

## 验证

在项目根目录运行 `node scripts/check-native.mjs`。它使用临时用户目录、项目原生网关和两个 stdio 客户端，验证配置防重、文档并发冲突、权限与事件隔离、审批、工作区切换和撤销。操作使用隔离文件，系统界面回调仅计数，不连接现有桌面应用。

若要验证正在运行的桌面端，在已提供令牌的终端运行 `node scripts/check-mcp.mjs`。可以用 `--adapter <实际脚本路径>` 验证安装目录中的适配器。探针会检查工具发现、并发只读调用、输入错误、进度通知与无效令牌拒绝，输出不包含文档与凭据。探针不代替对各项具体业务操作的测试。

协议参考 [MCP 2025-11-25 初始化握手](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) 和 [MCP 2026-07-28 stdio](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio)。适配器支持前者的初始化与新版逐请求元数据、`server/discover`，只声明工具能力。
