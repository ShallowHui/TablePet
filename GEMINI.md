# TablePet 开发规范

本文件为 `TablePet` 仓库的代码开发规范与常用工程命令（Node >= 20，`pnpm@9` Monorepo）。

## 常用命令

- 安装依赖：`pnpm install`
- 本地开发（Web 体验页）：`pnpm dev`
- 全量构建：`pnpm build`
- 按子包构建：`pnpm --filter @tablepet/core build`、`pnpm --filter web build`、`pnpm --filter desktop build`
- 代码检查：`pnpm lint`
- 格式检查 / 格式化：`pnpm format:check` / `pnpm format`
- 类型检查：`pnpm typecheck`
- 运行单元测试：`pnpm test`
- 资产管线与分层预览：`pnpm assets` / `pnpm --filter extract-assets preview`
- 桌面端开发 / 打包：`pnpm --filter desktop tauri:dev` / `pnpm --filter desktop tauri:build`
- 桌面端 Rust 检查与测试（在 `apps/desktop/src-tauri` 目录）：`cargo check --all-targets`、`cargo clippy --all-targets -- -D warnings`、`cargo test`

## 编码原则

- **简洁专注**：函数和类保持单一职责，优先使用早返回，避免过深嵌套与重复代码。
- **复用与一致**：优先复用项目已有实现，保持命名、目录结构和代码风格统一。
- **必要注释**：仅在关键接口或非显而易见的逻辑处补充简明注释（说明原因而非复述代码），不删除无关既有注释。
- **Bug 修复注释**：每次修复完一个 Bug 问题后，都需要在相关代码处添加好注释，说明更改的原因。
- **改动聚焦**：只修改与当前任务相关的代码，不做无关重构。

## 质量与安全

- **错误处理**：不静默忽略异常或错误返回值，做好边界与输入校验。
- **敏感信息**：严禁在代码中硬编码密钥、Token 或本地绝对路径。
- **交付验证**：修改代码后运行相关测试、Lint 或构建检查，确认通过后再提交。
- **Demo 验收**：每个阶段的功能开发完成后，需要生成一个可运行的 Demo（并说明预览启动方式），供用户预览和验收，通过后再提交

## 需求同步

- **文档同步**：关于项目任何功能需求的变更，都要同步到 `PROD.md` 文件。

## 进度跟踪

- **先读进度**：每次新对话开始前，先阅读 `PLAN.md` 第 0 节「进度 TODO」，从第一个未完成项继续，不重复已完成的工作。
- **及时标记**：开始某项时标为 `[~]`；完成并通过验证后标为 `[x]`，并与对应代码放在同一次提交中；遇到阻塞标为 `[!]` 并在行尾注明原因。
- **更新状态**：每次更新 TODO 时同步修改「当前状态」与「最近更新」日期。
- **验收节点**：遇到带 ⏸ 的项必须暂停，等待用户确认后再继续下一阶段。
- **计划变更**：实施步骤有增删或调整时，同步修改 `PLAN.md` 中的对应章节与 TODO 列表。

## Git 规范

- 每次提交聚焦单一变更，提交前检查 `git status` 与 `git diff`。
- 提交信息使用简洁的 Conventional Commits 格式，且描述内容统一使用中文（如 `feat: 新增...`、`fix: 修复...`、`docs: 更新...`、`refactor: 重构...`）。
- 及时配置 `.gitignore`，避免提交构建产物、依赖目录和个人环境配置。
