# 目标

在已归档的 `thread-ripper-upstream-sync`（MBGTE `6c71909` 基线 + VidBoost 地区偏好/懒启动）之上，吸收 BTR（Bilibili-thread-ripper）对比报告中的 P0 与 P1 能力，全部实现：

- P0：前缀续传、流式有序交付、自适应分片大小、播放 deadline 感知优先级与 hedge、启动探测优化；
- P1：签名过期前主动刷新 playinfo、fetch 媒体拦截、内存 range 缓存、轻量统计与诊断。

实现必须保留 MBGTE 的稳健骨架：单 host 连接上限、ETA 归属、offload 尾部切分、失败回退浏览器与熔断、P2P 重定向策略、地区偏好与页面脚本懒启动。

# 背景

`thread-ripper-upstream-sync` 已把引擎同步到 MBGTE `6c71909`，但仍缺少 BTR 调度器的播放感知能力：整段 range 收齐后才完成响应、固定分片参数、没有 deadline 感知 hedge、没有启动探测、没有签名刷新、fetch 媒体请求未接管、没有 range 缓存和可观测统计。

对比结论与优先级见已归档的 `thread-ripper-upstream-sync` 任务及本轮对话：保留 MBGTE 的边界与安全策略，分阶段吸收 BTR 的调度能力，本次覆盖 P0 + P1，不引入 P2 的全接管 MSE、直播、回放、SIDX、自定义节点列表。

# 范围

## 目录结构

### 修改

- `src/features/bilibili/threadRipper/engine.ts`：前缀续传与有序流式交付、自适应分片、deadline 感知调度与 hedge、启动探测、签名刷新触发、range 缓存读写、统计/诊断事件、`serveFetch` 支持。
- `src/features/bilibili/threadRipper/player/interceptorIndex.ts`：fetch 媒体请求解析与 `serveFetch` 分发、`refreshPlayinfo` / `getStats` / `getDiagnostics` 暴露、`MediaFetchRequest` 类型。
- `src/features/bilibili/threadRipper/player/playinfo.ts`：记录 playurl 请求来源、主动刷新 playinfo、去重与退避。
- `src/features/bilibili/threadRipper/player/registry.ts`：保存 playinfo 来源与视频刷新描述，支持刷新后重新签名并复用文件 key。
- `src/features/bilibili/threadRipper/player/hostModel.ts`：提供必要的测速/典型速率读取（保持既有 API 兼容）。
- `src/features/bilibili/threadRipper/interceptor/xhrOverride.ts`：保持现有 XHR sink 行为，适配流式 responder（XHR 仍按 arraybuffer 交付）。
- `src/features/bilibili/threadRipper/types.ts`：扩展 fetch hook 返回值支持异步合成响应、MediaFetch 相关类型。
- `src/features/bilibili/threadRipper/bilibiliThreadRipper.page.ts`：`onBeforeFetch` 支持异步结果、挂载轻量调试入口，保持懒启动与配置桥接。
- `src/features/bilibili/threadRipper/__tests__/interceptorRedirect.test.ts`、`candidates.test.ts`、`hostModel.test.ts`、`registry.test.ts` 等既有测试：保持通过并补充新行为断言。

### 新建

- `src/features/bilibili/threadRipper/player/playbackClock.ts`：从页面 `<video>` 读取播放位置、倍速、缓冲前瞻并换算 deadline；无 video 或异常时安全返回 `null`。
- `src/features/bilibili/threadRipper/player/rangeCache.ts`：带字节预算的 LRU range 缓存，支持按文件 key + 范围存取与命中统计。
- `src/features/bilibili/threadRipper/stats.ts`：轻量统计与诊断事件环形缓冲（不收集签名 query、不上报网络）。
- `src/features/bilibili/threadRipper/__tests__/schedulingP0.test.ts`：前缀续传、流式有序交付、自适应分片、deadline 调度、启动探测测试。
- `src/features/bilibili/threadRipper/__tests__/p1Features.test.ts`：fetch 媒体拦截、签名刷新、range 缓存、统计与诊断测试。
- `docs/comet/changes/thread-ripper-p0-p1-scheduling/specs/bilibili-thread-ripper-scheduling/spec.md`：本能力完整目标规格。

### 明确不建

- 不引入 BTR 的全接管 MSE 播放器、直播加速、回放加速、SIDX 解析、IDM 下载器、自定义 CDN 节点列表。
- 不新增 popup 设置项、设置字段、消息通道、manifest 权限或匹配规则。
- 不新增运行时依赖，不引入遥测/网络上报。
- 不修改 `docs/comet/specs/bilibili-thread-ripper-popup/spec.md` 与既有已归档能力规格。

# 非目标

- 不做完整 BTR 全接管或兼容模式播放器重写；只做 XHR + fetch 媒体请求接管。
- 不改变 VidBoost 的页面懒启动、postMessage 配置桥接、`localStorage` 配置格式、地区偏好语义。
- 不改变 P2P 域名分类、no-p2p 策略、候选换签与种子主机规则。
- 不实现自动线程数升降档（P2 评估项），只实现自适应分片与 deadline 驱动 hedge。
- 不新增用户可见 UI；统计与诊断通过 `player.getStats()` / `player.getDiagnostics()` 与页面调试入口提供。
- 不更新 CHANGELOG。

# 验收示例

- A1（前缀续传）：分片 attempt 已收到部分字节后失败/被取消，下一次 attempt 的 `Range` 从该分片已确认的 `frontier` 开始，只请求缺失尾部；最终拼接结果与完整 range 字节一致；已确认前缀不会被重复请求覆盖。
- A2（流式有序交付）：多分片任务在后续分片尚未完成时，只要从 range 起点开始存在连续完成的分片，就按字节顺序交付给 sink；最终交付总长度与 range 长度一致；XHR 路径仍以完整 `ArrayBuffer` 完成，fetch 路径按有序 chunk 流式读取。
- A3（自适应分片）：分片大小随该视频已测连接速度调整：低速时趋近下限且不小于 `MIN_PIECE`，高速时增大但不超过 `MAX_PIECE`；同时受 host 数量与分片上限约束；无测速时沿用原估算。
- A4（播放 deadline 感知）：注入播放时钟后，缓冲前瞻越短任务 `deadlineAt` 越早；同一优先级类内 deadline 更早的任务先获得启动/副本机会；预计完成时间超过 deadline 时提前触发 hedge 副本；无播放时钟或暂停时不产生 deadline，行为与既有调度一致。
- A5（启动探测优化）：视频首次请求且尚无测速主机时，先对 range 头部 `STARTUP_PROBE_BYTES` 做最多 3 个主机的错峰竞速（0/120/300ms），头块完成后立即按序交付，并用头块测得的速率把剩余 range 切成自适应分片继续下载；非首次请求不触发启动探测。
- A6（fetch 媒体拦截）：仅对 GET、无 body、`credentials` 非 `include`、仅 `Range`/`Accept` 头、单个有界 Range、非已知非媒体 URL 的 fetch 媒体请求尝试接管；满足条件且有 serve 阶段时返回合成 206 `Response` 并流式交付有序 chunk；不满足条件、无 playinfo 或 serve 返回 null 时原样走浏览器；P2P 重定向仍按既有 `onResponse` 策略处理；取消 signal 会中止下载并 error 流。
- A7（签名刷新）：捕获 playinfo 时记录可复用的 playurl 来源；当文件最早签名 deadline 进入刷新窗口时，每个视频只发起一次刷新请求，刷新响应重新 ingest 并更新同路径文件地址，新候选 deadline 更晚；刷新失败不阻塞现有请求并进入退避；无来源 URL 时不发起请求。
- A8（内存 range 缓存）：完整校验成功的 range 写入带字节预算的 LRU 缓存；相同文件 key 的完整/子范围请求命中缓存时直接返回 206 响应，不发起网络请求并计入命中统计；超过预算按最久未使用淘汰；超过单条上限或未完成的 range 不写入；缓存不跨文件 key 复用。
- A9（统计与诊断）：`player.getStats()` 返回累计任务数、成功/失败数、交付字节、缓存命中/未命中、attempt 数、按 `MediaOutcome` 的计数、按主机名的去 query 统计、刷新次数；`player.getDiagnostics()` 返回最近事件环形缓冲（时间、类型、文件 kind、host、range、outcome/原因），不包含签名 query；无网络上报。
- A10（既有策略保留）：`HOST_CAP = 6`、`GLOBAL_CAP = 32`、`URGENT_RESERVE = 2`、`ETA_BAND = 1.25`、offload 尾部切分、`NO_HOST_MS = 1000`、`nativeRetry` 30 秒、1 分钟 3 次失败熔断 30 秒、非 Akamai `redirect: 'manual'`、P2P 重定向换主机重试与 `Integrity` 永久关闭接管均保持；原有 96 项线程撕裂者测试全部通过。
- A11（页面入口兼容）：懒启动、`localStorage` 同步、postMessage initial/change、live 跳过、地区偏好应用、仅 no-p2p / 仅 thread-ripper / 两者同开三种配置行为不变；`window.fetch` 对异步 `onBeforeFetch` 结果正确等待并保持 `[native code]` 伪装；页面调试入口只在启动后暴露且返回统计/诊断。
- A12（检查与构建）：`npx vitest run src/features/bilibili/threadRipper` 全部通过；`npm run check` 通过；`npm run build:chrome` 成功。

# 约束与不变量

- 以当前 worktree 中已归档的 `thread-ripper-upstream-sync` 实现为基线，不覆盖其同步成果。
- 所有新逻辑保持 MAIN world 页面脚本可运行：不依赖 Node API，不新增依赖，DOM/performance/fetch/Response/ReadableStream 缺失或异常时安全降级。
- 不改变既有 `player` API 的可观察行为（除新增可选方法与扩展 hook 类型）；XHR 接管仍只接受 async `arraybuffer` GET。
- 既有 P2P 域名、no-p2p 策略、候选换签、地区偏好、页面懒启动与配置桥接不得回归。
- 签名 query 不进入统计、诊断或日志的明文事件字段。
- 类型检查（svelte-check）、现有测试与 Chrome 构建保持通过。

# 决策

- D1：前缀续传沿用现有“共享 job buffer + segment frontier 前进”的提交模型，补齐显式前缀确认、失败重试从 frontier 续传与测试；不改为 BTR 的整段临时 chunk 拼接架构。
- D2：流式有序交付通过扩展 `MediaServePhase.serveFetch` + `onBeforeFetch` 支持 `Promise<Response>` 实现；XHR 路径仍按 arraybuffer 完成（仅更新 progress），fetch 路径返回 `ReadableStream` 合成 206 响应。
- D3：自适应分片基于 `hostModel.typicalSpeed(file)` 的实测速率（无测速回退现有估算），分片范围保持 `MIN_PIECE = 192KiB`、`MAX_PIECE = 4MiB`、`MAX_PIECES = 16` 与每 host 分片上限。
- D4：deadline 感知通过新建 `playbackClock.ts` 读取页面 `<video>` 的 `currentTime` / `playbackRate` / `buffered`，由 `createThreadRipper` 可选注入 `playback`；无 video、暂停或无有效缓冲时返回 `null`，不改变无时钟场景。
- D5：启动探测仅针对“该视频尚无测速主机”的首次请求：头块 `STARTUP_PROBE_BYTES = 64KiB`，最多 3 主机错峰（0/120/300ms）竞速；头块完成后按实测速率切分剩余 range。
- D6：签名刷新由 `playinfo.ts` 记录 playurl 来源 URL，`player.refreshPlayinfo(videoKey)` 暴露给引擎；刷新窗口 5 分钟、单视频单飞、失败 30 秒退避、成功 60 秒冷却，使用 `nativeFetch` + `credentials: 'include'`，不修改签名算法。
- D7：range 缓存默认预算 `32MiB`、单条上限 `16MiB`，按文件 key + 连续范围存储；仅在完整校验成功后写入；缓存命中直接合成 206 响应；预算与上限为常量并允许测试通过工厂选项调整。
- D8：统计与诊断集中在 `stats.ts`，通过 `player.getStats()` / `player.getDiagnostics()` 读取；页面启动后挂 `window.__BB_THREAD_RIPPER_DEBUG__`（仅返回快照函数），不新增 UI 或网络请求。
- D9：不修改 popup 设置模型、manifest、README 与既有已归档 spec；本 change 新建能力规格 `bilibili-thread-ripper-scheduling`。

# 待解决问题

（无）

# 验证预期

- 单元测试：`npx vitest run src/features/bilibili/threadRipper`（覆盖新增 P0/P1 测试与既有测试）。
- 静态检查：`npm run check`（svelte-check）。
- 打包冒烟：`npm run build:chrome`。
