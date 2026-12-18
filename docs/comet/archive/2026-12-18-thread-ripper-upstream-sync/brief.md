# 目标

把 VidBoost 的 B 站线程撕裂者 / 屏蔽 P2P 页面端实现（2026-10-11 移植自 Make-Bilibili-Great-Than-Ever-Before PR #31，commit `a31eea9`）全量同步到上游最新基线（`6c71909`，2026-12-09），并保留 VidBoost 独有的「加速地区偏好（auto/大陆/海外）」与页面脚本懒启动架构。

用户已确认（Q1）：选择「全量同步上游引擎」——在定向同步全部修复的基础上，把引擎 / host-model / 调度器整体替换为上游 `6c71909` 版本。

# 背景与调研结论（2026-12-18）

## 参考项目拉取结果

- `/Users/tune/Downloads/ripper/Bilibili-thread-ripper`（BTR，独立油猴脚本，非 VidBoost 上游）：本地已是 `4509919`（2026-12-08，release 2026.12.9.1），`git fetch` 后 0 落后，无新提交。其架构为全接管 / 直播 / 回放 / 内存缓存，与 VidBoost 的线程撕裂者实现不同。其中 2026-10-17 `6bf1e44`（#47）修复「中继地址被换到普通节点导致 403」，与 MBGTE #37 结论一致，佐证本次对 `/v1/resource` 换签适配的修正。
- `/Users/tune/Downloads/ripper/Make-Bilibili-Great-Than-Ever-Before`（MBGTE，VidBoost 线程撕裂者的实际上游）：拉取到 `34db88d`（2026-12-14）。自 `a31eea9` 后涉及 `thread-ripper` / `no-p2p` / `player` 的提交：
  - `9163332` (#33) refactor(thread-ripper): simplify
  - `e7e8e5a` (#34) fix/refactor(thread-ripper): reduce stall, less code
  - `e91ff69` (#35) P2P 域名补充 `.mountaintoys.cn`、`.bvmlt.top`
  - `2cd4acf` (#36) 匹配内嵌播放器 `player.bilibili.com/player.html*`
  - `21d5ac3` (#37) stop moving `/v1/resource` to other hosts
  - `f3f85fe` (12-04) detect and defuse P2P from mirror host redirection
  - `3a4d22d` (12-06) update seed hosts
  - `d392d78` (12-06) improve seed host exploration
  - `8b62cd4` (12-06) block non-Akamai CDN redirects via manual redirect mode
  - `6c71909` (12-09) simplify scheduler, host selection, and host-model
  - `29b0314` (12-09) housekeeping（仅条件改写，无行为变化）
  - `0b4ab0a`、`34db88d` defuse-storage 修复：VidBoost 无该模块，不适用

## 上游同步内容

1. 引擎与调度器（`9163332`、`e7e8e5a`、`21d5ac3`、`d392d78`、`6c71909`）：
   - 以 `needPrimary` 调度替换 `queue` / `enqueue`；`RACE_WIDTH`、`EXPLORE_WIDTH=3`、`offload`、`NO_HOST_MS=1000`；
   - 移除 `COMMIT_TIMEOUT_MS`、`HEDGE_HEADROOM`、`RATE_WINDOW_MS`、`WARMUP_WAIT_MS`、`WARMUP_CAP`、`MAX_PENDING_WARMUPS`、`DEADLINE_MS`、`rescue` / `relieve` / `endgame`、`fallbackToNative()`；warm-up 改由 serve 触发，经 `player.filesOf` 获取同视频文件；
   - `e7e8e5a` bugfix：`settleRace` 中无首字节 racer 仅在 `leader.lastByteAt > att.startedAt` 时淘汰；空闲恢复（`running.size === 0`）时 `model.noteBytes(att.startedAt)`；
   - `d392d78`：`noteProbe` / `lastProbedAt` 探测记录与未探测主机优先探索；
   - `onChunk` 重写、指数衰减速率、`flru` 头缓存、`hostsOf` 负载估算等。
2. P2P / CDN 分类与 no-p2p：
   - P2P 域名新增 `.mountaintoys.cn`（覆盖既有 `.edge.mountaintoys.cn`）、`.bvmlt.top`、`yirujs.com`；
   - 移除 `signatureFamilyOf` / `Foreign` / `Expired` / `bannedAddresses` / `acceptedFamilies` / `refusedFamilies` 等签名家族与地址封禁机制；
   - 中继地址不换签：只对 `pathname.startsWith('/upgcxcode/')` 且非 Akamai 的地址换签；`classifyCdnUrl` 先判 `mcdn-tf`，使 `/v1/resource/upgcxcode/...` 归为 `mcdn-tf` 并由 no-p2p 转为 `proxy-tf-all-ws.bilivideo.com?url=...`；
   - `Refused` 按签名地址 `href` 排除 60 秒（同一主机其他签名仍可用）；
   - 种子主机：新增 `upos-sz-staticcos-cmask.bilivideo.com`、`cn-hk-eq-01-09.bilivideo.com`、`cn-hk-eq-01-13.bilivideo.com`，移除 `upos-sz-mirrorhw.bilivideo.com`，不向 Akamai 换签；
   - `mirrorRegex` 允许 `upos-*-<带连字符主机名>`。
3. P2P 重定向防护（`f3f85fe`、`8b62cd4`）：
   - `isP2PRedirect()`：`opaqueredirect`、301/302/303/307/308，或跟随重定向后落在已知 P2P / PCDN 域名；
   - thread-ripper `fetchRange` 与 `serveDirect`：非 Akamai 主机 `redirect: 'manual'`，Akamai 主机 `redirect: 'follow'`；
   - `interceptorIndex.ts`：policy 激活且无 serve 接管时，XHR 走 `serveDirect`（`nativeFetch` 取流、检测 P2P 重定向、换未尝试候选主机重试最多 4 次、全部失败 `sink.error()`）；`onResponse` 钩子对 `fetch()` 的 P2P 重定向做同样重试，仍失败抛出 `TypeError('Failed to fetch')`；
   - `classifyResponse` 改用 `isP2PRedirect`，签名简化为 `(response, contentRange, { start, end, total })` 返回 `MediaOutcome`；`host-model` 移除 `Expired`。
4. 辅助文件同步：
   - `registry.ts` 增加 `filesByVideo` / `filesOf`，`ingestPlayinfo` 返回 `void`，移除 `mimeType` / `family`；
   - `xhr-override.ts` 移除 `fallbackToNative` 与 `onAfterXhrOpen`；`XhrSendContext` 移除 `xhr` / `originalUrl` / `timeout`；`SyntheticXhrSink` 构造参数改为 `(xhr, state)`；
   - `types.ts` 同步移除 `onAfterXhrOpen` 与上述 `XhrSendContext` 字段；
   - `range.ts` 简化（行为不变）。
5. VidBoost 本地保留项：
   - 加速地区偏好：`hostRegion` / `HostRegion`、`setRegionPreference`、`RegionFallback` 最低优先级降级（保留非偏好地区候选作为兜底）、换签主机按地区过滤；
   - 页面脚本 `bilibiliThreadRipper.page.ts` 的懒启动、localStorage 配置同步、postMessage 桥接、live 跳过；
   - manifest 已用 `*://*.bilibili.com/*` 覆盖 `player.bilibili.com`，无需改动。

# 范围

## 目录结构

### 修改

- `src/features/bilibili/threadRipper/engine.ts`：替换为上游 `6c71909` 引擎实现（保留 `window.` 前缀与本地 vendor/logger 适配）。
- `src/features/bilibili/threadRipper/engineClassify.ts`：同步上游 `classify.ts`（`isP2PRedirect`、简化 `classifyResponse`）。
- `src/features/bilibili/threadRipper/player/cdnClassify.ts`：同步上游域名 / `isP2PRedirect` / `classifyCdnUrl` / `mirrorRegex`；保留 `hostRegion`、`HostRegion`。
- `src/features/bilibili/threadRipper/player/candidates.ts`：同步上游候选生成与种子主机；移除签名家族 / `Foreign` 逻辑与 `/v1/resource` 剥离换签；保留并适配地区偏好（`RegionFallback`）。
- `src/features/bilibili/threadRipper/player/hostModel.ts`：同步上游（`probedAt` / `noteProbe` / `lastProbedAt`、按地址排除 `Refused`、移除 `Expired` / 签名家族 / 地址封禁）。
- `src/features/bilibili/threadRipper/player/registry.ts`：同步上游（`filesOf`、`filesByVideo`、`ingestPlayinfo` 返回 `void`、移除 `family` / `mimeType`）。
- `src/features/bilibili/threadRipper/player/range.ts`：同步上游简化实现。
- `src/features/bilibili/threadRipper/player/interceptorIndex.ts`：同步上游（`serveDirect`、`onResponse` 重定向重试、`player.isCandidateUsable` / `player.filesOf`、移除 `onPlayinfo` 回放）。
- `src/features/bilibili/threadRipper/noP2pPolicy.ts`：同步上游（按 `candidate.class` 分支、`toMediaAddress`、代理保留 `deadline`）。
- `src/features/bilibili/threadRipper/interceptor/xhrOverride.ts`：同步上游（移除 `fallbackToNative` / `onAfterXhrOpen`，`SyntheticXhrSink` 构造参数、`XhrSendContext` 字段）。
- `src/features/bilibili/threadRipper/types.ts`：同步上游类型（移除 `onAfterXhrOpen`、`xhr` / `originalUrl` / `timeout`）。
- `src/features/bilibili/threadRipper/bilibiliThreadRipper.page.ts`：适配新 hook 类型（移除 `onAfterXhrOpen`），保持懒启动 / 配置桥接 / live 跳过 / 地区偏好。
- `src/features/bilibili/threadRipper/__tests__/candidates.test.ts`、`cdnClassify.test.ts`、`hostModel.test.ts`、`noP2pPolicy.test.ts`、`registry.test.ts`、`range.test.ts` 等：更新到新行为并补充新增防护 / 探索 / 重定向测试。

### 新建

- `src/features/bilibili/threadRipper/__tests__/interceptorRedirect.test.ts`：覆盖 `isP2PRedirect`、`serveDirect` 与 `onResponse` 重定向换主机重试。
- `docs/comet/changes/thread-ripper-upstream-sync/specs/bilibili-thread-ripper-engine/spec.md`：页面端引擎能力完整目标规格。

### 明确不建

- 不新增 popup 设置项、设置字段、消息通道、manifest 权限或匹配规则。
- 不新增依赖（vendor 文件保持现有内联实现）。
- 不修改 `docs/comet/specs/bilibili-thread-ripper-popup/spec.md`。

# 非目标

- 不引入 BTR（Bilibili-thread-ripper）的全接管、直播 / 回放加速、内存缓存、统计面板等功能。
- 不改动 popup 设置界面、设置数据模型、互斥规则与 README 功能说明。
- 不处理与线程撕裂者 / 屏蔽 P2P 无关的 MBGTE 模块（如 defuse-storage、其他站点模块）。
- 不更新 CHANGELOG（按仓库惯例由 release 提交统一处理）。
- 不改变 VidBoost 页面脚本的懒启动、postMessage 桥接与配置存储格式。

# 验收示例

- A1（P2P 域名与分类）：`isP2PCDNDomain` 对 `29e749o.edge.mountaintoys.cn`、`b-baaa93cg2y85fbm6d2wwavz6ydx6f.edge.mountaintoys.cn`、`foo.mountaintoys.cn`、`x.bvmlt.top`、`x.yirujs.com` 返回 `true`；`classifyCdnUrl` 对 `https://xy220x202x9x135xy.mcdn.bilivideo.cn:8082/v1/resource/upgcxcode/...?...&os=mcdn` 返回 `mcdn-tf`；`isP2PRedirect` 对 `type: 'opaqueredirect'`、status 301/302/303/307/308、以及 `redirected: true` 且 `url` 落在 P2P 域名时返回 `true`，对普通 206/200 或落在非 P2P 域名的重定向返回 `false`。
- A2（中继地址不换签）：以 `/v1/resource/upgcxcode/...` 地址生成候选时，除列出的原地址外不生成任何换签候选；以普通 `/upgcxcode/...`（非 Akamai、非 P2P）地址生成候选时，仍向所有可用 upgcxcode 主机（含种子主机）生成换签候选，且换签主机列表不含 Akamai 主机与 P2P 主机。
- A3（no-p2p 策略）：`mcdn-tf`（含 `/v1/resource/upgcxcode/...`）候选转换为 `https://proxy-tf-all-ws.bilivideo.com/?url=<encode 后的原 href>`，保留原 `deadline`、`tier = Proxy`、`p2p = false`；`szbdyd` 仍按 `xy_usource` 改写为 `https://<source><原 path+query>`；`mcdn-upgcxcode` 不产生新候选。
- A4（种子主机与地区偏好）：候选种子包含 `upos-sz-staticcos-cmask.bilivideo.com`、`cn-hk-eq-01-09.bilivideo.com`、`cn-hk-eq-01-13.bilivideo.com`，不包含 `upos-sz-mirrorhw.bilivideo.com` 与 Akamai 主机；`setRegionPreference('mainland')` 时换签主机只含大陆主机，`'overseas'` 时只含海外主机，`'auto'` 时全部保留；当存在偏好地区的非 P2P 候选时，非偏好地区的 as-listed 非 P2P 候选 tier 降为 `RegionFallback` 且仍保留在候选中，不存在偏好地区候选时不降级。
- A5（403 按签名地址排除）：`recordOutcome({ hostname, href }, file, MediaOutcome.Refused, now, false)` 后，`isExcluded` 对该 `href` 返回 `true`，同一主机该文件的另一个签名地址返回 `false`；60 秒后恢复可用；`MediaOutcome` 不再包含 `Expired`，401/403 统一归类为 `Refused`。
- A6（手动重定向）：thread-ripper `fetchRange` 请求非 Akamai 主机时 fetch init 的 `redirect` 为 `'manual'`，请求 Akamai 主机时为 `'follow'`；`serveDirect` 同样按主机类型选择。
- A7（XHR 重定向重试）：仅开启屏蔽 P2P（无 serve 接管）时，媒体 XHR 由 `serveDirect` 接管；首个候选返回 302/opaqueredirect 时取消响应体、记录 `Redirect`、换未尝试的候选主机重试；成功时把状态 / 头 / 流式进度 / 响应体交付 XHR；连续 4 次仍为重定向或无可换主机时调用 `sink.error()`。
- A8（fetch 重定向重试）：`onResponse` 对 `redirected === true` 且落在 P2P 域名的媒体响应取消响应体、记录 `Redirect`、换未尝试候选用 `$fetch` 重试（最多 4 次），成功返回新响应；仍失败抛出 `TypeError('Failed to fetch')`；非媒体 URL 或未重定向响应原样返回。
- A9（引擎调度）：引擎使用 `needPrimary` 调度与 `NO_HOST_MS = 1000`；没有任何在途请求且没有可用主机持续 1 秒时以 `'no host left to take it'` 放弃任务；不再包含 `fallbackToNative`、`COMMIT_TIMEOUT_MS`、`HEDGE_HEADROOM`、`rescue` / `relieve` / `endgame` 逻辑；warm-up 在 serve 请求时触发并经 `player.filesOf` 取得同视频文件；`giveUp` 记录 `nativeRetry` 并使 XHR 失败。
- A10（上游 bugfix）：`settleRace` 中无首字节 racer 仅在 leader 于 racer 启动后仍有字节到达（`leader.lastByteAt > att.startedAt`）时才被取消；`launch` 在 `running.size === 0` 时调用 `model.noteBytes(att.startedAt)`。
- A11（探索与探测）：`launch` 对范围不小于 `FULL_SAMPLE` 的尝试调用 `noteProbe`；`lastProbedAt` 返回该主机该视频最近探测时间（未探测为 `-Infinity`）；多片任务最多在 `EXPLORE_WIDTH = 3` 个未测量主机上发起探索竞速，`choose` 对未测量主机按「层级偏好、未探测过优先、最少活跃、最早探测、随机」选择。
- A12（xhr 与类型同步）：`SyntheticXhrSink` 不再提供 `fallbackToNative`，responder 抛错时直接 `error()`；`onAfterXhrOpen` 从 hook 与 `xhrHooks` 移除；`XhrSendContext` 不含 `xhr`、`originalUrl`、`timeout` 字段。
- A13（页面引导兼容）：`bilibiliThreadRipper.page.ts` 保留懒启动（两开关都关闭时不接管页面）、localStorage 同步配置、postMessage 初始/变更同步、live 跳过、`setRegionPreference` 应用；仅开屏蔽 P2P、仅开线程撕裂者、两者同开三种配置下均能正确注册相应 phase 并正常工作。
- A14（检查与构建）：`npx vitest run src/features/bilibili/threadRipper` 全部通过；`npm run check` 通过；`npm run build:chrome` 成功。

# 约束与不变量

- 以 MBGTE `6c71909` 为同步基线；移植时保留 VidBoost 的模块路径、`logger`、本地 `vendor` 与 `window`（替代 `unsafeWindow`）适配。
- 保留 VidBoost 加速地区偏好的可观察行为：偏好地区候选优先、非偏好地区仅作兜底且不被丢弃；`auto` 与既有行为一致。
- 不破坏 `bilibiliThreadRipper.page.ts` 与内容脚本之间的 `localStorage` key、postMessage 协议、设置字段与 popup 互斥规则。
- `installNoP2p` 对 `PCDNLoader` / `BPP2PSDK` / `SeederSDK` 只定义一次且保持只读；policy / serve phase 仍按 VidBoost 的启用标志门控。
- 不新增运行时依赖；vendor 内联文件继续满足现有 `vendor.test.ts`。
- 类型检查（svelte-check）与现有全部线程撕裂者测试保持通过。

# 决策

- D1：同步基线取 MBGTE `6c71909`（2026-12-09），逐文件移植 `engine.ts`、`classify.ts`、`core/player/{candidates,cdn-classify,host-model,index,range,registry}.ts`、`utils/xhr-override.ts`、`types.ts` 到 VidBoost 对应文件。
- D2：在同步后的 `candidates.ts` / `cdnClassify.ts` 上重新实现地区偏好：保留 `hostRegion`、`HostRegion`、`setRegionPreference`，候选 tier 枚举保留 `RegionFallback`（置于 `P2P` 之后）用于降级非偏好地区 as-listed 候选；`upgcxcodeHostsOf` 继续按地区过滤并排除 P2P 与 Akamai。
- D3：移除本地 `/v1/resource` 剥离换签适配，按上游 #37 与 BTR #47 结论改为仅对 `/upgcxcode/` 前缀路径换签；`classifyCdnUrl` 先判 `mcdn-tf`，使包装地址由 no-p2p 走代理转换。
- D4：P2P 域名按上游加入 `.mountaintoys.cn`、`.bvmlt.top`、`yirujs.com`；`.mountaintoys.cn` 已覆盖既有的 `.edge.mountaintoys.cn`，测试保留对 edge 子域名的断言。
- D5：保留 VidBoost 页面脚本的懒启动 / 配置桥接 / live 跳过架构，不采用上游全局常驻 bootstrap；仅移除 `onAfterXhrOpen` 与 `fallbackToNative` 相关接口。
- D6：`player.bilibili.com` 已由 manifest `*://*.bilibili.com/*` 覆盖，不改 manifest。
- D7：不引入 BTR 的全接管 / 直播 / 回放 / 内存缓存 / 统计面板等功能。
- D8：不修改 popup 设置模型 / UI / README；新增独立能力规格 `bilibili-thread-ripper-engine`，不修改 `bilibili-thread-ripper-popup` 规格。

# 待解决问题

（无）

# 验证预期

- 单元测试：`npx vitest run src/features/bilibili/threadRipper`。
- 静态检查：`npm run check`（svelte-check）。
- 打包冒烟：`npm run build:chrome`。
