<div align="center">
  <img src="./apps/desktop/src-tauri/icons/128x128@2x.png" alt="TablePet 大肥鱼" width="128" height="128" />

# TablePet — DeepSeek「大肥鱼」跨端互动桌宠

[![CI](https://github.com/ShallowHui/TablePet/actions/workflows/ci.yml/badge.svg)](https://github.com/ShallowHui/TablePet/actions/workflows/ci.yml)
[![Release Desktop](https://github.com/ShallowHui/TablePet/actions/workflows/release.yml/badge.svg)](https://github.com/ShallowHui/TablePet/actions/workflows/release.yml)

</div>

一款支持 **Web 独立体验页**、**`<table-pet>` 可嵌入网页挂件**、**Windows** 与 **macOS** 桌面端的轻量级自主行为互动桌宠。角色视觉基于仓库原画 [deepseek.png](./deepseek.png) 1:1 还原 DeepSeek「大肥鱼」（Q 版女仆装鲸鱼娘），专注纯粹轻陪伴、丝滑 2D 骨骼物理互动与零打扰体验。

## 特性一览

- **纯 TS 零框架核心引擎（`@tablepet/core`）**：原生 WebGL2（自动降级 WebGL1 / Canvas2D）线性混合蒙皮（LBS）+ 侧视 5 层关节遮罩合成，打包后 JS 体积轻量。
- **帧率无关物理与自然动画**：兼容 60Hz / 120Hz / 144Hz 高刷屏；内置二阶阻尼弹簧（Squash & Stretch）、拖拽单摆惯性、呼吸起伏、随机眨眼、瞳孔视线跟随与三节串联鲸尾 S 型摆动。
- **纯粹轻陪伴、克制不打扰**：
  - 无饥饿度、清洁度等惩罚性数值；
  - 陪伴时长仅统计**本次运行**时间（纯内存，不落盘、无任何云端上传或遥测）；
  - 点击空白召唤自动保持旁侧安全距离（`±48px × scale`），绝不遮挡光标；
  - 桌面端工作区全透明置顶覆盖 + 系统级动态像素热区鼠标穿透，日常操作底层窗口无感，**不注册开机自启**。

## 交互方式

| 操作 | 表现 |
| :--- | :--- |
| **自主漫游** | 在视口/桌面工作区内自动走走停停、驻足张望，按移动方向平滑切换正视 / 侧视（自动镜像） / 背视 |
| **单击空白处** | 慢悠悠走至光标旁侧安全位置停下并转向正视 |
| **双击空白处** | 无缝提速为欢快快跑至光标旁侧，停步时带 Q 弹缓冲 |
| **轻点角色（戳一戳）** | 触发果冻挤压形变、轻盈起跳挥手、开心弯眼与粉色爱心粒子 |
| **头部来回轻扫（摸头）** | 切换开心弯眼表情并持续冒出小爱心 |
| **按住拖拽拎起** | 进入悬空摇晃姿态（四肢与鲸尾随拖拽速度单摆），松手落地回弹 |
| **久置无交互（3 分钟）** | 安稳打瞌睡并飘出 `Zzz` 气泡，任意交互即刻唤醒 |
| **右键角色 / 系统托盘菜单** | 打开液态玻璃极简设置卡片：查看本次陪伴时长、调节缩放（`0.7x ~ 1.4x`）、开关自由漫游、切换点击召唤模式、退出桌面端 |

---

## 环境要求

- **Node.js**：`>= 20`（推荐 22 LTS，见 [.nvmrc](./.nvmrc)）
- **包管理器**：`pnpm@9`（可通过 `corepack enable` 启用）
- **桌面端构建额外依赖**（仅开发/构建 `apps/desktop` 时需要）：
  - **通用**：Rust stable（含 `cargo` 与 `clippy`，推荐通过 [rustup](https://rustup.rs/) 安装）
  - **Windows**：Visual Studio C++ Build Tools（MSVC 工具链）与 WebView2 运行时（Windows 10/11 通常已内置）
  - **macOS**：Xcode Command Line Tools（`xcode-select --install`）

---

## 快速开始与开发命令

```bash
# 1. 安装全部工作区依赖
pnpm install

# 2. 启动 Web 独立体验页开发服务器
pnpm dev

# 3. 代码质量与单元测试
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test

# 4. 全量构建（core 库与挂件、web 体验页、desktop 前端）
pnpm build
```

### 按模块常用命令

| 场景 | 命令 |
| :--- | :--- |
| 构建 `@tablepet/core`（生成 ESM + IIFE 挂件与图集） | `pnpm --filter @tablepet/core build` |
| 构建 / 预览 Web 体验页 | `pnpm --filter web build` / `pnpm --filter web preview` |
| 从 `deepseek.png` 重新生成图集与骨骼配置 | `pnpm assets` |
| 启动离线资产分层动画预览页 | `pnpm --filter extract-assets preview` |
| 启动桌面端本地开发预览（Tauri v2） | `pnpm --filter desktop tauri:dev` |
| 构建当前平台桌面安装包（Windows NSIS `.exe` / macOS `.dmg`） | `pnpm --filter desktop tauri:build` |
| 桌面端 Rust 静态检查与单测（在 `apps/desktop/src-tauri` 目录） | `cargo clippy --all-targets -- -D warnings && cargo test` |

---

## `<table-pet>` 网页挂件嵌入指南

执行 `pnpm --filter @tablepet/core build` 后，会在 `packages/core/dist/` 生成：

- `tablepet.iife.js`：独立自执行脚本，自动注册 `<table-pet>` Web Component（Shadow DOM 样式隔离）
- `tablepet.es.js`：ESM 库入口（导出 `mountTablePet` 等 API）
- `assets/`：图集与骨骼资源目录（`atlas.webp`、`atlas.json`、`rig.json`）

将 `tablepet.iife.js` 与同级 `assets/` 目录部署到同一静态路径下即可直接嵌入任意网页。

### 方式一：单行脚本自动挂载（推荐）

```html
<script
  src="/tablepet/tablepet.iife.js"
  data-auto-mount
  data-scale="1.0"
  data-roam="true"
  data-summon="global_click"
  data-namespace="my-blog"
></script>
```

默认会自动从脚本自身 URL 推导 `assets/` 路径；若图集托管在其他路径，可通过 `data-assets-base` 显式指定。

### 方式二：声明式 `<table-pet>` 标签

```html
<script src="/tablepet/tablepet.iife.js" defer></script>
<table-pet
  scale="1.0"
  roam="true"
  summon="global_click"
  namespace="my-site"
  assets-base="/tablepet/assets"
  z-index="2147483645"
></table-pet>
```

### 支持的属性与对应 `data-*` 参数

| 标签属性 | 自动挂载脚本属性 | 说明 | 默认值 |
| :--- | :--- | :--- | :--- |
| `scale` | `data-scale` | 角色缩放倍率（`0.7` ~ `1.4`） | `1.0` |
| `roam` | `data-roam` | 是否开启自由漫游（`true` / `false`） | `true` |
| `summon` | `data-summon` | 点击空白召唤模式：`global_click` / `modifier_click` / `disabled` | `global_click` |
| `namespace` | `data-namespace` | `localStorage` 独立存储命名空间 | `widget` |
| `assets-base` | `data-assets-base` | 图集与骨骼配置文件目录 URL | 自动从脚本路径推导 `./assets` |
| `z-index` | `data-z-index` | 悬浮画布层层级 | `2147483645` |
| `debug` | `data-debug` | 是否显示骨骼、网格与命中热区调试层 | `false` |

### 方式三：ESM 编程式接入

```ts
import { BrowserPlatformAdapter, mountTablePet } from '@tablepet/core';

const adapter = new BrowserPlatformAdapter({
  kind: 'web',
  namespace: 'custom-app',
});

const handle = await mountTablePet({
  container: document.body,
  adapter,
  assetsBase: '/assets',
});

// 销毁时调用：handle.destroy();
```

---

## 桌面端平台说明

### Windows（x64 NSIS `.exe`）

- **全局召唤**：开箱支持「全局点击跟随」、「`Alt + 点击`」与「关闭」三种召唤模式。
- **便携数据存储**：偏好设置与 WebView2 缓存优先保存在 `<安装目录>/data/`（避免占用 C 盘用户目录；目录只读时自动回退至系统应用数据目录）。卸载时勾选「删除应用数据」会同步清理 `data/` 目录。

### macOS（Apple Silicon `aarch64` / Intel `x86_64` 独立 `.dmg`）

- **无感常驻**：窗口以 `Accessory` 模式运行（不在 Dock 显示，仅驻留顶部状态栏），覆盖全部桌面空间且不因「点按墙纸显示桌面」被推离。
- **辅助功能权限优雅降级**：未授权时软件无任何强制弹窗，正常运行「自主漫游 + 桌宠本体全部交互」；仅当用户在菜单主动选择「点击跟随」或「`Option + 点击`」时，按当前系统版本提供对应的系统设置授权路径指引，并支持运行时撤销/重授权安全恢复。
- **首次打开说明**：当前安装包采用 ad-hoc 签名、未进行 Apple 公证。如首次启动提示“已损坏”或“无法验证开发者”，将应用拖入「应用程序」后在终端执行以下命令即可正常打开：

  ```bash
  xattr -cr /Applications/TablePet.app
  ```

---

## 目录结构

```text
TablePet/
├── deepseek.png                  # 角色三视图原画资产
├── packages/
│   └── core/                     # @tablepet/core 零依赖纯 TS 核心引擎与 <table-pet> 挂件
│       ├── assets/               # 最终产出的 atlas.webp、atlas.json、rig.json
│       └── src/                  # math / assets / rig / anim / render / physics / behavior / interaction / ui / platform / engine
├── apps/
│   ├── web/                      # 独立在线交互体验页 (Vite)
│   └── desktop/                  # Windows & macOS 桌面客户端 (Tauri v2)
│       ├── src/                  # 前端桌面适配器（IPC / 热区同步）
│       └── src-tauri/            # Rust 原生层（透明穿透窗、全局鼠标监听、托盘与存储）
├── scripts/
│   └── extract-assets/           # 离线原画切片、AI 补全合成、表情生成与预览工具
├── .github/workflows/            # CI 检查（ci.yml）与双端安装包发布流水线（release.yml）
├── PROD.md                       # 产品需求与技术架构说明
├── PLAN.md                       # 分阶段实施计划与进度记录
└── GEMINI.md                     # 仓库编码、质量与 Git 开发规范
```

## 相关文档

- 产品需求与架构设计：[PROD.md](./PROD.md)
- 实施计划与验收进度：[PLAN.md](./PLAN.md)
- 开发与提交规范：[GEMINI.md](./GEMINI.md)
