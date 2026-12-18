# B 站线程撕裂者与屏蔽 P2P 页面端引擎（完整目标规格）

本规格描述 VidBoost 在 B 站页面（MAIN world 页面脚本 `bb-thread-ripper.page.js`）上运行的「线程撕裂者」与「屏蔽 P2P」页面端实现：CDN 分类与 P2P 域名、媒体候选生成与地区偏好、no-p2p 策略、主机模型、播放器请求拦截与 P2P 重定向防护、分片并发下载引擎，以及 XHR / fetch 接管与页面引导。实现基线为 Make-Bilibili-Great-Than-Ever-Before（MIT，Sukka）commit `6c71909`（2026-12-09），保留 VidBoost 的加速地区偏好与懒启动架构。

popup 设置界面、设置数据模型、互斥规则与 README 说明由既有能力 `bilibili-thread-ripper-popup` 约束，不在本规格展开。

## 1. 模块与文件

- `src/features/bilibili/threadRipper/player/cdnClassify.ts`：P2P 域名、CDN URL 分类、镜像 / Akamai 判断、重定向判定、签名过期时间。
- `src/features/bilibili/threadRipper/player/candidates.ts`：媒体候选生成、换签、层级（tier）、地区偏好、默认候选选择。
- `src/features/bilibili/threadRipper/player/hostModel.ts`：按主机 / 视频的速度与可靠性模型（冷却、排除、探测记录、速度估计）。
- `src/features/bilibili/threadRipper/player/registry.ts`：playinfo 解析、文件与地址注册、按视频查询文件。
- `src/features/bilibili/threadRipper/player/range.ts`：HTTP `Range` / `Content-Range` / B 站 `SegmentBase` 范围解析。
- `src/features/bilibili/threadRipper/player/playinfo.ts`：捕获 `window.__playinfo__` 与 playurl XHR / fetch 响应。
- `src/features/bilibili/threadRipper/player/interceptorIndex.ts`：播放器请求拦截器（capture / policy / serve 三阶段）与 `serveDirect`、`onResponse` 重定向防护。
- `src/features/bilibili/threadRipper/noP2pPolicy.ts` 与 `noP2pMocks.ts`：no-p2p 候选过滤策略与三个 P2P SDK 全局的只读 mock。
- `src/features/bilibili/threadRipper/engine.ts` 与 `engineClassify.ts`：线程撕裂者 serve phase 与响应 / 错误分类。
- `src/features/bilibili/threadRipper/interceptor/xhrOverride.ts`：`XMLHttpRequest` 接管与合成响应 sink。
- `src/features/bilibili/threadRipper/bilibiliThreadRipper.page.ts`：页面入口引导、配置同步与 phase 注册。
- `src/features/bilibili/threadRipper/types.ts`：页面脚本 hook 类型。

## 2. CDN 分类与 P2P 域名（`cdnClassify.ts`）

- `knownP2pCdnDomainPattern` 至少包含：`302ppio`、`302kodo`、`.mcdn.bilivideo`、`szbdyd.com`、`.nexusedgeio.com`、`.ahdohpiechei.com`、`.mountaintoys.cn`、`.bvmlt.top`、`yirujs.com`、`upos-sz-mirror14b.bilivideo.com`。
- `isP2PCDNDomain(hostname)`：命中上述关键字，或首段子域名包含 `302`（如 `upos-sz-302ppio.bilivideo.com`）时为 `true`。
- `mirrorRegex` 匹配 `upos-*-<非 302 主机名>`（允许主机名后缀包含连字符）与 `upos-tf-*` / `proxy-tf-*` 的 `/upgcxcode` 路径。
- `isMirrorHost(hostname)`、`isAkamaiHost(hostname)`（`.akamaized.net` 后缀）。
- `isP2PRedirect(response)`：满足以下任一条件时为 `true`：
  - `response.type === 'opaqueredirect'`；
  - `response.status` 为 301 / 302 / 303 / 307 / 308；
  - `response.redirected === true` 且 `new URL(response.url).hostname` 命中 `isP2PCDNDomain`。
  其余情况为 `false`（非法 URL 按 `false` 处理）。
- `isKnownNonVideoUrl(url)`：`bilibili.com`、`hdslb.com`、`bvc.bilivideo.com`、`bvc-drm.bilivideo.com`、`data:`、`blob:` 视为非媒体 URL。
- `classifyCdnUrl(url)` 判定顺序与结果：
  1. 先匹配 `mCdnTfRegex`（纯 IP 或 `*.mcdn.bilivideo.*` 的 `/v\d/resource` 路径）→ `mcdn-tf`（包括 `/v1/resource/upgcxcode/...`）；
  2. URL 含 `/upgcxcode/`：命中 `mirrorRegex` 且 `os !== 'mcdn'` 且非 P2P 域名 → `mirror`；命中 `mirrorRegex` 但 `os === 'mcdn'` 或为 P2P 域名 → `mcdn-upgcxcode`；未命中 `mirrorRegex` 且为 P2P 域名 → `mcdn-upgcxcode`；否则 → `bcache`；
  3. URL 含 `szbdyd.com` → `szbdyd`；
  4. 其他 → `unknown`。
- `signatureDeadlineOf(url)`：取 `deadline` 与 Akamai `hdnts` token 中 `exp=<unix>` 的较小非零值；均无则为 `0`。
- 保留 VidBoost 地区辅助：`hostRegion(hostname)` 将 `.akamaized.net`、`cn-hk-*`、`*ov.bilivideo.com` 归为 `overseas`，其余归为 `mainland`。

## 3. 媒体候选与地区偏好（`candidates.ts`）

- `MediaCandidate` 字段：`href`、`hostname`、`key`（pathname + search）、`deadline`、`tier`、`p2p`；不再包含签名家族字段。
- `CandidateTier`：`ListedMirror = 0`、`ListedBcache = 1`、`Mirror = 2`、`Bcache = 3`、`Source = 4`、`Proxy = 5`、`P2P = 6`、`RegionFallback = 7`。
- 种子主机 `SEED_HOSTS` 包含：`upos-sz-mirrorali`、`upos-sz-mirrorbos`、`upos-sz-mirror08c`、`upos-sz-mirrorbd`、`upos-sz-mirrorcos`、`upos-sz-mirrorcoso1`、`upos-sz-mirrorcosb`、`upos-sz-staticcos-cmask`、`upos-sz-mirrorcosov`、`upos-sz-mirroraliov`、`upos-sz-estgoss`、`cn-hk-eq-01-01`、`cn-hk-eq-01-03`、`cn-hk-eq-01-09`、`cn-hk-eq-01-13`（均为 `.bilivideo.com`）。不包含 `upos-sz-mirrorhw.bilivideo.com` 与 Akamai 主机。
- `mediaCandidates(requested, file)`：
  - 收集请求地址与文件所有列出地址，按 `href` 去重；列出地址保持原样（非 P2P 的改为 `https://<hostname><key>`，P2P 保持原 href 与端口）。
  - 换签仅针对 `pathname.startsWith('/upgcxcode/')` 且 `!isAkamaiHost(source.hostname)` 的地址；以 `key` 去重后，为每个可用 upgcxcode 主机生成 `https://<hostname><key>` 候选，tier 按主机类型取 `Mirror` 或 `Bcache`。`/v1/resource/...` 包装地址（含 `/v1/resource/upgcxcode/...`）不参与换签。
  - 可用换签主机 = 文件列出的 mirror / bcache 主机 + 全局已见 `upgcxcodeHosts` + `SEED_HOSTS`，排除 P2P 与 Akamai 主机，并在地区偏好非 `auto` 时仅保留偏好地区主机。
  - 地区偏好降级：`regionPreference !== 'auto'` 且候选中存在偏好地区的非 P2P 候选时，非偏好地区的 as-listed 非 P2P 候选 tier 改为 `RegionFallback`（仍保留）；无偏好地区候选时不降级；P2P 候选不受影响。
- `isCandidateUsable(candidate, file, now, nowSec)`：未过期（`deadline === 0` 或剩余时间 > 60 秒）且（无文件或该候选未被排除）。
- `findCandidate(candidates, address)`：按 `hostname + key` 匹配。
- `defaultCandidate(candidates, file, now)`：在可用候选中优先未冷却主机，取最低 tier 的候选中随机一个；无可用候选返回 `null`。
- `setRegionPreference('auto' | 'mainland' | 'overseas')`：更新模块级地区偏好，默认 `auto`。

## 4. 主机模型（`hostModel.ts`）

- `MediaOutcome` 包含：`Ok`、`Canceled`、`Truncated`、`Reset`、`BadRange`、`StaleObject`、`EofClamp`、`Unverifiable`、`NoRange`、`Redirect`、`Refused`、`Missing`、`Throttled`、`ServerError`、`ConnectFail`、`Network`、`Stall`、`Integrity`；不包含 `Expired`。
- 速度模型按视频（`videoKey`）与主机记录最近 8 个样本的 ttfb、rate、gap，并记录 `probedAt`：
  - `estimate(hostname, file, bytes)` 返回 `{ ttfb, rate, eta, measured, gap }`；未测量时用同视频已测量主机的中位数或先验值（`PRIOR_RATE = 768 KiB/1000ms`、`PRIOR_TTFB = 350ms`）；主机空闲超过 30 秒视为冷连接（ttfb × 2）。
  - `noteProbe(hostname, file, now)` 记录探测时间；`lastProbedAt(hostname, file)` 返回最近探测时间（未探测为 `-Infinity`）。
  - `recordSpeed` 写入样本；短于 `MIN_SAMPLE` 或非完整传输按 partial 处理。
- 可靠性：
  - `isCoolingDown(hostname, now)`；
  - `isExcluded({ hostname, href }, file, now)`：文件维度按主机名或按签名地址 `href` 排除；
  - `recordOutcome(address, file, outcome, now, alive)`：
    - 连接类失败在 `alive` 或网络静默超过 3 秒时不计入主机惩罚；
    - `Ok` 清零失败计数并刷新全局最近收字节时间；
    - `Truncated` / `Reset` / `Stall` 冷却 500ms；
    - `BadRange` / `StaleObject` / `NoRange` / `Unverifiable` / `Redirect` / `Missing` / `Integrity` 永久排除该主机该文件；
    - `Refused`（401/403）按签名地址 `href` 排除该文件 60 秒（同主机其他签名仍可用）；
    - `Throttled`、`ServerError` / `Network`、`ConnectFail` 按失败次数指数退避冷却；
    - 已移除地址封禁表与签名家族拒绝表。
  - `noteBytes(now)` 刷新全局最近收字节时间。

## 5. Registry（`registry.ts`）

- `ingestPlayinfo(json, meta)` 解析 DASH playinfo（普通、pugv、番剧新旧结构），无有效 DASH 时记录警告并返回 `undefined`。
- 每个 representation 记录 `key`、`videoKey`、`kind`（video/audio）、`codecs`、`bandwidth`、`segmentBase`、`addresses`；不记录 `mimeType`。
- `filesByPath` 按 pathname 关联文件；`filesByVideo` 保存每个视频最新 playinfo 的文件列表；`filesOf(videoKey)` 返回该列表（无则空数组）。
- `findFile(address)` 按 pathname 查找；`noteHost(address)` 收集 mirror / bcache 主机到 `upgcxcodeHosts`；`toMediaAddress(url)` 产出 `href` / `hostname` / `pathname` / `key` / `class` / `deadline`（无签名家族）。

## 6. 屏蔽 P2P 策略（`noP2pPolicy.ts` / `noP2pMocks.ts`）

- `noP2PPolicy(candidates)`：
  - 非 P2P 候选原样保留；
  - `candidate.class === 'szbdyd'`：若查询参数 `xy_usource` 非空，改写为 `https://<xy_usource><原 pathname+search>`，tier 为 `Source`、`p2p = false`；
  - `candidate.class === 'mcdn-tf'`：转换为 `https://proxy-tf-all-ws.bilivideo.com/?url=<原 href>`，保留原 `deadline`，tier 为 `Proxy`、`p2p = false`；
  - 其他 P2P 候选（含 `mcdn-upgcxcode`）丢弃。
- `installNoP2p(hook, filter)`：只定义一次只读全局 `PCDNLoader`、`BPP2PSDK`（含 `on = noop`）、`SeederSDK`，并注册 `policy` phase；filter 由页面入口按「屏蔽 P2P」开关实时门控（关闭时原样返回候选副本）。

## 7. 播放器拦截器与重定向防护（`interceptorIndex.ts`）

- 阶段与 API：
  - `player` 暴露 `hosts`、`candidates`、`isCandidateUsable`、`filesOf`、`registerPhase`；不再暴露 `onPlayinfo`。
  - `initPlayerInterceptor(hook)` 注册 playinfo 捕获与 `onXhrSend`。
  - 注册 `policy` phase 时安装路由钩子（`onXhrOpen`、`onBeforeFetch`、`HTMLMediaElement.prototype.src` setter、`onResponse`）。
- 媒体 XHR 接管：
  - `onXhrSend` 在 `server === null && policy === null` 时返回 `null`；
  - 先将请求转换为 `MediaXhrRequest`（仅允许无 body / 无凭证 / `responseType === 'arraybuffer'` / 至多一个有界 `Range` + `Accept` 的异步 GET）；无法转换返回 `null`；
  - 若有 serve phase 则先尝试 `server.serve(request)`，返回非空 responder 即接管；抛错记录日志后继续；
  - 若 policy 激活且 `request.requested !== null`，返回 `serveDirect(request, request.requested, hook.nativeFetch)`；
  - 否则返回 `null` 交还浏览器。
- `serveDirect`：
  - 构造请求头，按顺序遍历候选主机（初始为 `requested`），`nativeFetch` 请求时 `redirect` 对 Akamai 主机为 `'follow'`，其余为 `'manual'`；
  - 响应满足 `isP2PRedirect` 时取消响应体、对请求文件记录 `Redirect`、记录警告、换未尝试主机重试，最多 4 次；
  - 无可用候选或仍为重定向时 `sink.error()`；
  - 成功时把状态 / 响应头 / 响应体流式进度 / 完整 `ArrayBuffer` 交付给 XHR sink。
- `onResponse`（fetch 重定向防护）：
  - 仅处理 `response.redirected === true` 且请求 URL 为媒体 URL（非已知非媒体 URL）的响应；
  - 若重定向后命中 P2P 域名（`isP2PRedirect`），取消响应体、记录 `Redirect`、换未尝试候选用 `$fetch` 重试（最多 4 次）；
  - 重试仍为 P2P 重定向时取消响应体并抛出 `TypeError('Failed to fetch')`；
  - 非 P2P 重定向或无法解析的 URL 原样返回。
- `route(url, via)`：将不可接受 / 冷却 / 不可用的请求 URL 替换为默认候选；无可用候选时保持原 URL。

## 8. 线程撕裂者引擎（`engine.ts` / `engineClassify.ts`）

- 响应分类：
  - `classifyResponse(response, contentRange, { start, end, total })` 返回 `MediaOutcome`；
  - `isP2PRedirect(response)` → `Redirect`；
  - 206 且无 Content-Range → `Unverifiable`；范围不匹配 → `BadRange`（末端截到文件末尾且 total 匹配 → `EofClamp`）；total 不一致 → `StaleObject`；否则 `Ok`；
  - 200 → `NoRange`；401/403 → `Refused`；404/410 → `Missing`；416 → `EofClamp`；412/429/503 → `Throttled`；其他 → `ServerError`。
  - `classifyError(error, abortReason, receivedBytes, headersReceived, elapsedMs)` 与 `isRetryable(outcome)` 保持上游语义。
- 调度与并发：
  - 任务按 `CRITICAL` / `URGENT` / `RELAXED` 分级，`GLOBAL_CAP = 32`、`URGENT_RESERVE = 2`、`HOST_CAP = 6`、`PIECES_PER_HOST = 4`、`MAX_PIECES = 16`、`MAX_TRIES = 6`、`JOB_STALL_MS = 8000`、`NO_HOST_MS = 1000`、`TICK_MS = 50`；
  - 分片：按速率与 ttfb 计算 `pieceCount`，`MIN_PIECE = 192 KiB`、`MAX_PIECE = 4 MiB`、`MAX_SERVED_LENGTH = 64 MiB`；
  - 调度使用 `needPrimary` 标志与 `pump()`，取代旧队列；`RACE_WIDTH = [3, 2, 1]`，单分片请求启动多主机竞速；
  - 多分片请求最多在 `EXPLORE_WIDTH = 3` 个分片上竞速探测未测量主机；`choose()` 对未测量主机按「层级偏好、未探测过优先、最少活跃、最早探测、随机」选择，对已测量主机按小分片 ETA / 否则活跃度与 ETA 选择；
  - `ownersOf` 仅允许测量过且 ETA 在最佳 1.25 倍内的主机独立承担分片；未测量时任何主机可承担；
  - `duplicate` 探索/救援竞速；`tick` 中对单卡顿尝试发起救援，对全部无首字节的竞速在超时后换主机；
  - `offload`：槽位空闲且无等待时，将预计最慢分片的尾部切给未参与的最快已测量主机；
  - `settleRace`：无首字节 racer 仅当 leader 已收 `LAGGARD_BYTES` 且 `leader.lastByteAt > att.startedAt` 时取消；已有字节的落后 racer 在 `att.pos < leader.pos` 时取消；未测量主机上的 racer 在收到 `PROBE_BYTES` 前不被取消；
  - `launch`：`seg.end - att.pos + 1 >= FULL_SAMPLE` 时 `model.noteProbe`；`running.size === 0` 时 `model.noteBytes(att.startedAt)`；
  - `tick`：已提交但 `JOB_STALL_MS` 无进展则 `giveUp('no progress')`；无在途且无可用主机持续 `NO_HOST_MS` 则 `giveUp('no host left to take it')`；
  - `fetchRange`：对 Akamai 主机 `redirect: 'follow'`，其余 `redirect: 'manual'`；响应经 `classifyResponse` 分类；流式读取按块校验重复字节、写入前沿、汇报进度；`onChunk` 返回 `'ok' | 'overrun' | 'mismatch'`；
  - 失败处理：`giveUp` 停止任务、记录失败频率（1 分钟内 3 次失败则关闭 30 秒）、写入 `nativeRetry`（30 秒内同范围交还浏览器）、记录错误并 `sink.error()`；不再调用 `fallbackToNative`；完整性失败（两主机字节不一致）记录 `Integrity` 并永久关闭接管；
  - Warm-up：serve 请求时对同视频同 kind（视频同 codec 家族）的其他文件预取 init + index 范围，缓存在 LRU（`MAX_HEADERS = 64`，`headers` 容量 32）；命中范围直接由缓存响应；
  - `serve` 入口拒绝：关闭状态 / 无单 Range / 无 playinfo / 请求地址不可接受 / 范围超过 64 MiB / 刚失败重试中 / 当前无可用主机。
- 移除的旧机制：`COMMIT_TIMEOUT_MS`、`HEDGE_HEADROOM`、`RATE_WINDOW_MS`、`WARMUP_WAIT_MS`、`WARMUP_CAP`、`MAX_PENDING_WARMUPS`、`DEADLINE_MS`、`rescue` / `relieve` / `endgame` / `needsRelief` / `alternativeOf`、`fallbackToNative`、`onPlayinfo` 预取。

## 9. XHR / fetch 接管与类型（`xhrOverride.ts` / `types.ts`）

- `xhrHooks` 仅含 `open`、`response`、`send`；移除 `afterOpen`。
- `SyntheticXhrSink(xhr, state)` 不再提供 `fallbackToNative()`；responder 抛错时记录日志并调用 `error()`。
- `XhrSendContext` 字段：`method`、`url`、`async`、`hasUrlCredentials`、`headers`、`body`、`responseType`、`withCredentials`（移除 `xhr`、`originalUrl`、`timeout`）。
- `MakeBilibiliGreatThanEverBeforeHook` 移除 `onAfterXhrOpen`，保留 `onBeforeFetch`、`onResponse`、`onXhrOpen`、`onXhrResponse`、`onXhrSend`、`onlyCallOnce`、`nativeFetch`、`player`、`addStyle`。
- 其余 XHR 规范行为（readyState、事件顺序、timeout、abort、re-open、onXhrResponse 缓存）保持同步后的上游实现。

## 10. 页面引导（`bilibiliThreadRipper.page.ts`）

- 保持 VidBoost 架构：
  - 从 `localStorage` 同步读取配置；通过 `postMessage` 桥接接收 `initial` / `change` 配置；
  - 两个功能都关闭时不接管 `fetch` / `XMLHttpRequest`、不注册 phase；
  - 任一功能首次启用时一次性初始化 hook、`initPlayerInterceptor` 并接管页面；
  - 仅开启屏蔽 P2P 或仅开启线程撕裂者时只注册对应 phase；两者同开时同时注册；
  - phase 回调按实时开关门控（关闭时 policy 原样返回候选副本，serve 返回 `null`）；
  - 每次配置应用都调用 `setRegionPreference`；
  - `live.bilibili.com` 页面不接管；
  - `installNoP2p` 只调用一次。
- `assembleHook` 移除 `onAfterXhrOpen`，保留 `onResponse` / `onBeforeFetch` / `onXhrOpen` / `onXhrResponse` / `onXhrSend`。
