# 目标

为 Bilibili 添加与 YouTube 版「视频下方进度条」（`yt_bottom_progress`）同款的底部精简进度条：在 B 站原生控制条自动隐藏后，于播放器底部显示一条按当前播放进度填充的精简进度条。功能默认关闭，仅真全屏（`data-screen="full"`）时显示（用户已确认），粗细可在 popup 中调节，填充使用 B 站蓝渐变（用户已确认）。

## 背景与调查结论（2026-11-29 浏览器实测）

- YouTube 版实现：`src/features/YouTubeBottomProgress.ts`，进度条元素挂载到 `#movie_player` 底部，仅当 `#movie_player.ytp-autohide`（原生控制条隐藏）且非直播时显示；粗细由 `yt_config.bottomProgressHeight`（1–20px，默认 2px）控制，红色渐变填充，250ms 同步间隔。
- B 站播放器（bpx）实测 DOM：
  - 播放器容器 `.bpx-player-container` 携带 `data-screen` 属性：`normal`（普通）/ `web`（网页全屏）/ `full`（真全屏）。
  - 控制条隐藏时容器获得 `bpx-state-no-cursor` 类；隐藏与显示状态随鼠标进出切换。
  - B 站自带完整进度条 `.bpx-player-progress`（父级 `.bpx-player-progress-wrap`）在所有模式下都跟随控制条隐藏（`visibility: hidden`）。
  - B 站自带「影子进度条」`.bpx-player-shadow-progress-area`（2px 细条）在普通模式与网页全屏下常显（控制条隐藏时仍可见、随播放前进）；样式表规则 `.bpx-player-container[data-screen="full"] .bpx-player-shadow-progress-area:not(.permanent)` 在真全屏下将其隐藏——即真全屏时控制条隐藏后屏幕上没有任何进度指示。
  - 样式表存在 `.bpx-player-shadow-progress-area.permanent` 规则（高度 30px + 时间文字），对应 B 站自身的「进度条常驻」状态；当前页面默认无此类。
- 社区经验（Bilibili-Evolved、greasyfork 脚本等）与本机实测一致：监听 `data-screen` + 自绘进度条是该需求的常见实现路径。

## 实现方案（参考 YouTube 版，Agent 决定项）

- 新建 `src/features/BilibiliBottomProgress.ts`，实现 `Feature` 接口，挂载条件 `isSiteHost('bilibili')`。
- 进度条元素挂载到 `.bpx-player-container` 底部；显示条件 = `data-screen="full"`（仅真全屏，Q1 已确认）且 `bpx-state-no-cursor`（原生控制条已隐藏）且 `video.duration` 有限可渲染；控制条重新出现或退出真全屏时隐藏我们的进度条。
- 填充配色：B 站蓝渐变（贴近 B 站原生进度条 #00a1d6 系，Q2 已确认）。
- 同步机制沿用 YouTube 版：250ms interval + VideoController 订阅，每次 sync 重新查询容器（天然覆盖 B 站 SPA 站内切换视频的场景，项目记忆 `b-spa-url-up-dom-1`）。
- 若检测到 B 站影子进度条带 `permanent` 类（B 站自身已提供常驻进度条），隐藏我们的进度条避免双重进度条。
- 直播页（`live.bilibili.com`）不启用。
- 设置存储：新增 `bb_config: { showBottomProgress?: boolean; bottomProgressHeight?: number }`（对齐 `yt_config` 命名），纳入 `CONTENT_SETTINGS_KEYS`、`DEFAULT_SETTINGS` 与 settings 归一化。
- popup：Bilibili 区块新增手风琴项（iconColor cyan，与现有 B 站项一致），含开关与 1–20px 粗细滑杆（预览样式复用 YouTube 版）。
- i18n：新增 `bb_bottom_progress*` 键（zh + en）。
- 双端注册：`src/content/index.ts` 与 `src/content/index.firefox.ts` 均需注册 feature（Firefox 走 deferred feature 表）。

# 范围

## 目录结构

- 新建 `src/features/BilibiliBottomProgress.ts`：B 站底部精简进度条 feature。
- 修改 `src/lib/settings.ts`：新增 `bb_config` 类型、默认值、归一化与 CONTENT_SETTINGS_KEYS。
- 修改 `src/content/index.ts`、`src/content/index.firefox.ts`：注册 feature、读取开关。
- 修改 `src/popup/App.svelte`：Bilibili 区块新增设置项（开关 + 粗细滑杆）。
- 修改 `src/lib/i18n.ts`：新增中英文文案键。

# 非目标

- 不改动 B 站原生进度条、影子进度条或控制条的任何行为。
- 不支持直播页（live.bilibili.com）。
- 不做交互（拖动/点击跳转）——纯显示，与 YouTube 版一致。
- 不支持非播放器页面（首页、搜索页等）。

# 验收示例

- A1：功能默认关闭；在 B 站视频页开启后，进度条只在真全屏（`.bpx-player-container[data-screen="full"]`）下出现，且仅当容器带 `bpx-state-no-cursor`（原生控制条已隐藏）且 `video.duration` 有限可渲染时显示。
- A2：真全屏控制条隐藏后，进度条填充宽度随播放进度实时前进（约 250ms 粒度）；鼠标移入使控制条重新出现、或退出真全屏（含切到网页全屏/普通模式）时，进度条隐藏。
- A3：网页全屏（`data-screen="web"`）与普通模式（`data-screen="normal"`）下，无论控制条是否隐藏，都不出现插件进度条。
- A4：popup Bilibili 区块新增「视频下方进度条」项：开关与 1–20px 粗细滑杆可用，粗细改变即时反映到真全屏进度条上并持久化（重开浏览器后仍生效）。
- A5：B 站站内切换到下一个视频（SPA 导航）后，进度条仍正常显示与前进，无需刷新页面。
- A6：Chrome 与 Firefox 构建均包含该功能（Firefox 入口同样注册 feature），且检测到 `.bpx-player-shadow-progress-area.permanent`（B 站自带常驻进度条）时插件进度条让位隐藏。
- A7：`npm run check` 通过；`npm run build:chrome` 与 `npm run build:firefox` 构建、对应包校验脚本通过。

# Open questions

- Q1（已确认）：「全屏」= 仅真全屏（`data-screen="full"`）；网页全屏不显示（B 站自带 2px 细条常显）。
- Q2（已确认）：填充配色 = B 站蓝（贴近原生进度条 #00a1d6 系）。
