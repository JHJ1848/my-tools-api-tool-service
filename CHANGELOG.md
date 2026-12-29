# 更新日志 (Changelog)

本项目遵循 [语义化版本 2.0.0](https://semver.org/lang/zh-CN/) 与
[Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 规范。
所有正式发行版本发布于
[GitHub Releases](https://github.com/JHJ1848/my-tools-api-tool-service/releases)。

## [未发布]

### 计划
- 应用内自动更新（electron-updater，基于 latest.yml）

## [1.2.0] - 2026-12-29

### 新增
- 桌面工作台支持通过本机 MCP 连接编程 Agent。在「设置 → AI 与 Agent」中为当前工作区创建只读或读写授权，随时可以撤销。详见 [MCP 接入指南](https://github.com/JHJ1848/my-tools-api-tool-service/blob/v1.2.0/docs/MCP_CLIENT.md)。
- 文档、检索、窗口、标签、接口调试和设置等 80 项操作提供原生接口。Agent 可以发起 79 项，其中 32 项每次需用户确认，最终批准权保留在桌面端。[查看操作与权限表](https://github.com/JHJ1848/my-tools-api-tool-service/blob/v1.2.0/docs/evidence/operations.md)。
- 重做黑白明暗主题、半透明面板和圆角菜单。设置中心提供 9 个分类、34 项配置，支持搜索、按类恢复、导入导出和快捷键冲突提示。

### 改进
- 同一文档的写入按顺序执行，保存时检查版本。并发修改会返回冲突，重复请求可复用执行结果。接口调试的迟到响应不会覆盖新草稿。
- 长文解析移至后台，全文检索支持查看进度和取消。端口被占用时自动使用候补端口，切换端口后保留桌面阅读进度。

### 升级须知
- 局域网共享需主动开启，访客仅可阅读和下载，切换工作区会暂停共享。旧版无凭据写入脚本需迁移到已授权的接口，并在保存时提交所读取的文档版本。
- Windows x64 用户可选择 Setup 安装版、MSI、单文件便携版或 ZIP 解压版。沿用 MDPreviewTool 应用标识，MSI 默认目录为系统盘的 `Apps\MDPreviewTool`。

## [1.1.2] - 2026-11-24

### 变更
- 换用全新的极简应用图标，并统一 MSI 欢迎页、完成页和顶部横幅的标志。
- 软件名称、快捷方式、可执行文件和 Windows 发行文件统一使用无空格的 `MDPreviewTool`。
- MSI 默认安装到系统盘的 `Apps\MDPreviewTool`，安装向导仍可选择其他位置。

## [1.1.1] - 2026-11-24

### 修复
- 局域网服务遇到端口占用会自动换用可用端口，已占用端口的进程可以继续运行。桌面窗口及分享链接使用实际监听端口。
- 修复 Electron 工作台的原生通信桥加载问题。
- Windows 开发启动改用 Node.js，绿色版打包使用项目当前版本号。
- 打包菜单可直接运行发布预检。预检在临时目录构建，正式发布会先验证四种 Windows 发行包。

## [1.1.0] - 2026-09-04

### 新增
- 标准发行体系：一键发布脚本 `npm run release -- <版本号>`，自动完成
  版本号更新 → 本地全量构建验证 → 提交打标签 → 推送 → 写入 Release 说明，
  发行产物由 GitHub Actions 自动构建并上传
- CI 自动发布：推送 `v*` 标签触发 GitHub Actions，在 Windows 环境自动构建并发布
- 绿色目录版安装方式（`*-x64.zip`）：整目录下载解压后直接运行 exe，免安装
- 单文件便携版（`*-portable.exe`）：无需安装，双击即用
- CHANGELOG.md 版本变更记录

### 变更
- 仓库元数据修正：`repository` / `homepage` 指向实际 GitHub 仓库
  `JHJ1848/my-tools-api-tool-service`
- 构建脚本 `scripts/build-dist.js` 支持 `zip` 目标；`dist:all` 现生成
  NSIS / MSI / 便携版 / 绿色目录版四类产物

### 移除
- 清理 Java/Spring Boot 后端遗留代码与配置（项目已转型为纯 Electron 桌面应用）

## [1.0.0] - 2026-08-17

### 新增
- Windows 桌面端 Markdown 预览工作台首个版本
- 原生窗口：目录选择、递归扫描 `.md`、多标签、目录树、全局搜索
- Markdown 渲染：代码高亮、Mermaid 图表、KaTeX 公式、下划线 URL 严格字面量呈现
- 内网/局域网 HTTP 协同：自启本地 HTTP 服务（默认端口 `9527`），
  局域网用户浏览器访问 `http://<IP>:9527/md-view` 直接预览
- 关闭拦截：最小化到系统托盘保持共享，或彻底退出，支持记住选择

[未发布]: https://github.com/JHJ1848/my-tools-api-tool-service/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/JHJ1848/my-tools-api-tool-service/compare/v1.1.2...v1.2.0
[1.1.2]: https://github.com/JHJ1848/my-tools-api-tool-service/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/JHJ1848/my-tools-api-tool-service/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/JHJ1848/my-tools-api-tool-service/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/JHJ1848/my-tools-api-tool-service/releases/tag/v1.0.0
