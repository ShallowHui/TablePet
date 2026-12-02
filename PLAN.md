# TablePet 实施计划（PLAN）

> 依据 `PROD.md`（DeepSeek「大肥鱼」跨端互动桌宠）制定。计划已于 2026-11-28 审批通过；实施进度以下方 TODO 列表为准。

## 0. 进度 TODO（跨对话进度记录）

> [!IMPORTANT]
> 新对话开始时先读本节，从第一个未完成项继续。状态标记：`[ ]` 未开始 · `[~]` 进行中 · `[x]` 已完成 · `[!]` 阻塞（须在行尾注明原因）。⏸ 表示需用户验收后才能继续。

**当前状态**：全部阶段（Phase 0–5）已完成并通过验证。　**最近更新**：2026-12-02

### 规划
- [x] 阅读 `PROD.md`，调研环境与原画
- [x] 编写 `PLAN.md`，确认 Q1–Q4、D1–D6
- [x] 同步已确认决策到 `PROD.md`

### Phase 0 — 工程初始化
- [x] 用户升级 Node 到 20/22 LTS（已升级至 v22.23.5）
- [x] `corepack enable` 启用 `pnpm@9`
- [x] 根配置：`package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`
- [x] 代码规范与测试：ESLint、Prettier、`.editorconfig`、`vitest.workspace.ts`
- [x] `.gitignore`、`.nvmrc`
- [x] 验证 `pnpm install / lint / typecheck`，提交 `chore: init pnpm monorepo`
- [x] 在 `GEMINI.md` 补充构建与测试命令
- [x] ⏸ 用户验收 Phase 0

### Phase 1 — 资产管线
- [x] 1a `scripts/extract-assets` 包脚手架（`sharp`、`tsx`）
- [x] 1a 三视图裁切 + 边界泛洪去背景 + 地面阴影剔除
- [x] 1a 反白去边 + 预乘 Alpha 重采样
- [x] 1a 多边形切分 5 层可见部分 + debug 覆盖图，校准坐标
- [x] 1a 合成小图单测（白边、误抠）
- [x] 1b 导出 AI 补全任务包（参考裁切 + 遮挡掩码 + 说明）
- [x] 1b AI 补全 `sideBackLeg`（≥3 个候选）
- [x] 1b AI 补全 `sideFrontLeg` 腿根延展
- [x] 1b AI 补全 `sideBody`（去腿裙底、手臂遮挡区、鲸尾腹线）
- [x] 1b AI 补全 `sideArm` 与 `sideCover` 边缘断口
- [x] 1b `completion.ts`：NCC 对齐 + Lab 色彩迁移 + 羽化合成 + 候选评分
- [x] 1b 选定结果入库 `sources/side/` + `manifest.json`
- [x] 1c 分层动画预览页 `preview/`
- [x] 1c ⏸ 用户在预览页验收分层效果
- [x] 1d 表情贴片 SVG 生成（normal / blink / happy / sleepy / blush）
- [x] 1d 图集打包，输出 `atlas.webp`、`atlas.json`、`rig.json` 并执行质量断言
- [x] ⏸ 用户验收 Phase 1

### Phase 2 — 核心引擎 `@tablepet/core`
- [x] 2a `math/`、`assets/`（图集加载、Alpha 掩码）
- [x] 2a `rig/`：三视图骨骼、网格生成、smoothstep 权重
- [x] 2a `render/`：WebGL 蒙皮、层序合成、表情贴片、粒子、阴影
- [x] 2a Canvas2D 降级、DPR 适配、上下文丢失恢复、debug 显示
- [x] 2b `physics/`：弹簧、单摆、damp（附帧率一致性测试）
- [x] 2b `anim/`：呼吸、眨眼、步态、跑步、摆尾、耳鳍、walkBlend
- [x] 2b `behavior/`：FSM、漫游选点、召唤落点、单/双击分类（附测试）
- [x] 2c `interaction/`：命中测试、戳一戳、摸头、拖拽、视线跟随
- [x] 2c `ui/`：Shadow DOM 菜单、时长格式化
- [x] 2c `platform/`：接口、`BrowserStorageAdapter`、校验迁移
- [x] 2c `engine/`：`PetEngine`、`SessionTimer`、公共 API
- [x] 2 补全单元测试并全部通过
- [x] ⏸ 用户验收 Phase 2

### Phase 3 — Web 与挂件
- [x] `widget.ts`：`<table-pet>` 元素、属性、自动挂载
- [x] core 库模式构建（ESM + IIFE + assets）
- [x] `apps/web/index.html` 体验页 + 快捷栏
- [x] ~~`apps/web/embed-demo.html` 嵌入演示~~（按需求不生成独立嵌入演示页，挂件行为由 `widget.test.ts` 验证并在 `README.md` 提供嵌入示例）
- [x] ⏸ 用户验收 Phase 3

### Phase 4a — Windows 桌面端（Tauri v2）
- [x] 安装 Rust stable + VS C++ Build Tools
- [x] Tauri 工程脚手架 + `tauri.conf.json` + capabilities
- [x] `overlay.rs`：Windows 全屏透明置顶窗、多显示器/DPI 适配
- [x] `hittest.rs`：光标轮询 + 动态穿透 + 视线坐标推送
- [x] `TauriAdapter`（store、事件、热区上报、召唤与退出）
- [x] `input/windows.rs`：低级鼠标钩子（`WH_MOUSE_LL`）+ 召唤模式过滤
- [x] `tray.rs`、干净退出流程（原 `shortcut.rs` 全局快捷键召唤已按需求移除）
- [x] Rust 单测 + `cargo clippy --all-targets -- -D warnings`
- [x] Windows 本地开发预览与可执行文件构建（`x64` NSIS `.exe` 安装向导可通过 `pnpm --filter desktop tauri:build` 生成）
- [x] ⏸ 用户验收 Phase 4a（Windows 桌面端）

### Phase 4b — macOS 桌面端适配与双端 CI/发布
- [x] `overlay.rs`（macOS 分支）：`ActivationPolicy::Accessory` + 全部桌面空间可见 + `Stationary` 防显示桌面推离 + `macOSPrivateApi` + `accept_first_mouse`
- [x] `input/macos.rs` + `permissions.rs`：`AXIsProcessTrusted` 权限检测、`CGEventTap` 左键监听与未授权优雅降级（不注册快捷键召唤）
- [x] 状态栏（Menu Bar）图标菜单、按系统版本动态显示完整权限路径指引及「点按墙纸显示桌面」温和提示
- [x] `.github/workflows/ci.yml`（Windows + macOS `cargo check / clippy / test`）与 `release.yml`（Windows `x64` NSIS `.exe` + macOS `aarch64`/`x86_64` 独立 `.dmg`）
- [x] ⏸ 用户在 Mac 真机验收 `.dmg`

### Phase 5 — 文档收尾
- [x] `README.md`
- [x] `PROD.md` 同步实现期变更
- [x] `GEMINI.md` 构建/测试命令最终确认

## 1. 目标概述

在空仓库中从零搭建 pnpm Monorepo，交付四个产物：

1. `scripts/extract-assets`：把 `deepseek.png` 离线处理成无白边分层透明切片、表情贴片与 Rig 元数据；
2. `@tablepet/core`：零框架纯 TS 内核（WebGL 蒙皮渲染 + FSM + 物理 + 交互 + 菜单 + 存储抽象）；
3. `apps/web` + `<table-pet>` 挂件：独立体验页与单文件可嵌入 Web Component；
4. `apps/desktop`：Tauri v2 Windows / macOS 全屏透明置顶穿透桌宠。

---

## 2. 现状调研结论

| 项目 | 现状 | 对计划的影响 |
| :--- | :--- | :--- |
| 仓库内容 | 仅 `PROD.md`、`GEMINI.md`（有未提交修改）、`deepseek.png`，1 个提交 | 全部从零初始化 |
| 原画 | `2151×1605`，24-bit RGB **无 Alpha**，白底；上半部为正/侧/背三视图（y≈0–915），下半部为特写面板 | 需"从边界泛洪"的抠图，不能全局抠白（白围裙/荷叶边/袜子会被误删）；脚下浅紫地面阴影需剔除，运行时改为程序绘制 |
| 表情素材 | 原画只有**睁眼**（正视张嘴笑、侧视闭嘴），无眨眼/弯眼/瞌睡帧 | `blink/happy/sleepy` 必须**程序生成**或人工补绘（见待决问题 Q3） |
| 侧视被遮挡部分 | 远侧腿、腿根、手臂遮住的衣身、裙底内侧在原画中**不存在** | 采用 **AI 补全被遮挡区域 + 人工验收**（Q4），可见像素保留原画 |
| Node | `v18.16.0`（已 EOL；`sharp ≥0.33` 要求 `≥18.17`） | 需升级到 Node 20/22 LTS（Q1） |
| pnpm | 未安装，`corepack` 可用 | `corepack enable` 激活 pnpm 9 |
| Rust | 未安装 | Phase 4 前需安装 rustup + MSVC Build Tools（Q2） |
| 平台 | 仅 Windows | macOS 端只能靠 GitHub Actions 构建 + 用户真机验证 |

---

## 3. 已确认决策

| # | 问题 | 结论 |
| :--- | :--- | :--- |
| Q1 | 运行环境 | 升级到 Node **20 LTS（或 22 LTS）**，用 `corepack` 启用 `pnpm@9` |
| Q2 | 桌面端工具链 | Phase 4 前安装 Rust（rustup stable）+ VS C++ Build Tools；macOS 由 GitHub Actions 构建 `.dmg`，用户真机实测 |
| Q3 | 表情贴片来源 | 构建时 **SVG 程序化生成**（采样肤色覆盖眼区 + 睫毛弧线 / `^_^` 弯眼 / 腮红），支持 `overrides/*.png` 手绘覆盖 |
| Q4 | 侧视分层补全 | **AI 图像编辑补全被遮挡区域 + 人工验收**：以原画裁切为参考，只重绘不可见区域，可见像素 100% 保留原画；经分层动画预览页确认无接缝后再入库（详见 Phase 1b/1c） |
| D1 | 资产入库 | AI 补全源图入库到 `scripts/extract-assets/sources/`（附生成记录），最终图集/Rig 入库到 `packages/core/assets/`；`out/`、`work/`、`debug/` 忽略 |
| D2 | `1.0x` 时角色显示高度 | **147 逻辑像素**（常量可调），图集仍按 `560px` 超清高度导出 |
| D3 | 桌面覆盖窗范围 | **当前显示器工作区（不含系统任务栏区域）**；若开启自动隐藏任务栏导致工作区等于整屏尺寸，Windows 端高度减 1px，避免触发系统全屏勿扰模式且点击任务栏不触发召唤（`PROD.md` 已同步） |
| D4 | 陪伴计时口径 | **只统计本次运行时长**，从启动/页面打开起按秒持续计时（Web 端页面隐藏时不暂停），仅保存在内存，退出或刷新即清零，**不落盘**。偏好设置（体型、漫游、召唤模式、上次位置）**仍保存到本地** |
| D5 | 执行节奏 | **每个 Phase 完成后暂停**，由你验收再进入下一阶段 |
| D6 | Canvas2D 降级能力 | 仅支持图层刚体变换（无网格形变）；WebGL1/2 共用 GLSL ES 1.00 着色器 |

---

## 4. 总体架构与关键设计

### 4.1 包依赖关系

```mermaid
flowchart LR
    PNG["deepseek.png"] --> EA["scripts/extract-assets (sharp)"]
    EA -->|"atlas.webp + atlas.json + rig.json"| CORE["packages/core (@tablepet/core)"]
    CORE --> WIDGET["core/dist: tablepet.iife.js / tablepet.es.js"]
    CORE --> WEB["apps/web (Vite)"]
    CORE --> DESK["apps/desktop/src (TauriAdapter)"]
    DESK <-->|"IPC: invoke / events"| RUST["apps/desktop/src-tauri (Rust)"]
```

### 4.2 core 内部模块（已同步到 PROD 第 6 节）

```text
packages/core/src/
├── math/          # vec2、2D 仿射 mat3、smoothstep、指数平滑 damp
├── assets/        # 图集加载、纹理管理、逐帧低分辨率 Alpha 掩码（用于像素级命中）
├── rig/           # 骨骼拓扑、世界矩阵求解、网格生成、C1 smoothstep 权重
├── anim/          # 程序化动画：呼吸/步态/跑步/摆尾/耳鳍/眨眼调度/walkBlend
├── render/        # WebGL 蒙皮渲染器、Canvas2D 降级、表情贴片、粒子、阴影
├── physics/       # 二阶阻尼弹簧、角速度单摆、帧率无关积分
├── behavior/      # FSM、漫游选点、召唤落点（旁侧安全距离）、单/双击分类器
├── interaction/   # 指针路由：悬停/戳/摸头/拖拽/视线、命中测试
├── ui/            # Shadow DOM 右键菜单、时长格式化
├── platform/      # PlatformAdapter / StorageAdapter 接口 + 浏览器实现、数据校验迁移
├── engine/        # PetEngine：主循环、尺寸/DPR、生命周期、计时器
├── index.ts       # ESM 公共 API
└── widget.ts      # <table-pet> 挂件入口
```

### 4.3 关键接口（与当前代码对齐）

```typescript
// platform/types.ts
export type SummonMode = 'global_click' | 'modifier_click' | 'disabled';

/** 与 PROD 第 7 节一致：只含偏好设置，陪伴时长不落盘 */
export interface TablePetStoreData {
  scale: number;
  roamEnabled: boolean;
  summonMode: SummonMode;
  lastAnchor: { xRatio: number; yRatio: number };
}

export interface StorageAdapter {
  load(): Promise<Partial<TablePetStoreData> | null>;
  save(data: TablePetStoreData): Promise<void>;
}

export interface Rect { x: number; y: number; w: number; h: number }

export interface PlatformCapabilities {
  exit: boolean;
  modifierSummon: boolean;
  globalClick: boolean;
  accessibilityPermissionRequired?: boolean;
  accessibilitySettingsPath?: string;
  clickWallpaperRevealsDesktop?: boolean;
  modifierKeyLabel?: string;
}

export interface PlatformAdapter {
  readonly kind: 'web' | 'widget' | 'desktop';
  readonly storage: StorageAdapter;
  readonly capabilities: PlatformCapabilities;
  /** 宿主侧"空白点击"来源（Web=window 捕获监听；桌面=Rust 全局钩子事件） */
  onBlankClick(cb: (e: { x: number; y: number; t: number; modifier: boolean }) => void): () => void;
  /** 宿主侧光标位置（桌面端穿透时 WebView 收不到 pointermove，需 Rust 推送） */
  onCursorMove?(cb: (x: number, y: number) => void): () => void;
  /** 上报交互热区（角色剪影矩形 + 已展开菜单矩形），桌面端据此切换穿透 */
  setHitRegions(rects: Rect[]): void;
  /** 托盘/状态栏要求打开菜单 */
  onOpenMenuRequest?(cb: () => void): () => void;
  /** 桌面端点击热区外时通知收起已展开菜单 */
  onOutsideClick?(cb: () => void): () => void;
  /** 托盘/宿主侧外部配置变更同步 */
  onExternalSettingsChange?(cb: (patch: Partial<TablePetStoreData>) => void): () => void;
  /** 前端配置变更后反向同步宿主（如更新托盘勾选状态） */
  notifySettingsChanged?(data: TablePetStoreData): void;
  /** 平台能力动态变化通知（如 macOS 运行时授权或撤销权限） */
  onCapabilitiesChange?(cb: (caps: PlatformCapabilities) => void): () => void;
  /** 未授权时用户在托盘选择点击召唤，通知前端弹出权限指引 */
  onAccessibilityPermissionNeeded?(cb: (requestedMode: SummonMode) => void): () => void;
  /** 打开系统辅助功能权限设置页（macOS） */
  openAccessibilitySettings?(): Promise<void>;
  /** 重新检测系统辅助功能权限并按需激活全局点击监听（macOS） */
  recheckAccessibilityPermission?(): Promise<PlatformCapabilities>;
  exit?(): Promise<void>;
}

// engine/pet-engine.ts
export interface PetEngineOptions {
  container: HTMLElement | ShadowRoot;
  adapter: PlatformAdapter;
  assetsBase: string;          // 图集所在 URL 目录
  initialOverrides?: Partial<TablePetStoreData>;
  debug?: boolean;
  preferCanvas2D?: boolean;
  clock?: () => number;        // 测试注入，默认 performance.now
  random?: () => number;       // 测试注入，默认 Math.random
}
export declare function mountTablePet(opts: PetEngineOptions): Promise<TablePetHandle>;
```

### 4.4 每帧数据流

```mermaid
sequenceDiagram
    participant RAF as requestAnimationFrame
    participant IN as interaction
    participant FSM as behavior/FSM
    participant PH as physics
    participant AN as anim
    participant RG as rig
    participant RD as render
    RAF->>IN: dt = clamp(now - last, 0, 50ms)
    IN->>FSM: 指针事件 / 召唤 / 拖拽意图
    FSM->>PH: 目标速度、挤压冲量、拖拽速度
    PH->>AN: 位置、squash、单摆角
    AN->>RG: 各骨骼局部姿态 (walkBlend 混合)
    RG->>RD: 骨骼世界矩阵 + 当前视图/表情
    RD-->>IN: 本帧剪影包围盒 → adapter.setHitRegions (变化>2px 才上报)
```

### 4.5 关键算法要点

- **帧率无关**：`damp(a, b, λ, dt) = b + (a - b)·e^(-λ·dt)`；弹簧/单摆用半隐式欧拉 + 固定 `1/240s` 子步，保证 60/120/144Hz 结果一致（有单测）；`dt` 上限 50ms 防止切后台回来"瞬移"。
- **视图选择**：按速度方向分区 `|dx| > 0.8|dy|` → 侧视（`dx<0` 时 `flipX`），`dy<0` → 背视，否则正视；加滞回阈值，避免斜向移动时来回闪切。
- **召唤落点**：目标 = 点击点 ±`48px × scale`（取靠近角色当前位置的一侧），落点被视口夹住后仍覆盖光标时换另一侧；到达后转正视。
- **单/双击分类**：首击立即进入 `Walk`；`250ms` 内距离 `<16px` 的第二击把当前移动无缝升级为 `Run`（复用同一目标，只修改速度/步频目标值，由 `walkBlend` 平滑过渡）。
- **网格与权重**：每图层按 Alpha 包围盒生成约 `24×32` 网格，剔除全透明格；每块骨骼影响区用 `smoothstep(e0, e1, d)` 连续包络、每顶点最多 4 骨骼并归一化；头顶/发箍/呆毛共用 `head` 包络。
- **侧视层序**：`sideBackLeg → sideBody → sideFrontLeg → sideArm → sideCover`，全部共享 `root` 原点矩阵，`flipX` 在 root 上施加，保证层间严丝合缝。
- **正/背视图**：只做小幅网格形变（呼吸、身体起伏、腿部交替抬起、尾巴与耳鳍摆动），大幅肢体动作仅在拥有真实分层的侧视中进行，避免单图拉伸穿帮。
- **省电**：`Sleep` 状态及页面隐藏时降到 30fps / 暂停；WebGL 上下文丢失自动重建。

---

## 5. 分阶段实施步骤

每个步骤结束都运行 `lint + typecheck + test`，按 Conventional Commits 单一变更提交。

### Phase 0 — 工程初始化

| 文件 | 说明 |
| :--- | :--- |
| [NEW] `package.json` | `private`，`engines.node >=20`，`packageManager: pnpm@9.x`；脚本 `dev / build / test / lint / typecheck / assets` |
| [NEW] `pnpm-workspace.yaml` | `packages/*`、`apps/*`、`scripts/*` |
| [NEW] `tsconfig.base.json` | `strict`、`ES2022`、`moduleResolution: bundler`、`noUncheckedIndexedAccess` |
| [NEW] `eslint.config.js`、`.prettierrc`、`.editorconfig` | typescript-eslint flat config |
| [NEW] `vitest.workspace.ts` | 统一测试入口 |
| [NEW] `.gitignore`、`.nvmrc` | 忽略 `node_modules`、`dist`、`target`、`src-tauri/gen`、`scripts/extract-assets/out`、`.DS_Store`、`*.local` |

验收：`pnpm install && pnpm lint && pnpm typecheck` 通过。提交 `chore: init pnpm monorepo`。

---

### Phase 1 — 原画切片与表情资产管线

#### [NEW] `scripts/extract-assets/`（workspace 包，依赖 `sharp`、`tsx`）

```text
scripts/extract-assets/
├── src/
│   ├── config/regions.ts     # 三视图裁剪框、侧视 5 层多边形掩码、遮挡区掩码、眼区、锚点（源图像素坐标）
│   ├── steps/background.ts   # 从裁剪框边界泛洪生成背景掩码（容差 + 黑色线稿作为天然屏障）+ 地面阴影剔除
│   ├── steps/unmatte.ts      # 反白去边：α = |C − W| / |F − W|，F 取内侧邻域前景色估计，重建 8-bit 平滑 Alpha
│   ├── steps/premultiply.ts  # 预乘 Alpha 空间下 cubic 重采样，再反预乘输出
│   ├── steps/slice.ts        # 多边形掩码（带羽化）切分图层
│   ├── steps/completion.ts   # 导出 AI 补全任务包；回收补全图：对齐 → 色彩匹配 → 只取遮挡区合成
│   ├── steps/expressions.ts  # normal（巩膜底 + 可偏移虹膜层）/ blink / happy / sleepy，SVG 合成 + overrides 覆盖
│   ├── steps/atlas.ts        # MaxRects 打包 → atlas.webp + atlas.json（帧矩形、锚点、原始偏移）
│   ├── steps/debug.ts        # 在原图上叠加掩码/锚点的调试覆盖图，便于人工校准坐标
│   └── index.ts              # 管线入口 `pnpm assets`
├── sources/                  # [入库] AI 补全后的分层源图 + manifest.json（提示词、候选编号、生成日期）
├── overrides/                # （可选）手绘覆盖贴片
├── preview/                  # 分层动画预览页（人工验收用）
└── test/                     # 合成小图单测
```

#### 1a 基础管线
裁切 → 泛洪去背景 → 反白去边 → 按多边形切出 5 层"可见部分"→ 输出 debug 覆盖图，人工校准坐标。

#### 1b 被遮挡区域 AI 补全（Q4）

| 图层 | 需要补全的不可见内容 |
| :--- | :--- |
| `sideBackLeg` | 远侧腿全貌：大腿（向上延展收进裙底）、膝、蕾丝袜、玛丽珍鞋；随后施加约 80% 景深压暗 |
| `sideFrontLeg` | 大腿根部向上延展到裙内（原画被裙摆遮住的部分） |
| `sideBody` | 去掉双腿后的裙底与衬裙内侧、鲸尾腹线闭合；**被手臂遮住的衣身/泡泡袖后方/百褶裙**（手臂摆动时会露出） |
| `sideArm` | 完整手臂：肩关节被发缕遮住的部分、袖口内侧 |
| `sideCover` | 衬裙荷叶边下摆 + 肩前浅蓝发缕/肩饰：直接取自原画，只补边缘断口 |

流程：
1. **导出任务包**：管线为每层导出「原画参考裁切（白底，2× 放大）+ 遮挡区掩码 + 文字说明」到 `work/`（忽略）；
2. **AI 补全**：调用图像生成/编辑能力（image-generator 子代理）按参考图与掩码只重绘遮挡区域，要求保持线稿粗细、配色与赛璐璐分色风格，**每层至少 3 个候选**；
3. **回收合成**（`completion.ts`）：
   - 用归一化互相关（NCC）在可见重叠区搜索平移/缩放，把候选图与原画像素级对齐；
   - 在掩码边缘的重叠环带内做 Lab 均值/方差色彩迁移，消除色差；
   - **可见区域一律取原画像素**，只在遮挡区使用补全像素，接缝处 4–8px 羽化过渡；
   - 自动评分（重叠区残差、接缝梯度突变）给候选排序，再人工挑选；
4. **入库**：选中结果写入 `sources/side/*.png`，`manifest.json` 记录提示词、候选编号与日期，保证之后可复现、可替换。

> [!NOTE]
> 若 AI 补全多轮仍达不到验收标准，会暂停并向你汇报，改为由画师提供手绘分层（管线只负责去边、对齐、打包，接口不变）。

#### 1c 分层动画预览与人工验收
- `preview/index.html`：用 Canvas2D 加载 5 层，按粗略步态/摆臂循环做刚体旋转，可切换浅/深/彩色/图片背景、单层显示、轮廓高亮、慢放；
- **验收门槛**：腿从裙内交替迈出、手臂从发缕下摆动时无断层、无白边、无色差接缝、无穿帮；**你在预览页确认后**才生成并提交最终图集。

**输出**（入库）：`packages/core/assets/atlas.webp`、`atlas.json`、`rig.json`（骨骼锚点、层序、网格参数）。

**图层清单**：`front`、`back`、`sideBackLeg`、`sideBody`、`sideFrontLeg`、`sideArm`、`sideCover`，表情 `front × eyeBase/iris/eyeLid/blink/happy/sleepy/blush`、`side × eyeBase/iris/blink/happy/sleepy/blush`（共 13 个表情贴片）。

**初始裁剪框估计**（需在 debug 覆盖图中校准）：正视 `x 0–800`，侧视 `x 817–1420`，背视 `x 1440–2151`，`y 0–915`。

**自动化校验**（单测 + 管线末尾断言）：

- 合成图测试：白底上画蓝色抗锯齿圆，去边后边缘像素颜色不偏白、Alpha 单调；
- 输出质量门槛：与透明像素相邻且 `α>0.5` 的像素中，亮度 `>0.95` 的占比低于阈值（白边检测）；白围裙内部像素保持不透明（防误抠）；
- 图集帧不重叠、尺寸符合 D2。

提交：`feat(assets): add extraction pipeline` → `feat(assets): add ai-completed side layer sources` → `feat(assets): add layer preview page` → `feat(assets): generate character atlas`。

---

### Phase 2 — 核心引擎 `@tablepet/core`

分三个子步骤，各自提交：

**2a 渲染与骨骼**（`math/ assets/ rig/ render/`）
- 图集加载（`createImageBitmap`）、纹理上传（预乘 Alpha，混合 `ONE, ONE_MINUS_SRC_ALPHA`）；
- 正/侧/背三套骨骼拓扑：`root → pelvis → spine → chest → head(earL, earR, hairTip) / armF / armB`，`pelvis → legF / legB`，`pelvis → tail1 → tail2 → tail3`；
- LBS 顶点着色器（骨骼矩阵 uniform 数组，≤16 骨骼），表情贴片作为挂在 `head` 的刚体四边形，虹膜在巩膜掩码内偏移 ≤2px；
- 粒子：爱心 / `Zzz` 精灵运行时用 Canvas 绘制成纹理，实例化绘制；脚下椭圆阴影；
- `Canvas2DRenderer` 降级；DPR 适配；上下文丢失恢复；
- 开发期 `debug` 开关：显示骨骼、网格、命中区。

**2b 行为、动画与物理**（`physics/ anim/ behavior/`）
- `Spring`（Squash & Stretch）、`Pendulum`（拖拽摇晃）、`damp`；
- 程序化动画：呼吸、眨眼调度（`3~6s`，20% 双眨）、慢走/快跑步态（抬膝剪刀差、反向摆臂、前倾）、`tail1..3` 相位差 S 型摆尾、耳鳍/发梢次级摆动、`walkBlend`；
- FSM：`Idle / Walk / Run / LookAround / HappyBounce / Sleep` + 内部态 `Dragged / Landing`，转移表与随机计时器（注入 `random`、`clock` 以便测试）；
- 漫游选点（视口内安全边距）、`roamEnabled=false` 时原地待机；`3 分钟`无交互入睡，任意交互苏醒。

**2c 交互、菜单、存储与引擎装配**（`interaction/ ui/ platform/ engine/`）
- 命中测试：指针逆变换到图层空间后采样低分辨率 Alpha 掩码；
- 交互识别：戳一戳（按下-抬起 `<200ms` 且位移 `<6px`）、拖拽（位移 `>6px`）、摸头（头部区域 1.5s 衰减窗口内累计水平位移 ≥ 阈值）、视线跟随（半径约 `300px`，仅正视待机）；
- Shadow DOM 菜单：陪伴时长（`已陪伴你 18 小时 42 分钟`）、`0.7x~1.4x` 缩放滑块、自由漫游开关、召唤模式、退出（`capabilities.exit` 为真才显示）；菜单位置夹在视口内并上报热区；
- `BrowserStorageAdapter`：`localStorage` 键 `tablepet:v1:<namespace>`，只存偏好设置；加载时校验 + 夹取 + 缺省值迁移；损坏数据回退默认值并 `console.warn`（不静默吞错）；
- `SessionTimer`：按 D4 只统计本次运行时长（纯内存，从启动/页面打开起持续计时，不因页面隐藏暂停），菜单展示 `已陪伴你 1 小时 42 分钟`；`PetEngine` 装配主循环、resize、销毁时清理所有监听。

**单元测试（Vitest，jsdom）**：物理在 60/120/144Hz 下结果误差 < 1%；FSM 关键转移；召唤落点不覆盖光标且在视口内；单/双击分类；权重归一化与连续性；骨骼矩阵组合与 `flipX` 一致性；存储校验/迁移；时长格式化；本次持续计时与不写存储。

提交：`feat(core): add skinned renderer` / `feat(core): add behavior fsm and physics` / `feat(core): add interactions, menu and storage`。

---

### Phase 3 — Web 独立版与嵌入挂件

#### [NEW] `packages/core/src/widget.ts`
- `customElements.define('table-pet', TablePetElement)`；属性：`scale`、`roam`、`summon`（`global_click | modifier_click | disabled`）、`namespace`、`assets-base`、`z-index`、`debug`（及对应自动挂载 `data-*` 属性）；
- Shadow DOM 内 `position: fixed; inset: 0; pointer-events: none` 画布层；`document` 级 `pointermove` 捕获做命中测试，命中时临时把画布切为 `pointer-events: auto`；空白点击监听为被动捕获，不阻断宿主页面；
- `<script src=".../tablepet.iife.js" data-auto-mount>` 自动插入 `<table-pet>`；`assets-base` 缺省从脚本自身 URL 推导。

#### [MODIFY] `packages/core/package.json` / [NEW] `scripts/build.mjs` & `vite.config.ts`
- 库模式输出 `dist/tablepet.es.js`（ESM API）与 `dist/tablepet.iife.js`（挂件），图集复制到 `dist/assets/`；目标体积：JS gzip < 40KB。

#### [NEW] `apps/web/`
- `index.html`：全视口桌宠体验页，全套液态玻璃 UI（左上角极简交互提示、右上角当前状态与下拉状态切换、底部 5 款氛围背景切换：晨光/深海/极光/樱空/暮海，不生成嵌入演示页）；
- 渲染后端信息打印至浏览器控制台；开发模式暴露 `window.__tablepet` 只读调试接口（生产构建移除）。

验收：`pnpm --filter web build` 产物可静态部署；挂件嵌入后宿主页面样式与点击不受影响。提交 `feat(widget): ...`、`feat(web): ...`。

---

### Phase 4a — Windows 桌面端（Tauri v2）

先聚焦本机可直接编译、运行与实测的 **Windows 桌面端**，预留平台抽象层（`input/mod.rs`、`cfg(target_os)`）供 Phase 4b 接入 macOS：

#### [NEW] `apps/desktop/src/`（前端）
- `TauriAdapter`：存储通过 Rust `tauri-plugin-store` 命令（`load_preferences` / `save_preferences`）优先写入 `<安装目录>/data/tablepet.json`（WebView2 缓存亦存放于 `<安装目录>/data/webview2`，避免占用 C 盘用户目录；若安装目录只读则自动回退系统 `app_local_data_dir`）；订阅 Rust 事件 `global-click / cursor-move / open-menu / outside-click / settings-changed / capabilities-changed / accessibility-permission-needed / before-quit`；`setHitRegions` → `invoke('set_hit_regions')`；退出经 `invoke('quit')` / `invoke('confirm_quit')`。

#### [NEW] `apps/desktop/src-tauri/`（Windows 核心与跨端抽象）

| 文件 | 职责 |
| :--- | :--- |
| `tauri.conf.json` | 窗口 `transparent / decorations:false / alwaysOnTop / skipTaskbar / resizable:false / shadow:false / visible:false`（首帧渲染后再显示）；**不含** autostart 插件 |
| `capabilities/default.json` | 最小权限：core、event、自定义命令 |
| `src/lib.rs` | Builder：插件 `store`、`single-instance`；注册命令、托盘与干净退出流程（停钩子 → 通知保存偏好 → `app.exit(0)`） |
| `src/overlay.rs` | 按光标所在显示器工作区铺满窗口（D3，不含任务栏区域，非激活显示防勿扰）、处理 DPI 与显示器变更 |
| `src/hittest.rs` | 保存前端上报的热区矩形；60Hz 线程轮询 `app.cursor_position()`，进入/离开热区时调用 `set_ignore_cursor_events(false/true)`（仅状态变化时调用）；光标靠近时向前端推送 `cursor-move` 供视线跟随 |
| `src/input/mod.rs` | `GlobalClickSource` 平台抽象；按召唤模式过滤（全局 / 修饰键 `Alt` / 关闭），点击落在热区内时忽略（交给 WebView） |
| `src/input/windows.rs` | `WH_MOUSE_LL` 低级鼠标钩子（`windows` crate），专用线程消息循环，`GetAsyncKeyState` 判断修饰键 |
| `src/state.rs` | 线程安全共享状态（`SharedState`）、热区滞回、物理/逻辑坐标换算与 `StoredPreferences` 严格反序列化校验 |
| `src/storage.rs` | 安装目录便携数据路径探测（`data/tablepet.json` 与 `data/webview2`）与只读回退逻辑 |
| `src/tray.rs` | 系统托盘菜单：打开设置、自由漫游（勾选）、召唤模式子菜单、退出；与前端设置双向同步 |
| `nsis/hooks.nsh` | Windows NSIS 卸载钩子：勾选「删除应用数据」且非升级卸载时清理 `$INSTDIR\data` |

**Rust 单测**：热区命中与滞回、物理像素↔逻辑像素坐标换算、召唤模式过滤、偏好清洗与存储路径解析；`cargo clippy --all-targets -- -D warnings`。

> [!NOTE]
> 未配置代码签名时，Windows 会出现 SmartScreen 提示；签名证书属于后续可选项，不在本计划范围内。

提交：`feat(desktop): scaffold tauri overlay` / `feat(desktop): add click-through hit testing` / `feat(desktop): add windows global click summon` / `feat(desktop): add tray and store`（原全局快捷键召唤已按需求移除）。

---

### Phase 4b — macOS 桌面端适配与双端 CI/发布

在 Windows 端验收通过后，补齐 macOS 原生能力与 GitHub Actions 双端构建发布流水线：

| 文件 | 职责 |
| :--- | :--- |
| `tauri.conf.json` | 开启 `macOSPrivateApi: true`，打包目标为 `["nsis", "dmg"]`（Windows 仅 NSIS `.exe`，macOS 标准 `.dmg`） |
| `src/overlay.rs`（macOS 分支） | `ActivationPolicy::Accessory`（不在 Dock 显示）+ 全部桌面空间可见 |
| `src/input/macos.rs` | 先 `AXIsProcessTrusted()` 检查；已授权 → `CGEventTap`（`kCGEventTapOptionDefault`）仅监听左键；未授权 → 不启动、上报 `globalClick=false`，自动降级为自主漫游 + 本体交互 |
| `src/permissions.rs` | 按 macOS 主版本区分权限设置路径（macOS 27+ 为「系统设置 → 隐私与安全 → 设备控制和数据访问」，旧版为「系统设置 → 隐私与安全性 → 辅助功能」），并检测「点按墙纸以显示桌面」配置；仅当用户主动开启「点击跟随」或「Option+点击」且未授权时，前端菜单显示友好指引并支持一键打开系统设置与重新检测 |
| `src/tray.rs` | 适配顶部状态栏（Menu Bar）图标菜单与 `Option+点击` 文案 |
| `.github/workflows/ci.yml` | PR 上运行 `lint / typecheck / test / build`（Node）与 `cargo check / clippy / test`（Windows + macOS） |
| `.github/workflows/release.yml` | `tauri-apps/tauri-action` 矩阵构建 `windows-latest`（`x64` NSIS `.exe`）与 `macos-latest`（Apple Silicon `aarch64` `.dmg` + Intel `x86_64` `.dmg` 两个独立包），打 tag 时上传 Release |

> [!NOTE]
> 当前采用 ad-hoc 签名（`signingIdentity: "-"`）、未配置 Apple 公证签名，macOS 首次启动如提示“已损坏”或“无法验证开发者”，需拖入「应用程序」后执行 `xattr -cr /Applications/TablePet.app`（详见 `README.md`）；签名证书属于后续可选项，不在本计划范围内。

提交：`feat(desktop): add macos overlay, event tap and permission fallback` / `ci: add build and release workflows`。

---

### Phase 5 — 文档与收尾

- [NEW] `README.md`：开发命令、挂件嵌入示例、桌面端构建前置条件；
- [MODIFY] `PROD.md`：Q3/Q4/D2/D3/D4 已在规划阶段同步；此处补充实现中新增的目录（`math/`、`anim/`、`interaction/`、`engine/`）及其他实现期变更；
- [MODIFY] `GEMINI.md`：补充确定后的构建与测试命令（文件开头已预留）。

---

## 6. 风险与对策

| 风险 | 影响 | 对策 |
| :--- | :--- | :--- |
| 原画为 AI 生成位图，含压缩噪点，线稿不总是闭合 | 泛洪抠图漏到角色内部 | 泛洪容差可调 + 手动"保护多边形"；debug 覆盖图人工核对 |
| AI 补全风格漂移（线稿粗细、配色、分色不一致） | 补全部分"不像原画" | 只重绘遮挡区、可见像素保留原画；NCC 对齐 + Lab 色彩迁移；多候选自动评分 + 人工挑选；预览页验收门槛；多轮不达标则改用画师手绘 |
| 侧视分层仍可能有接缝 | 走路时穿帮 | `sideCover` 遮挡腿根/肩关节；摆动角度设上限；预览页慢放逐帧检查 |
| 正/背视单图形变 | 大幅动作拉伸变形 | 正/背只做小幅形变，主要移动动画用侧视 |
| 全屏透明窗口在高分屏的 GPU 占用 | 笔记本耗电 | 睡眠/静止降帧、隐藏时暂停；目标常驻 CPU < 2% |
| macOS 无法本地验证 | 平台特定 bug 晚发现 | CI 编译检查 + 用户真机验收清单；macOS 代码严格隔离在 `cfg(target_os)` 模块 |
| 穿透切换延迟（轮询 60Hz） | 快速移入时首个点击可能落到下层窗口 | 热区外扩 6px 预切换；视情况提高到 120Hz 轮询 |
| Windows 低级钩子回调过慢会被系统摘除 | 召唤失效 | 回调只做入队，处理放到其他线程 |

---

## 7. 验证计划

### 自动化

```powershell
pnpm install
pnpm lint
pnpm typecheck
pnpm test                       # Vitest：assets 管线 + core + desktop 适配器单测
pnpm assets                     # 重新生成图集，并执行白边/误抠质量断言
pnpm --filter @tablepet/core build
pnpm --filter web build
cd apps/desktop/src-tauri; cargo clippy --all-targets -- -D warnings; cargo test
pnpm --filter desktop tauri:build   # Windows 本地出包
```

### 手动验收清单

- **资产**：在白/黑/彩色/图片背景下检查无白边；debug 覆盖图中掩码贴合轮廓；
- **资产验收**：在分层预览页中逐层、慢放检查 AI 补全部分无接缝、无色差、无穿帮；
- **Web**：漫游、三视图切换与镜像、单击慢走/双击快跑且停在光标旁、戳一戳、摸头、拖拽摇晃与落地回弹、3 分钟入睡与唤醒、右键菜单设置刷新后保留、陪伴时长刷新后从 0 重新计时、120/144Hz 显示器动画速度一致；
- **挂件**：将 `<table-pet>` 嵌入任意宿主页面后，宿主页面可正常点击和选中文字，样式无互相污染；
- **Windows**：底层窗口操作完全无感、悬停角色时可交互、全局点击/`Alt`+点击/关闭三种召唤模式、托盘菜单、退出后无残留进程、无开机自启项；
- **macOS（用户真机）**：未授权辅助功能时正常运行并降级为自主漫游 + 本体交互（无弹窗、无快捷键召唤）、点击跟随触发完整路径指引、授权后全局点击生效、状态栏菜单、无 Dock 图标。

---

## 8. 里程碑节奏

```mermaid
flowchart LR
    P0["Phase 0 工程初始化"] --> P1["Phase 1 资产管线"] --> P2["Phase 2 core 引擎 (2a/2b/2c)"] --> P3["Phase 3 Web + 挂件"] --> P4a["Phase 4a Windows 桌面端"] --> P4b["Phase 4b macOS 与 CI/发布"] --> P5["Phase 5 文档收尾"]
```

按 D5，每个 Phase 结束后会提交代码、汇报验证结果并等待你确认再继续。
