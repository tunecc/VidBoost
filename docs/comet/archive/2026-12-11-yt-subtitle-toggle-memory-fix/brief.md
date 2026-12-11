# 目标

让「记住 YouTube 字幕状态」在「全部视频共用」和「按频道分别记住」两种范围下都能可靠工作：

- 用户通过 YouTube 原生 CC 按钮、播放器字幕菜单、`C` 快捷键，或 VidBoost 字幕面板选语言时，记录这次字幕开关选择；
- 打开其他视频时恢复对应范围的选择；
- YouTube 自身或 VidBoost 自身的自动开关不再覆盖用户已记录的选择。

# 背景与调查

## 现有实现

- 设置与默认值：`src/lib/settings.ts:95-96`、`src/lib/settings.ts:286-287`（`rememberNativeToggle` 默认 `false`，`rememberNativeToggleByChannel` 默认 `true`）。
- popup：`src/popup/App.svelte:2023-2080` 提供总开关和「全部视频共用 / 按频道分别记住」下拉。
- 记忆读写与恢复：`src/features/YouTubeSubtitleOverlay.ts:1938-2070`。
- 写入触发：`src/features/YouTubeSubtitleOverlay.ts:2085-2161` 通过 `MutationObserver` 监听 `.ytp-subtitles-button[aria-pressed]`。
- 桥接：`src/features/youtube/subtitleOverlay.page.ts:293-381` 提供 `getPlayerResponse`、频道识别、`aria-pressed` 读取和 `toggleSubtitles` 切换。
- 功能挂载条件：`src/content/index.ts:428`、`src/content/index.firefox.ts:416`，`rememberNativeToggle === true` 时也会挂载字幕覆盖层特性。

## 参考项目

README 已注明该功能参考 `https://github.com/xlch88/YouTubeTweak`（`README.md:204-206`）。

- 参考仓库 `xlch88/YouTubeTweak`：MIT，426 stars，最近 push 2026-12-01，仍在维护。
- 关键实现 `src/inject/plugins/player-subtitle.ts`。
- 关键修复 commit `45486c0`（2026-10-14，`fix(subtitles): remember manual subtitle toggles`）：
  - 只在可信用户手势后记录：`C` 键、`.ytp-subtitles-button` 点击、播放器设置菜单 `menuitemradio` 点击；
  - 手势前读取 `player.isSubtitlesOn()`，`setTimeout(0)` 后再读一次，只在状态真的变化时写入；
  - 切换视频后 300ms 恢复，使用 `revision` 和 `video_id` 防止旧视频的异步结果覆盖新视频；
  - 广告（`ad-showing`）期间不记录、不恢复；
  - 自动恢复不会覆盖用户手动选择（`FUNCTIONS.md` 明确写了这一点）。
- 该项目的全局记忆和按频道记忆是两个独立开关，可同时启用；频道记录优先，全局记录兜底。

## 线上同类项目

- Chrome Web Store「Remember subtitle settings for YouTube™」（`cdapnbiifmnajacjlfiikicefmidkbdl`）：3K 用户，最后更新 2023-01-14，v1.0.7，已基本停止维护，且不开放源码。
- subtitle.im：仍在维护的商业扩展，提供按频道/按视频的 CC 规则（部分功能需 Pro），无可直接复用的开源实现。
- `code-charity/youtube`（Enhancer for YouTube，4.7k stars，持续更新）：未发现专门的原生 CC 开关记忆逻辑。

结论：`xlch88/YouTubeTweak` 是目前唯一仍在维护、开源、且近期专门修过这个问题的同类实现，本次按它的「只在用户手势后记录」模型修复。

## 现有缺陷

- D1 记录来源不可靠：`MutationObserver` 会把 YouTube 自己的自动切换、广告切换、以及 VidBoost 未加抑制的自动切换都写进记忆。`NATIVE_TOGGLE_MEMORY_SUPPRESS_MS = 600` 只覆盖部分路径，Cometix 让位时的 `ensureNativeCaptions`（`src/features/YouTubeSubtitleOverlay.ts:480`）没有抑制。结果是记忆变成「最后一次自动状态」，用户选择被覆盖。
- D2 异步写错频道：`handleNativeSubtitleButtonStateChange` 先捕获 `nextState`，再 `await requestYouTubeSubtitlePlayerData` 才拿 `channelKey`（`:2144-2148`）。等待期间换视频时，旧视频的状态会写到新视频的频道。
- D3 读改写竞态：`writeNativeToggleMemory` 每次整对象读-改-写（`:1991-2009`），快速切换或并发写入会丢失其他频道的记录。
- D4 恢复条件脆弱：只读 `aria-pressed`；按钮不存在、播放器菜单打开（`setSubtitlesEnabled` 拒绝执行）时静默失败，只靠 1.2s 的 `pollTrackChange` 重试，且没有广告保护。
- D5 设置可能静默失效：`shouldApplyNativeToggleMemory` 在「自渲染字幕开启 + 关闭跟随原生开关」时返回 `false`（`:1942-1945`），此时「记住字幕状态」开关看起来可用但实际不记录也不恢复，UI 没有提示。
- D6 现有实现没有自动化测试覆盖。

# 范围

## 目录结构

修改：

- `src/features/YouTubeSubtitleOverlay.ts`：监听可信用户手势并在状态变化后记录；手势时捕获 videoId/channelKey；移除 observer 中的记忆写入；恢复流程增加广告保护和更可靠的读取；串行化记忆写入；VidBoost 面板选语言时显式记录开启。
- `src/features/youtube/subtitleOverlay.page.ts`：在 player data 中补充 `subtitlesEnabled`、`adShowing`，恢复时使用播放器状态并保留 `aria-pressed` 回退；广告或菜单打开时拒绝切换。
- `src/features/youtube/subtitleOverlay.shared.ts`、`src/features/youtube/subtitleOverlay.ts`：同步新增的 bridge 字段和类型。
- `src/lib/i18n.ts`：更新按频道兜底文案，说明全局兜底来自「全部视频共用」模式保存的记录。
- `README.md`、`README.en.md`：更新「记住 YouTube 字幕状态」的实际行为说明。
- `docs/comet/specs/subtitle-rendering/spec.md`：如 Runtime 关联到 `subtitle-rendering` 能力，则通过 change 的 delta/目标 Spec 更新该能力的记忆行为；未关联时以本 brief 的验收为准。

新建：

- `src/features/youtube/nativeToggleMemory.ts`：记忆数据的解析、校验、合并、范围解析和恢复 key 生成等纯函数，便于单测。
- `src/features/youtube/__tests__/nativeToggleMemory.test.ts`：覆盖全局/频道写入、兜底、坏数据、并发合并等纯逻辑。
- `package.json` 新增 `test:subtitle-memory` 脚本（`tsx --test`）。

明确不建：

- 不新建设置项。
- 不新增云端同步、错误提示 UI 或其他页面。

# 非目标

- 不做「按视频记住手动选择的字幕语言」。
- 不做记忆数据的云同步或跨设备迁移。
- 不改变字幕渲染、翻译、选择器、插件兼容等现有字幕功能。
- 不改变 YouTube 自身的 CC 行为，只在本扩展范围内记录和恢复。
- 不新增存储写入失败的用户可见提示（需要时用 `console.warn`）。
- 不为 Firefox 单独设计另一套记忆逻辑。

# 约束与不变量

- 保持存储键 `yt_subtitle_native_toggle_memory` 和结构 `{ defaultEnabled?: boolean; channels?: Record<string, boolean> }`；旧数据必须继续可读。
- bridge 消息保持向后兼容，新增字段必须可选。
- 只记录 `event.isTrusted === true` 的用户手势；合成点击、程序调用一律不写入。
- 自动变化（YouTube 自身、广告、VidBoost 恢复/确保开启/插件让位）不得写入记忆。
- 恢复前必须核对当前 videoId 与请求时一致；广告期间不恢复。
- 全局模式只写 `defaultEnabled`；按频道模式只写 `channels[channelKey]`，不回写 `defaultEnabled`。
- 不破坏 `YouTubeSubtitleOverlay` 现有公共 API 和 `subtitleOverlay.page.ts` 的消息契约。
- Firefox 内容脚本路径行为一致。
- `npm run check` 必须通过；新增单测必须通过。worktree 没有 `node_modules`，构建前需安装或用主仓库依赖。

# 决定

- D1（Q1，记录方式）：记忆只由可信用户手势触发——`C` 键、`.ytp-subtitles-button` 点击、播放器设置菜单 `menuitemradio` 点击。手势前后读取 CC 状态，只有状态真的变化才写入。`MutationObserver` 只负责覆盖层跟随原生开关，不再写记忆。
- D2（Q2，全局兜底）：全局记录独立。按频道模式只写频道记录，不改 `defaultEnabled`；全局记录只在「全部视频共用」模式下写入。恢复时频道记录优先，没有频道记录再回退到已存在的全局记录；两者都没有则不动。
- D3（Q3，面板选语言）：从 VidBoost 字幕面板选择语言并成功打开原生 CC 时，按当前范围显式记录为开启。
- D4（恢复）：恢复目标按 D2 解析；跳过广告；使用播放器 `isSubtitlesOn()` 读取，`aria-pressed` 作为回退；失败不写记忆，继续由 1.2s 的 `pollTrackChange` 重试。
- D5（写入串行化）：记忆写入走单一 promise 队列，队列内重新读取并合并，避免并发读改写丢失其他频道记录；手势时捕获 videoId/channelKey，异步结果不得写到其他视频的频道。
- D6（失效提示）：`self render + 关闭跟随原生开关` 时，记忆设置不应静默失效；该组合下仍按 D1 记录并恢复原生 CC（记录与覆盖层无关）。popup 不新增禁用态，避免扩大 UI 改动。
- D7（存储）：保持 `storage.local` 和现有数据结构，不迁移、不清空旧数据；写入失败只 `console.warn`。

# 验收示例

- A1 全局模式记录关闭：用户点击原生 CC 按钮关闭字幕后，`yt_subtitle_native_toggle_memory.defaultEnabled` 为 `false`；打开另一个视频时，原生字幕自动恢复为关闭。
- A2 全局模式记录开启：用户按 `C` 键打开字幕后，`defaultEnabled` 为 `true`；打开另一个视频时，原生字幕自动恢复为开启。
- A3 按频道记录互不影响：频道 A 记录关闭、频道 B 记录开启后，分别打开两个频道的视频时恢复各自状态；`channels` 中同时保留 A、B 两条记录。
- A4 频道无记录时回退：按频道模式下，频道 C 没有记录但存在全局记录时使用全局记录；全局也没有记录时保持 YouTube 当前状态，不主动切换。
- A5 全局记录独立：按频道模式下手动切换字幕，只更新对应 `channels[channelKey]`，不修改 `defaultEnabled`。
- A6 自动变化不写入：YouTube 自动开启字幕、VidBoost 加载字幕时的确保开启、插件让位开启、恢复动作本身、广告期间的开关变化，都不改变已记录状态。
- A7 快速换视频：手势后记录完成前已切换到另一个视频时，旧视频的状态不会写到新视频的频道；无法确认频道时最多只更新全局模式下的记录。
- A8 并发写入：快速连续切换或写不同频道时，不会丢失其他频道已有记录。
- A9 广告：广告期间不记录、不恢复；正片开始后仍按记录恢复。
- A10 菜单/按钮不可用：播放器菜单打开或按钮暂不存在时恢复失败不会写入错误状态，后续 poll 继续尝试；菜单关闭后恢复成功。
- A11 面板选语言：从 VidBoost 面板选择语言并成功开启原生 CC 后，按当前范围记录为开启。
- A12 兼容旧数据：已有 `defaultEnabled` / `channels` 数据在新实现下继续生效；缺少字段或字段类型错误的记录被忽略，不影响其他频道。
- A13 检查：`npm run test:subtitle-memory` 通过，`npm run check` 通过。

# 已解决的决定问题

- Q1 → 只在用户手势后记录（D1）。
- Q2 → 全局记录独立（D2）。
- Q3 → 面板选语言计入记忆（D3）。
