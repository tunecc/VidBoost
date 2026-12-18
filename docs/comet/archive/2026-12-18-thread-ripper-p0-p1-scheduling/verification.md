---
generated_from_state_version: 9
---

# 验证

## 当前结果

- 结果: **验收通过，需要你确认**
- 验证情况: **已在实现会话中完成验收**
- 目标周期: 1
- 迭代: 2
- 验证器尝试次数: 1
- 完成时间: 2026-12-18T09:13:21.245Z
- 摘要: 首轮指出的 A4/A5/A7 与日志约束均已修复并有回归测试覆盖；全部 12 项验收通过，122 项测试、svelte-check 与 Chrome 构建均实际通过。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | A1（前缀续传）：分片 attempt 已收到部分字节后失败/被取消，下一次 attempt 的 `Range` 从该分片已确认的 `frontier` 开始，只请求缺失尾部；最终拼接结果与完整 range 字节一致；已确认前缀不会被重复请求覆盖。 | schedulingP0.test.ts 前缀续传用例实际观察到首次 Range bytes=0-1023 中断后重试 bytes=256-1023，最终拼接字节等于完整 range；engine onChunk 从 seg.frontier 续写并对已确认前缀做一致性比较。 |
| A2 | passed | brief.md | A2（流式有序交付）：多分片任务在后续分片尚未完成时，只要从 range 起点开始存在连续完成的分片，就按字节顺序交付给 sink；最终交付总长度与 range 长度一致；XHR 路径仍以完整 `ArrayBuffer` 完成，fetch 路径按有序 chunk 流式读取。 | schedulingP0.test.ts fetch 流用例在第二片未完成时交付首片 128KiB chunk 且未 done，完成后拼接字节与完整 range 一致、206 头正确；XHR 路径 complete 仍以 ArrayBuffer 一次性交付。 |
| A3 | passed | brief.md | A3（自适应分片）：分片大小随该视频已测连接速度调整：低速时趋近下限且不小于 `MIN_PIECE`，高速时增大但不超过 `MAX_PIECE`；同时受 host 数量与分片上限约束；无测速时沿用原估算。 | adaptivePieceSize 单测覆盖 MIN_PIECE/MAX_PIECE/spread 约束；实测速率下低/高速分片请求数分别达到 16/4，无测速回退原 pieceCount 公式，边界常量保持。 |
| A4 | passed | brief.md | A4（播放 deadline 感知）：注入播放时钟后，缓冲前瞻越短任务 `deadlineAt` 越早；同一优先级类内 deadline 更早的任务先获得启动/副本机会；预计完成时间超过 deadline 时提前触发 hedge 副本；无播放时钟或暂停时不产生 deadline，行为与既有调度一致。 | playbackClock、deadlineAt、暂停不 hedge、pump 排序测试通过；本轮修复将 tick 中 hedge/副本调度也改为 compareJobs 按 cls + deadlineAt 排序（engine.ts:752、905、1311），并跳过循环中已移除 job，满足同一优先级类内更早 deadline 先获得启动/副本机会。 |
| A5 | passed | brief.md | A5（启动探测优化）：视频首次请求且尚无测速主机时，先对 range 头部 `STARTUP_PROBE_BYTES` 做最多 3 个主机的错峰竞速（0/120/300ms），头块完成后立即按序交付，并用头块测得的速率把剩余 range 切成自适应分片继续下载；非首次请求不触发启动探测。 | 64KiB 头块、0/120/300ms 三主机竞速、头块后自适应扩展测试通过；本轮新增每视频 startupSeen（engine.ts:290、355-356），仅首次 player serve 请求允许启动探测，新增回归测试覆盖已测 host 冷却后后续请求不再探测（startupProbes 保持 0）。 |
| A6 | passed | brief.md | A6（fetch 媒体拦截）：仅对 GET、无 body、`credentials` 非 `include`、仅 `Range`/`Accept` 头、单个有界 Range、非已知非媒体 URL 的 fetch 媒体请求尝试接管；满足条件且有 serve 阶段时返回合成 206 `Response` 并流式交付有序 chunk；不满足条件、无 playinfo 或 serve 返回 null 时原样走浏览器；P2P 重定向仍按既有 `onResponse` 策略处理；取消 signal 会中止下载并 error 流。 | p1Features 覆盖合成 206 Response 流式 chunk、非 GET/body/credentials include/额外头/多 Range/无 Range/playurl 透传、serveFetch 返回 null 或抛错回退、signal abort error 流；pageEntry 覆盖页面包装 await 异步 hook；serveFetch 已注册并受 trEnabled 门控，既有 redirect 测试通过。 |
| A7 | passed | brief.md | A7（签名刷新）：捕获 playinfo 时记录可复用的 playurl 来源；当文件最早签名 deadline 进入刷新窗口时，每个视频只发起一次刷新请求，刷新响应重新 ingest 并更新同路径文件地址，新候选 deadline 更晚；刷新失败不阻塞现有请求并进入退避；无来源 URL 时不发起请求。 | 来源记录、单飞、成功 60s 冷却、失败 30s 退避、刷新后同 pathname 复用 file.key/videoKey 与更新 deadline 测试通过；本轮修复 maybeRefresh 优先读取 player.filesOf(videoKey) 最新 playinfo 的 deadline（engine.ts:435），新增回归测试验证长任务成功刷新后 60s 冷却结束也不会因旧快照重复触发刷新。 |
| A8 | passed | brief.md | A8（内存 range 缓存）：完整校验成功的 range 写入带字节预算的 LRU 缓存；相同文件 key 的完整/子范围请求命中缓存时直接返回 206 响应，不发起网络请求并计入命中统计；超过预算按最久未使用淘汰；超过单条上限或未完成的 range 不写入；缓存不跨文件 key 复用。 | RangeCache 单测覆盖连续条目拼接子范围、字节预算 LRU 淘汰、超单条/长度不符拒绝、跨 fileKey 隔离；引擎测试覆盖 XHR/fetch 缓存命中 206、无网络、统计 hit/miss，失败 job 不写入缓存；complete 仅完整校验成功后 put。 |
| A9 | passed | brief.md | A9（统计与诊断）：`player.getStats()` 返回累计任务数、成功/失败数、交付字节、缓存命中/未命中、attempt 数、按 `MediaOutcome` 的计数、按主机名的去 query 统计、刷新次数；`player.getDiagnostics()` 返回最近事件环形缓冲（时间、类型、文件 kind、host、range、outcome/原因），不包含签名 query；无网络上报。 | stats 单测与真实 interceptor 测试覆盖累计字段、outcomes/hosts/refreshes、200 条事件环、快照不可变、诊断不含 upsig/签名 query；player.getStats/getDiagnostics 可用且无网络上报。本轮同时用 stripQuery 清理 interceptorIndex/engine 日志 URL 字段，fetch responder 异常日志不再包含签名 query，并新增回归断言。 |
| A10 | passed | brief.md | A10（既有策略保留）：`HOST_CAP = 6`、`GLOBAL_CAP = 32`、`URGENT_RESERVE = 2`、`ETA_BAND = 1.25`、offload 尾部切分、`NO_HOST_MS = 1000`、`nativeRetry` 30 秒、1 分钟 3 次失败熔断 30 秒、非 Akamai `redirect: 'manual'`、P2P 重定向换主机重试与 `Integrity` 永久关闭接管均保持；原有 96 项线程撕裂者测试全部通过。 | engine 常量 HOST_CAP=6、GLOBAL_CAP=32、URGENT_RESERVE=2、ETA_BAND=1.25、PIECES_PER_HOST=4、MAX_PIECES=16、MAX_TRIES=6、JOB_STALL_MS=8000、NO_HOST_MS=1000、NATIVE_RETRY_MS=30s、FAILURES_TO_TURN_OFF=3 均保留；offload、非 Akamai redirect manual、P2P redirect 重试与 Integrity 永久关闭逻辑保持；原有 96 项测试全部通过（总计 122 项）。 |
| A11 | passed | brief.md | A11（页面入口兼容）：懒启动、`localStorage` 同步、postMessage initial/change、live 跳过、地区偏好应用、仅 no-p2p / 仅 thread-ripper / 两者同开三种配置行为不变；`window.fetch` 对异步 `onBeforeFetch` 结果正确等待并保持 `[native code]` 伪装；页面调试入口只在启动后暴露且返回统计/诊断。 | pageEntry 覆盖禁用懒启动→postMessage 启用并暴露 debug、启用时立即 bootstrap 且 await 异步 fetch 合成 206 流、live 跳过、no-p2p-only 配置；[native code] 伪装、localStorage 读取、地区偏好与既有桥接路径保持。 |
| A12 | passed | brief.md | A12（检查与构建）：`npx vitest run src/features/bilibili/threadRipper` 全部通过；`npm run check` 通过；`npm run build:chrome` 成功。 | 实际执行 npx vitest run src/features/bilibili/threadRipper（12 files / 122 tests passed）、npm run check（0 errors / 0 warnings）、npm run build:chrome（成功，bb-thread-ripper.page.js 58.55 kB）均通过。 |

## 检查

| Agent 报告的检查 | 结果 | 执行与证据 |
| --- | --- | --- |
| npx vitest run src/features/bilibili/threadRipper | passed | 在 worktree 执行；12 个测试文件、122 项测试全部通过（原有 96 项 + schedulingP0 11 项 + p1Features 12 项 + pageEntry 3 项）。 |
| npm run check | passed | 在 worktree 执行 svelte-check --tsconfig ./tsconfig.json；svelte-check found 0 errors and 0 warnings。 |
| npm run build:chrome | passed | 在 worktree 执行 Vite 构建成功；产出 dist/assets/bb-thread-ripper.page.js 58.55 kB（gzip 21.18 kB），cleanup-package-dir 完成。 |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- npx vitest run src/features/bilibili/threadRipper: passed — 在 worktree 执行；12 个测试文件、122 项测试全部通过（原有 96 项 + schedulingP0 11 项 + p1Features 12 项 + pageEntry 3 项）。
- npm run check: passed — 在 worktree 执行 svelte-check --tsconfig ./tsconfig.json；输出 svelte-check found 0 errors and 0 warnings。
- npm run build:chrome: passed — 在 worktree 执行 Vite 构建成功；产出 dist/assets/bb-thread-ripper.page.js 58.55 kB（gzip 21.18 kB），cleanup-package-dir 完成。
- 已知限制: 未在真实浏览器中对 Bilibili 线上页面做手动播放联调；验证基于 122 项单元测试（含页面入口与合成 fetch 响应）、svelte-check 与 Chrome 扩展构建。
- 已知限制: 运行中的 job 仍使用启动时快照的候选地址继续下载；刷新后的新地址用于后续请求与候选构造，maybeRefresh 通过最新 filesOf 判断是否还需刷新。

## 阻塞项

- **user**: Verification passed; user acceptance is required before Archive. — next: `await-user`

## 风险与跳过的工作

- 未在真实浏览器对 Bilibili 线上页面做手动播放联调；验证基于 122 项单元测试（含页面入口与合成 fetch 响应）、svelte-check 与 Chrome 扩展构建。
- 运行中的 job 继续使用启动时快照的候选地址下载，刷新后的新地址用于后续请求与候选构造；本轮已修复基于最新 filesOf 的刷新判断以避免旧快照重复触发。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | fail | A4, A5, A7 | 实现主体与 119 项测试、类型检查、Chrome 构建均通过，A1/A2/A3/A6/A8/A9/A10/A11/A12 满足。发现 3 项需回到 Build 修正的规格偏差：A4 hedge 副本在槽位竞争时未按 deadline 排序；A5 同一视频在已测 host 不可用后可能再次启动探测；A7 长任务在成功刷新 60s 后基于旧快照重复触发刷新。另发现新增 fetch responder 异常日志包含签名 query，需按 brief 约束清理。 | 2026-12-18T09:09:45.470Z |
| 1 | 2 | 1 | pass | — | 首轮指出的 A4/A5/A7 与日志约束均已修复并有回归测试覆盖；全部 12 项验收通过，122 项测试、svelte-check 与 Chrome 构建均实际通过。 | 2026-12-18T09:13:21.245Z |



## 结论

首轮指出的 A4/A5/A7 与日志约束均已修复并有回归测试覆盖；全部 12 项验收通过，122 项测试、svelte-check 与 Chrome 构建均实际通过。
