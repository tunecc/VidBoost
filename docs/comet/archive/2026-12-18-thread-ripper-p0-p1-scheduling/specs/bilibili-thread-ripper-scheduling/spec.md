# B 站线程撕裂者 P0/P1 调度与传输能力（完整目标规格）

本规格描述在既有 `bilibili-thread-ripper-engine` 能力（MBGTE `6c71909` 基线 + VidBoost 地区偏好与懒启动）之上新增的 P0/P1 能力：前缀续传、流式有序交付、自适应分片、播放 deadline 感知优先级与 hedge、启动探测、fetch 媒体拦截、签名刷新、内存 range 缓存、轻量统计与诊断。既有引擎行为与不变量继续有效，本规格只定义新增或修改后的行为。

## 1. 模块与文件

- `src/features/bilibili/threadRipper/engine.ts`：调度与传输核心，新增前缀续传、有序流式交付、自适应分片、deadline 调度、启动探测、缓存、刷新触发、统计事件与 `serveFetch`。
- `src/features/bilibili/threadRipper/player/interceptorIndex.ts`：扩展 `MediaFetchRequest`、`MediaServePhase.serveFetch`、fetch 媒体拦截分发、`player.refreshPlayinfo`、`player.getStats`、`player.getDiagnostics`。
- `src/features/bilibili/threadRipper/player/playinfo.ts`：记录 playurl 来源并实现刷新请求、单飞与退避。
- `src/features/bilibili/threadRipper/player/registry.ts`：保存 playinfo 来源与刷新描述，刷新后更新同路径文件地址。
- `src/features/bilibili/threadRipper/player/playbackClock.ts`：从页面 `<video>` 读取播放状态并计算 deadline。
- `src/features/bilibili/threadRipper/player/rangeCache.ts`：LRU range 缓存。
- `src/features/bilibili/threadRipper/stats.ts`：统计与诊断事件环形缓冲。
- `src/features/bilibili/threadRipper/interceptor/xhrOverride.ts`：保持 XHR 行为，兼容流式 responder。
- `src/features/bilibili/threadRipper/types.ts`：扩展 fetch hook 返回类型与媒体 fetch 类型。
- `src/features/bilibili/threadRipper/bilibiliThreadRipper.page.ts`：异步 `onBeforeFetch` 支持与页面调试入口，保持懒启动与配置桥接。

## 2. 前缀续传

- 每个 `Segment` 维护连续已确认前沿 `frontier`；`job.bytes` 中 `[range.start, frontier)` 的字节已通过 206 `Content-Range` 校验并写入。
- attempt 从 `seg.frontier` 开始请求 `Range: bytes=<frontier>-<seg.end>`；收到 chunk 后只写入连续前沿之后的新字节，前沿之前的字节只做一致性比较（不一致返回 `Integrity`）。
- attempt 失败、被取消或因竞速落败而中止时，已推进的 `frontier` 不回退；下一次 primary/dup attempt 的 `Range` 起点为该 `frontier`，不重复请求已确认前缀。
- 分片最终完成条件是 `seg.frontier > seg.end`；拼接后的 `job.bytes` 必须与完整 range 字节一致。
- 已确认前缀的字节数计入 `job.covered` 与 `sink.progress`。

## 3. 流式有序交付

- 分片按 `job.segments` 顺序组成 range；当 `segments[0..k]` 均已完成（`frontier > end`）时，已完成的连续前缀字节可按序交付，无需等待后续分片。
- 交付抽象支持两种 sink：
  - XHR sink：保持现有行为，`headersReceived` 后按 `progress` 汇报累计字节，最终 `done(ArrayBuffer)` 一次性交付完整 range；不提前暴露部分响应体。
  - fetch sink：在首个有效 206 响应到达时确定状态、响应头并返回合成 `Response`；响应体为 `ReadableStream<Uint8Array>`，按序 `enqueue` 连续完成分片的字节，全部完成后 `close()`；失败或中止时 `controller.error(new TypeError('Failed to fetch'))`。
- 有序交付不得重复或乱序：每个字节只交付一次，交付偏移单调递增；最终交付总长度等于 `byteRangeLength(job.served)`。
- 首个有效响应提交响应头：`status = 206`，`content-type` 来自上游响应或按文件 kind 回退（`video/mp4` / `audio/mp4`），`content-length = served 长度`，`content-range = bytes <served.start>-<served.end>/<total>`（total 未知时使用 `*`）。

## 4. 自适应分片

- 分片大小基于该视频已测连接速率（`hostModel.typicalSpeed(file).rate`，字节/ms）与主机数计算；无测速时回退既有速率先验与 `pieceCount` 估算。
- 目标分片大小 = `clamp(rate * 1000 * 0.6, MIN_PIECE, MAX_PIECE)`，并按 `spread = ceil(length / min(max(4, hostCount), pieceLimit))` 约束为 `max(MIN_PIECE, min(target, spread))`，仍不超过 `MAX_PIECE`。
- 常量保持不变：`MIN_PIECE = 192 KiB`、`MAX_PIECE = 4 MiB`、`MAX_PIECES = 16`、`PIECES_PER_HOST = 4`。
- 低速时趋近 `MIN_PIECE`；高速时增大但不超过 `MAX_PIECE`；分片数仍受 `MAX_PIECES` 与 `hosts * PIECES_PER_HOST` 上限约束。

## 5. 播放 deadline 感知调度与启动探测

### 5.1 播放时钟

- `playbackClock.ts` 提供 `createPlaybackClock(getVideo?)`，读取页面首个 `<video>`：
  - 返回 `{ playing, currentTime, playbackRate, bufferAheadSeconds, deadlineMs }` 或 `null`。
  - `playing = !video.paused && !video.ended && video.readyState >= 2`；
  - `bufferAheadSeconds = max(0, bufferedEndAtCurrentTime - currentTime)`，无有效 buffered 时为 `0`；
  - `playbackRate` 非法或 `<= 0` 时按 `1`；
  - `deadlineMs = playing ? bufferAheadSeconds / playbackRate * 1000 : null`。
- `createThreadRipper(player, nativeFetch, options?)` 可注入 `playback` 时钟与 `now` 函数（测试用）；未注入时使用页面 DOM 时钟；DOM/API 异常时安全返回 `null`。

### 5.2 deadline 感知优先级与 hedge

- 每次调度 tick 读取播放时钟；仅当返回有效 `deadlineMs` 时，为运行中的 job 计算 `deadlineAt = now + deadlineMs`；暂停/无时钟/无 video 时 `deadlineAt = Infinity`。
- 同一优先级类（`CRITICAL` / `URGENT` / `RELAXED`）内，`pump` 按 `deadlineAt` 升序启动等待分片；`deadlineAt` 相同保持原有顺序。
- 当 job 的 `deadlineAt` 有限且当前 attempt 预计剩余时间（`(seg.end - att.pos + 1) / recentRate(att, now)`）大于剩余 deadline 时，提前触发 rescue 副本（不等待原 `ttfbSoft` / `stallSoft` 阈值），仍受 `MAX_EXTRA`、`hasSlot`、`HOST_CAP` 与 `GLOBAL_CAP` 约束。
- 剩余 deadline 很小时（`<= 2000ms`）按紧急档缩放首字节/停滞阈值与副本优先级，但不改变 `MAX_EXTRA` 与失败回退策略。
- 无有效 deadline 时行为与既有调度完全一致。

### 5.3 启动探测优化

- 当一次 serve 请求满足“该视频当前没有任何已测速主机”（`hostModel.typicalSpeed` 无 measured 主机）且 range 长度大于 `STARTUP_PROBE_BYTES`（64 KiB）时，进入启动探测：
  - 先只创建头部分片 `[range.start, range.start + STARTUP_PROBE_BYTES - 1]`；
  - 头部分片最多在 3 个不同可用主机上错峰竞速，启动延迟分别为 0ms、120ms、300ms（受 `hasSlot` / `HOST_CAP` 约束）；
  - 头块按序交付后，使用已获得的测速结果按第 4 节自适应分片规则切分剩余 range，再继续正常并发下载；
  - 若头块竞速全部失败，按既有失败/重试与回退浏览器规则处理。
- 非首次请求、已有测速主机、或 range 长度不超过 `STARTUP_PROBE_BYTES` 时不触发启动探测，按既有分片与竞速逻辑执行。

## 6. fetch 媒体拦截

- `types.ts` 中 `OnBeforeFetchHook` 返回类型扩展为 `FetchArgs | null | Response | Promise<FetchArgs | null | Response>`；页面入口的 `window.fetch` 包装对每个 `onBeforeFetch` 结果 `await` 后处理，保持 `disguiseAsNative` 与既有 null/Response 语义。
- `interceptorIndex` 新增 fetch 媒体请求识别，条件全部满足才进入 serve 分发：
  - 方法为 `GET`；无请求 body；`credentials !== 'include'`；
  - 请求头仅允许 `Range` 与 `Accept`（大小写不敏感），且至多一个合法有界 `Range`；
  - URL 为绝对 `http(s)` 且不是 `isKnownNonVideoUrl`；
  - 能解析为 `MediaAddress`；`findFile(address) !== null` 或 `address.class !== 'unknown'`；
  - 请求不是 `playurl` API 或已知非媒体 URL。
- `MediaFetchRequest` 字段：`url`、`range`、`file`、`candidates`、`requested`、`headers`、`signal`。
- `MediaServePhase` 新增可选 `serveFetch?(request: MediaFetchRequest): FetchResponder | null`；`FetchResponder` 接收流式 sink（`headersReceived` / `chunk` / `done` / `error` / `signal`）。
- 分发顺序：serve 阶段 `serveFetch` 返回非空 responder 则返回异步合成 `Response`；抛错记录日志并继续；未接管时回退浏览器原生 fetch，并继续经过既有 route 与 `onResponse` P2P 重定向策略。
- 合成 `Response` 使用 206 状态、提交的响应头和 `ReadableStream`；`request.signal` 中止时停止 job、abort 下载并 error 流。
- 不满足条件或没有 serve 阶段时不得拦截；XHR 媒体接管行为保持不变（仅 async `arraybuffer` GET）。

## 7. 签名过期前主动刷新 playinfo

- `playinfo.ts` 在捕获 playurl API 响应时记录请求 URL（去除无关片段，保留可重放的查询参数）与视频 key 的关联；`window.__playinfo__` 无来源 URL 时记录为无刷新来源。
- `registry.ts` 保存视频 key -> 刷新来源描述；刷新响应重新 `ingestPlayinfo` 后，同一 pathname 的文件沿用原 `key` 与 `videoKey`，更新其 `addresses`（新的签名与 deadline）。
- `player.refreshPlayinfo(videoKey)`：
  - 无来源 URL、正在刷新、处于冷却/退避期时返回 `false`；
  - 使用 `nativeFetch(url, { credentials: 'include', ... })` 请求；解析 JSON 对象后调用 `ingestPlayinfo(json, 'playinfo refresh', url)`；
  - 成功设置 60 秒冷却，失败设置 30 秒退避，并记录刷新次数/失败统计；
  - 任何异常不得抛出到调用方。
- 引擎在构造候选/选择主机时检查文件所有地址的最早 `deadline`：当最早 deadline 在 `REFRESH_MARGIN_MS = 5 * 60 * 1000` 内（且 `deadline > 0`）时触发一次 `player.refreshPlayinfo(file.videoKey)`；触发不阻塞当前请求，也不重复触发同一视频的在途刷新。
- 刷新完成后新候选参与后续调度；刷新失败或未完成时仍按既有候选可用性（剩余 > 60 秒）继续服务，过期候选由既有 `isCandidateUsable` 过滤。

## 8. 内存 range 缓存

- 新增 `rangeCache.ts`，实现按字节预算的 LRU 缓存：
  - 默认 `RANGE_CACHE_BYTES = 32 MiB`、`RANGE_CACHE_MAX_ENTRY = 16 MiB`（可通过工厂选项覆盖用于测试）；
  - key 为 `file.key`；条目记录 `start`、`end`、`bytes`、`total`、`contentType`；
  - `put(fileKey, range, bytes, total, contentType)`：仅当 `bytes.byteLength === byteRangeLength(range)` 且不超过单条上限时写入；相同文件/范围的旧条目替换；超出预算时按最久未使用淘汰；
  - `get(fileKey, range)`：可由同一文件的多个连续条目拼接覆盖请求范围时返回副本与元数据，否则返回 `null`；命中更新 LRU 顺序；
  - 提供 `hits` / `misses` / `bytes` / `entries` 统计。
- 引擎在 job 完整校验成功（`complete`）后写入缓存；warm-up header 缓存保持既有独立行为。
- `serve` 在请求校验通过后先查 range 缓存；命中时直接合成 206 响应（XHR 走 `headersReceived` + `progress` + `done`；fetch 走 `headersReceived` + `chunk` + `done`），不发起网络请求、不占用主机槽位，并记录缓存命中；未命中记录 miss 并正常调度。
- 缓存不得跨 `file.key` 复用；未完成、失败或完整性失败的 job 不写入缓存。

## 9. 轻量统计与诊断

- 新增 `stats.ts`，提供 `createStats()`：
  - 累计字段：`jobsStarted`、`jobsCompleted`、`jobsFailed`、`bytesDelivered`、`cacheHits`、`cacheMisses`、`attemptsStarted`、`attemptsEnded`、`outcomes`（按 `MediaOutcome` 计数）、`hosts`（按 hostname：attempts、bytes、failures）、`refreshes`（attempts、successes、failures）、`startupProbes`、`deadlineHedges`；
  - 诊断事件环形缓冲（默认 200 条）：`{ at, type, kind?, host?, start?, end?, outcome?, reason? }`；不保存完整签名 URL 或 query；超过上限丢弃最旧事件；
  - `snapshot()` 返回可序列化快照，不暴露内部可变引用。
- 引擎与拦截器在关键点记录：job 开始/完成/失败、attempt 开始/结束及 outcome、缓存命中/未命中、刷新尝试/成功/失败、启动探测、deadline 提前 hedge。
- `player.getStats()` 返回 `stats.snapshot()`；`player.getDiagnostics()` 返回 `{ stats, events }` 快照。
- 页面脚本在首次 bootstrap 后挂载 `window.__BB_THREAD_RIPPER_DEBUG__ = { stats: () => player.getStats(), diagnostics: () => player.getDiagnostics() }`；不新增网络请求、遥测或 UI。

## 10. 兼容性与不变量

- 既有 `HOST_CAP = 6`、`GLOBAL_CAP = 32`、`URGENT_RESERVE = 2`、`PIECES_PER_HOST = 4`、`MAX_PIECES = 16`、`MAX_TRIES = 6`、`JOB_STALL_MS = 8000`、`NO_HOST_MS = 1000`、`ETA_BAND = 1.25`、`STEAL_MIN`、`offload`、`nativeRetry`（30 秒）、`FAILURES_TO_TURN_OFF`（1 分钟 3 次后 30 秒）与 `Integrity` 永久关闭接管均保持。
- 非 Akamai `redirect: 'manual'`、Akamai `redirect: 'follow'`、P2P 重定向换主机重试（XHR `serveDirect` 与 fetch `onResponse`）保持。
- P2P 域名分类、no-p2p 策略、候选换签、种子主机、地区偏好与 `RegionFallback` 保持。
- 页面懒启动：两开关都关闭时不 hook、不注册 phase、不暴露调试入口；任一开关开启时按既有顺序初始化；`localStorage`、postMessage、live 跳过与配置热更新保持。
- 既有测试全部通过；新增测试覆盖本规格第 2–9 节。
