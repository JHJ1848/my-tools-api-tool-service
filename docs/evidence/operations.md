# 工作台原生操作验证矩阵

由 scripts/check-workbench.mjs 从实际包内注册表和调用记录生成。每行是一项结构化操作，同一操作的菜单、按钮和快捷键合并登记。参数后的问号表示可选。完整参数约束及控件映射见 [native.json](./native.json)。

已验证 80/80 个登记操作，MCP 调用 79 项，桌面专属 1 项。MCP 中只读 24 项，读写 23 项，单次人工授权 32 项。已检查 36 种声明式界面动作和 34 个设置字段的契约映射。具体分支和系统替身见 [验收边界](../NATIVE_OPERATIONS.md)。

| 原生操作 | 用户入口 | 输入 | 输出 | 范围与并发依据 | 权限 | 验证 |
| --- | --- | --- | --- | --- | --- | --- |
| `events.read` | 状态同步 | after? | events, cursor, truncated | 客户端游标 | 只读 | MCP |
| `approval.status` | 授权结果 | id | status, result 或 error | 申请 ID、单次决定 | 只读 | MCP |
| `approval.list` | 本机授权面板 | — | 待决请求数组 | 申请 ID、单次决定 | 只读 | MCP |
| `approval.decide` | 允许一次 / 拒绝 | id, approve | status, error?, issued?（仅桌面） | 申请 ID、单次决定 | 仅桌面 | IPC |
| `reading.get` | 恢复阅读记录 | windowId | workspace, positions, layout | 项目与窗口 | 只读 | MCP |
| `reading.remember` | 记住阅读进度与面板 | windowId, workspace, path?, top?, layout? | saved | 项目与窗口 | 读写 | MCP |
| `reading.clear` | 清除阅读记录 | windowId | cleared | 项目与窗口 | 逐次确认 | MCP |
| `task.search` | 后台搜索 | query, scope?, limit?, caseSensitive?, regex? | id, status | 任务 ID 与调用方 | 只读 | MCP |
| `task.status` | 任务进度与结果 | id | status, progress, result 或 error | 任务 ID 与调用方 | 只读 | MCP |
| `task.cancel` | 取消搜索 | id | id, status | 任务 ID 与调用方 | 只读 | MCP |
| `settings.get` | 设置中心 | — | values, revision, schema, legacy | 全局设置版本 | 只读 | MCP |
| `settings.update` | 修改设置 / 快捷键 / 外观 | changes, revision | values, revision, restart | 全局设置版本 | 读写 | MCP |
| `settings.request` | 敏感设置确认 | changes, revision | revision, restart | 全局设置版本 | 逐次确认 | MCP |
| `settings.reset` | 单项、分组及全部重置 | keys, revision | values, revision, restart | 全局设置版本 | 读写 | MCP |
| `settings.export` | 导出设置 | — | values（排除敏感字段） | 全局设置版本 | 只读 | MCP |
| `settings.import` | 导入设置 | values, revision | values, revision, restart | 全局设置版本 | 读写 | MCP |
| `cache.clear` | 清除缓存 | — | cleared | 当前实例 | 读写 | MCP |
| `workspace.get` | 工作区信息 | — | 目录、revision、最近记录（仅桌面） | 当前项目版本 | 只读 | MCP |
| `workspace.set` | 输入目录 / 最近项目 | path, revision | 切换回执或当前配置 | 当前项目版本 | 逐次确认 | MCP |
| `workspace.pick` | 选择文件夹 | revision | 切换回执或 cancelled | 当前项目版本 | 逐次确认 | MCP |
| `workspace.forget` | 清除最近记录 | revision | 当前配置和新版本 | 当前项目版本 | 逐次确认 | MCP |
| `workspace.reveal` | 在资源管理器显示 | path? | revealed | 当前项目版本 | 逐次确认 | MCP |
| `document.list` | 文件树 / 目录 | scope? | files | 项目与文件快照 | 只读 | MCP |
| `workspace.tree` | 打开文件侧栏 | scope?, currentPath? | sidebar, files, directories, workspaceConfig | 当前项目版本 | 只读 | MCP |
| `document.preview` | 渲染文档 | path | content, headings, apiSections, revision, engine | 项目与文件快照 | 只读 | MCP |
| `document.read` | 查看源码 / 获取内容 | path | content, revision, size, lastModified | 项目与文件快照 | 只读 | MCP |
| `document.inspect` | 文档大纲 / 接口识别 | path | headings, api, revision | 项目与文件快照 | 只读 | MCP |
| `document.save` | 文档保存 | path, content, revision | path, revision, size, lastModified | 文件版本、单路径队列 | 读写 | MCP |
| `document.search` | 工作区搜索 | query, scope?, limit?, caseSensitive?, regex? | matches, truncated | 项目与文件快照 | 只读 | MCP |
| `server.status` | 共享状态 | — | 实际端口、地址、共享状态 | 当前实例 | 只读 | MCP |
| `server.share` | 开启 / 暂停局域网 | enabled, revision | running, status | 当前实例 | 逐次确认 | MCP |
| `agent.template` | 复制 MCP 配置 | — | mcpServers | 项目与授权 ID | 只读 | MCP |
| `agent.list` | Agent 连接与诊断 | — | clients, script, endpoint, config | 项目与授权 ID | 逐次确认 | MCP |
| `agent.create` | 添加授权 | label, access | id，明文令牌仅桌面一次 | 项目与授权 ID | 逐次确认 | MCP |
| `agent.revoke` | 撤销授权 | id | revoked | 项目与授权 ID | 逐次确认 | MCP |
| `settings.view` | 设置导航与搜索 | windowId, section?, query?, open? | open, section, query, sections | 窗口与导航上下文 | 读写 | MCP |
| `view.menu` | 文件、视图、窗口及标签右键菜单 | windowId, menu, path? | menu | 窗口与导航上下文 | 读写 | MCP |
| `view.state` | 标题栏、标签栏与阅读状态 | windowId | path, navigation, mode, layout, tabs | 窗口与导航上下文 | 只读 | MCP |
| `view.open` | 文件树、文档标签、地址栏、Ctrl+1…9 | windowId, path, headingId?, expectedPath?, force? | 文档与窗口状态 | 窗口与导航上下文 | 读写 | MCP |
| `view.refresh` | 刷新当前文档 | windowId, expectedPath? | 文档与窗口状态 | 窗口与导航上下文 | 读写 | MCP |
| `view.mode` | 预览、原文本 | windowId, mode, expectedPath? | mode, path | 窗口与导航上下文 | 读写 | MCP |
| `view.position` | 滚动与返回顶部 | windowId, progress, expectedPath? | progress | 窗口与导航上下文 | 读写 | MCP |
| `view.outline` | 大纲与标题查找 | windowId, query?, expectedPath? | path, headings | 窗口与导航上下文 | 只读 | MCP |
| `view.heading` | 大纲跳转、面包屑与标题定位 | windowId, headingId, expectedPath? | headingId, path | 窗口与导航上下文 | 读写 | MCP |
| `view.fold` | 大纲展开、章节折叠 | windowId, headingId, target, collapsed, expectedPath? | headingId, target, collapsed | 窗口与导航上下文 | 读写 | MCP |
| `view.layout` | 视图菜单、面板与沉浸阅读 | windowId, sidebar?, outline?, api?, immersive? | 面板可见性 | 窗口与导航上下文 | 读写 | MCP |
| `view.tabs.close` | 标签菜单、Ctrl+W | windowId, strategy, path?, expectedPath? | 剩余标签与当前文档 | 窗口与导航上下文 | 读写 | MCP |
| `view.tree.search` | 按文件名、路径筛选 | windowId, query | files | 窗口与导航上下文 | 读写 | MCP |
| `view.tree.folder` | 文件树展开、收起 | windowId, path, expanded | path, expanded | 窗口与导航上下文 | 读写 | MCP |
| `view.tree.reveal` | 定位当前文件 | windowId, expectedPath? | path | 窗口与导航上下文 | 读写 | MCP |
| `view.find` | Ctrl+F、本页搜索、上一个、下一个 | windowId, action, query?, caseSensitive?, wholeWord?, expectedPath? | 匹配数量及当前位置 | 窗口与导航上下文 | 读写 | MCP |
| `view.search` | 双击 Shift 与全局搜索 | windowId, action, query?, path? | 匹配行、文件、截断状态或窗口状态 | 窗口与导航上下文 | 读写 | MCP |
| `view.copy` | 复制文件名、链接、代码、局域网分享 | windowId, kind, path?, codeIndex?, expectedPath? | copied, kind | 窗口与导航上下文 | 逐次确认 | MCP |
| `view.download` | 下载原文 | windowId, expectedPath? | started, path | 窗口与导航上下文 | 逐次确认 | MCP |
| `view.history.clear` | 隐私与数据 › 清除历史 | windowId | cleared | 窗口与导航上下文 | 逐次确认 | MCP |
| `view.api.state` | 接口调试面板、状态与版本 | windowId | revision, origin, tabs, pending | 窗口、标签、请求版本或编号 | 逐次确认 | MCP |
| `view.api.configure` | 服务地址与端口 | windowId, revision, host, port | 新请求状态 | 窗口、标签、请求版本或编号 | 逐次确认 | MCP |
| `view.api.tab` | 请求标签新增、切换与关闭 | windowId, revision, action, tabId? | activeTabId, tabs, revision | 窗口、标签、请求版本或编号 | 逐次确认 | MCP |
| `view.api.edit` | HTTP 方法、URL、路径参数、查询参数及请求体 | windowId, revision, method?, pathTemplate?, pathParams?, queryParams?, body? | 新请求版本 | 窗口、标签、请求版本或编号 | 逐次确认 | MCP |
| `view.api.import` | 从请求参数或请求体调用 | windowId, revision, headingId | 新请求状态 | 窗口、标签、请求版本或编号 | 逐次确认 | MCP |
| `view.api.clear` | 清空请求 | windowId, revision | 重置后的请求状态 | 窗口、标签、请求版本或编号 | 逐次确认 | MCP |
| `view.api.send` | 发送请求 | windowId, revision, requestId | status, recorded, outcome, requestId | 窗口、标签、请求版本或编号 | 逐次确认 | MCP |
| `view.api.cancel` | 取消请求 | windowId, requestId | cancelled, outcome | 窗口、标签、请求版本或编号 | 逐次确认 | MCP |
| `view.api.section` | 请求参数、请求体、响应面板折叠 | windowId, section, collapsed | section, collapsed | 窗口、标签、请求版本或编号 | 读写 | MCP |
| `view.api.result` | 读取已返回的响应正文 | windowId, revision, requestId | status, format, body, truncated | 窗口、标签、请求版本或编号 | 逐次确认 | MCP |
| `view.api.response` | 响应原文、JSON 预览与节点折叠 | windowId, revision, mode, pointer?, collapsed? | mode, pointer, collapsed | 窗口、标签、请求版本或编号 | 逐次确认 | MCP |
| `window.list` | 窗口列表 | — | 窗口状态数组 | 窗口 ID | 只读 | MCP |
| `window.new` | 新建窗口 | path? | windowId, visible | 窗口 ID | 逐次确认 | MCP |
| `window.state` | 窗口状态 | windowId | 窗口状态 | 窗口 ID | 只读 | MCP |
| `window.show` | 托盘打开工作台 | windowId | 窗口状态 | 窗口 ID | 逐次确认 | MCP |
| `window.minimize` | 最小化 | windowId | requested | 窗口 ID | 逐次确认 | MCP |
| `window.maximize` | 最大化 / 还原 | windowId, enabled? | requested | 窗口 ID | 逐次确认 | MCP |
| `window.zoom` | 放大、缩小、还原 | windowId, action | uiScale | 窗口入口、全局比例 | 读写 | MCP |
| `window.close` | 关闭窗口 | windowId | requested | 窗口 ID | 逐次确认 | MCP |
| `window.performClose` | 关闭确认 / 取消 | windowId, action, remember? | requested 或 open | 窗口 ID | 逐次确认 | MCP |
| `app.restart` | 重启应用 | — | requested | 当前实例 | 逐次确认 | MCP |
| `app.info` | 关于 | — | 版本、平台、实际端口 | 当前实例 | 只读 | MCP |
| `app.diagnostics` | 复制诊断信息 | — | 脱敏诊断 | 当前实例 | 只读 | MCP |
| `app.checkUpdate` | 检查更新 | — | version, url | 当前实例 | 逐次确认 | MCP |
| `app.openReleases` | 发行说明 | — | opened | 当前实例 | 逐次确认 | MCP |
