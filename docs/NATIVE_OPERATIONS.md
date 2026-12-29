# 工作台原生操作与验收记录

本页记录 MDPreviewTool v1.2.0 的原生接口和本地验收结果。目标用户是使用编程 Agent 的开发者与小型团队，先解决浏览项目、定位接口、并行修改和验证结果时的反复切换。尚未实现的评审收件箱、多任务编排与品牌迁移见[产品计划](./PRODUCT_REDESIGN.md)。

## 从哪里开始

- [MCP 接入与示例](./MCP_CLIENT.md) 提供授权、配置、工具调用和冲突处理方法。
- [逐项操作表](./evidence/operations.md) 给出原生 ID、用户入口、参数、返回值、作用域与权限。
- [机器可读契约](./evidence/native.json) 包含参数 JSON Schema 与声明式控件绑定，无令牌、文档内容或个人诊断数据。
- [性能与截图](./evidence/bench/README.md) 包含同机对照、测试方法、误差和剩余回归。

## 覆盖率如何解读

本轮按独立行为登记，合并菜单、快捷键、工具栏等重复入口。例子是通过“预览”和“原文”切换阅读模式，共用 `view.mode` 的两个 mode。设置项属于参数化操作，逐字段列在 [preferences.json](../resources/static/preferences.json)。界面输入焦点、悬停动画等瞬时状态不单列成业务操作。未来功能不计入现有功能分母。

| 口径 | 本轮结果 | 解释 |
| --- | ---: | --- |
| 原生接口实测 | 80 / 80 | 工作台当前登记的操作均有结构化接口，基于实际包内注册表和独立清单逐项验证 |
| 允许经 MCP 发起 | 79 / 80 | 不向 Agent 提供最终批准工具。客户端可查询自己的申请，用户在桌面决定 |
| 读写授权后可直接调用 | 47 / 80 | 24 项只读和 23 项读写，仍受项目、版本与窗口范围限制 |
| 每次需桌面授权 | 32 / 80 | 验证脚本通过本机 IPC 确认后检查实际执行结果，收到 pending 不算通过 |
| 仅桌面用户 | 1 / 80 | `approval.decide` 绑定用户决策，不允许客户端自批 |
| 渲染器验收 | 30 / 30 | [独立浏览器测试](./evidence/view.json)，包含并发调试请求、取消、失效版本和迟到响应 |
| 界面绑定与设置 | 36 种声明式动作、34 个字段 | 核对模板和动态内容里的 data-ui 声明、操作实现和设置契约。34 个配置值均在隔离配置中更新并重读，真实系统登录启动回调被替代 |

这里的 100% 只适用于当前操作清单中的原生接口调用验证。它不表示 AI 拥有无限权限，也不表示所有参数、系统环境、用户路径与外部服务的组合都已穷举。系统选择器、令牌展示和批准等环节保留有意的人机分工。

## 从用户动作追到原生能力

| 产品场景 | 用户入口与动作 | 原生接口与关键约束 |
| --- | --- | --- |
| 工作空间 | 顶部路径、文件夹、设置里的最近目录、清理列表 | `workspace.get/set/pick/forget` 使用目录版本。Agent 可申请指定路径替代系统选择器，无法读取其他工作区历史 |
| 树与检索 | 文件侧栏、名称搜索、展开目录、定位当前文件、全局查找 | `workspace.tree`、`document.list/search`、`view.tree.*`、`view.search`。全文搜索还可走可取消的 `task.*` |
| 打开与阅读 | 文档链接、路径、标签、Ctrl+1…9、面包屑、目录、折叠、定位、页内搜索 | `view.open/heading/outline/fold/position/find`，支持指定 windowId 和预期文档。阅读位置与面板恢复经 `reading.*` |
| 原文与预览 | 查看原文、刷新、代码复制、下载、文件名、链接 | `document.read/preview/inspect` 与 `view.mode/refresh/copy/download`。Agent 也可直接读取内容，无需操作剪贴板 |
| 保存与刷新 | 外部编辑器变化、Agent 保存、文件树更新 | `document.save` 以文件 revision 或 new 为前提，同路径串行。桌面收到文件事件后同步正文与新增文件 |
| 标签与面板 | 关闭当前、关闭其他、关闭所有、右键菜单、阅读模式、侧栏、大纲、调试面板 | `view.tabs.close/menu/layout`，按窗口和项目分区，切换文档时拒绝旧操作 |
| API 草稿 | 服务地址、请求标签、从段落填充、方法、参数表、请求体、清空 | `view.api.state/configure/tab/import/edit/clear`。编辑和发送都校验草稿版本 |
| API 验证 | 发送、取消、折叠、原文、预览、展开 JSON 节点、读取结果 | `view.api.send/cancel/section/response/result`。回包只写入未变更的原标签，读取结果另需批准 |
| 网络与共享 | 状态栏开关、托盘分享、地址复制、暂停 | `server.status/share`、`view.copy`。系统托盘可直接复制工作台根地址。暂停共享保留本机服务 |
| 设置 | 分类导航、搜索、快捷键录制、逐项修改、恢复本类、导入导出、清理缓存及记录 | `settings.view/get/update/request/reset/import/export`、`cache.clear`、`view.history.clear`。冲突先核对再重提。敏感字段不导出 |
| 授权 | 添加客户端、复制配置、连接状态、撤销、允许一次、拒绝 | `agent.template/list/create/revoke`、`approval.list/status/decide`。新令牌只向本机用户展示一次，客户端无法读回 |
| 桌面 | 新建、显示、最小化、最大化与还原、缩放、关闭、取消关闭、托盘保留、退出、重启 | `window.*`、`app.restart`。窗口状态通过 ID 指定，缩放为全局偏好。退出和重启只返回已发起状态 |
| 更新与诊断 | 检查更新、查看发行说明、运行信息、脱敏诊断 | `app.info/checkUpdate/openReleases/diagnostics`，仅访问约定的公开项目发行地址 |

## 接入机制、并发与故障

1. [主进程](../electron/main.ts) 只接收受信任主框架的 IPC。浏览器不是桌面管理员。渲染脚本来自本机白名单，Markdown 每次首次渲染前经过 DOMPurify。界面与 Agent 复用业务函数，不需要截图识别、自动点击或通用脚本执行。
2. [原生注册表](../electron/native.ts) 校验调用身份、项目和 JSON 参数。[本机网关](../electron/gateway.ts) 只接收回环客户端，校验实例编号和 Bearer 令牌。局域网服务继续使用当前端口和动态候补。开启 LAN 不会开放原生控制。
3. [适配器](../scripts/workbench-mcp.mjs) 从当前用户的 `~/.tool-service/agent.json` 发现地址，先核对实例，再发送凭据。每个授权绑定一个工作区。切换目录自动暂停原共享，旧凭据不能读取新项目。原发起者可以查询自己切换动作的最小回执。
4. [配置](../electron/profile.ts) 按全局 revision 进行条件更新，遇到外部改动明确报告冲突。全局设置在 Electron 用户数据目录的 config.json 中。读取旧配置时兼容 UTF-8 BOM，格式损坏时保留备份。项目目录仍使用原 properties。阅读进度、客户端凭据摘要、外部副作用的去重记录存放在 `~/.tool-service` 下。
5. [文档服务](../electron/documents.ts) 校验路径、文件类型、链接与句柄，按文件独立排队。先同目录暂存并再次检查版本，再替换。新文件使用硬链接独占创建，需要文件系统支持。Node 无法阻止其他程序在最终元数据检查与替换之间的极短时间内抢写，不承诺跨进程绝对事务。
6. 搜索返回任务 ID，`task.status` 包含扫描进度和结果，结束后保留约五分钟。事件游标保留最近 512 条，截断时重新同步。长文在超过 64 KiB 时优先由随包的独立解析线程处理。取消不等于外部请求回滚。
7. 读写请求使用客户端作用域的 requestId 去重，内存缓存最多约 2,048 条或一小时。对外发送还会持久记录请求编号摘要。发生超时、断线、取消、重复编号但原结果不可知时，先核对真实状态。不要用新编号自动重发。
8. 调试正文仅在已记录响应、当前标签及版本匹配时返回，最多 65,536 个字符。常见敏感字段会遮蔽，无法自动判断所有业务数据是否敏感，用户批准前仍需判断数据范围。失效的结果不得用于结论。

### 旧调用方迁移

浏览器继续读取 Markdown、文档树、目录和下载链接。旧版无需凭据的保存、修改目录、控制窗口和开关服务请求不会继续得到管理权限。脚本推荐改为上述 MCP 操作。若直接集成本机 HTTP，按适配器的连接校验方式请求 `GET /api/native/operations` 和 `POST /api/native/call`，提交 `{name,args,requestId}`，返回 `{ok,result}` 或 `{ok:false,error:{code,message,details}}`。原始文件保存须同时带读取时的 revision，旧 `/api/md/save-content` 也执行同一授权和版本校验。

## 复测与限制

在 Windows 项目根目录运行以下命令。浏览器脚本需要可用的 Playwright 和 Chromium。完整证据模式的 `--online` 仅在测试检查更新时访问项目的公开 GitHub Release API。

```powershell
npm run lint
npm run build
node scripts/check-documents.mjs
node scripts/check-native.mjs
node scripts/check-view.cjs --evidence
npm run dist:app
node scripts/check-workbench.mjs --packaged --online --evidence
node scripts/check-workbench.mjs --exe --evidence
```

- [文档脚本](../scripts/check-documents.mjs) 验证并发、外部编辑、删除、目录越界、正则取消与中文文件。 [网关脚本](../scripts/check-native.mjs) 验证并发去重、不同授权、失效回执、实际切换目录与损坏配置恢复。
- [桌面脚本](../scripts/check-workbench.mjs) 在独立用户目录中加载包内主进程、预加载与实际 MCP 适配器，使用真实 stdio 客户端。覆盖本机首选端口占用、双窗口、修改冲突、任务取消、真实测试接口请求与响应、批准和拒绝。它不会接管用户已有 Codex 会话。
- 浏览器验收包括 390、1024、1440 像素宽度及 1、1.25、1.5 三种设备像素比，检查主题、[窄屏设置](./evidence/browser-narrow.png) 和访客边界。通过 127.0.0.2 来源实际请求访客分支，验证分享前后拒绝访问、分享期间仅可读取，管理、保存与 Agent 入口不可用。
- 系统目录选择器采用取消返回值，剪贴板、外部打开、启动新进程等使用隔离替身，下载在系统写入前拦截。本机批准步骤由测试脚本通过受信任 IPC 代为完成。Windows 登录启动项没有写入用户注册表。未验证 MSI/NSIS 覆盖升级或跨机器真实局域网体验。
- [绿色版独立启动](./evidence/distribution.json) 另以独立用户目录启动实际 MDPreviewTool.exe，确认打包身份、页面加载、适配器位置、只读工具发现、文档读取及授权撤销。
- [性能脚本与限制](./evidence/bench/README.md) 包括样本、并发数、冷热启动、帧间隔和资源占用。测试环境的系统负载会变化，请以同环境复测为准。
