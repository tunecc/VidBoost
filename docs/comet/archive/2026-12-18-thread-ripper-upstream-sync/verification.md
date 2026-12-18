---
generated_from_state_version: 6
---

# 验证

## 当前结果

- 结果: **验收通过，需要你确认**
- 验证情况: **已在实现会话中完成验收**
- 目标周期: 1
- 迭代: 1
- 验证器尝试次数: 1
- 完成时间: 2026-12-18T08:33:36.638Z
- 摘要: 验收通过。A1–A14 全部满足：全量同步上游 6c71909 的 thread-ripper/no-p2p 引擎行为，保留 VidBoost 地区偏好与懒启动引导；9 个测试文件 96 项测试、svelte-check 与 build:chrome 均通过，未发现需求遗漏或范围缩减。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | A1（P2P 域名与分类）：`isP2PCDNDomain` 对 `29e749o.edge.mountaintoys.cn`、`b-baaa93cg2y85fbm6d2wwavz6ydx6f.edge.mountaintoys.cn`、`foo.mountaintoys.cn`、`x.bvmlt.top`、`x.yirujs.com` 返回 `true`；`classifyCdnUrl` 对 `https://xy220x202x9x135xy.mcdn.bilivideo.cn:8082/v1/resource/upgcxcode/...?...&os=mcdn` 返回 `mcdn-tf`；`isP2PRedirect` 对 `type: 'opaqueredirect'`、status 301/302/303/307/308、以及 `redirected: true` 且 `url` 落在 P2P 域名时返回 `true`，对普通 206/200 或落在非 P2P 域名的重定向返回 `false`。 | cdnClassify.test.ts 覆盖 mountaintoys/bvmlt/yirujs 域名、mcdn-tf 优先分类（含 /v1/resource/upgcxcode）、isP2PRedirect 的 opaqueredirect/301/302/303/307/308/redirected+P2P 与 206/200/非 P2P 负例；96 项测试全部通过。 |
| A2 | passed | brief.md | A2（中继地址不换签）：以 `/v1/resource/upgcxcode/...` 地址生成候选时，除列出的原地址外不生成任何换签候选；以普通 `/upgcxcode/...`（非 Akamai、非 P2P）地址生成候选时，仍向所有可用 upgcxcode 主机（含种子主机）生成换签候选，且换签主机列表不含 Akamai 主机与 P2P 主机。 | candidates.test.ts 验证 /v1/resource/upgcxcode 只保留原候选、普通 /upgcxcode 生成含 cmask/hk-09/hk-13 的换签候选且不含 Akamai/P2P；通过。 |
| A3 | passed | brief.md | A3（no-p2p 策略）：`mcdn-tf`（含 `/v1/resource/upgcxcode/...`）候选转换为 `https://proxy-tf-all-ws.bilivideo.com/?url=<encode 后的原 href>`，保留原 `deadline`、`tier = Proxy`、`p2p = false`；`szbdyd` 仍按 `xy_usource` 改写为 `https://<source><原 path+query>`；`mcdn-upgcxcode` 不产生新候选。 | noP2pPolicy.test.ts 验证 mcdn-tf（含 wrapped upgcxcode）转 proxy-tf-all-ws 且保留 deadline、tier=Proxy、p2p=false，szbdyd 按 xy_usource 改写，mcdn-upgcxcode 丢弃；通过。 |
| A4 | passed | brief.md | A4（种子主机与地区偏好）：候选种子包含 `upos-sz-staticcos-cmask.bilivideo.com`、`cn-hk-eq-01-09.bilivideo.com`、`cn-hk-eq-01-13.bilivideo.com`，不包含 `upos-sz-mirrorhw.bilivideo.com` 与 Akamai 主机；`setRegionPreference('mainland')` 时换签主机只含大陆主机，`'overseas'` 时只含海外主机，`'auto'` 时全部保留；当存在偏好地区的非 P2P 候选时，非偏好地区的 as-listed 非 P2P 候选 tier 降为 `RegionFallback` 且仍保留在候选中，不存在偏好地区候选时不降级。 | candidates.test.ts 验证新增/移除种子与 mainland/overseas/auto 地区过滤、非偏好 as-listed 降为 RegionFallback 且无偏好候选时不降级；通过。 |
| A5 | passed | brief.md | A5（403 按签名地址排除）：`recordOutcome({ hostname, href }, file, MediaOutcome.Refused, now, false)` 后，`isExcluded` 对该 `href` 返回 `true`，同一主机该文件的另一个签名地址返回 `false`；60 秒后恢复可用；`MediaOutcome` 不再包含 `Expired`，401/403 统一归类为 `Refused`。 | hostModel.test.ts 验证 Refused 仅排除对应 href 60 秒、同主机其他签名仍可用、MediaOutcome 无 Expired；engineClassify.ts:35 将 401/403 归类为 Refused；通过。 |
| A6 | passed | brief.md | A6（手动重定向）：thread-ripper `fetchRange` 请求非 Akamai 主机时 fetch init 的 `redirect` 为 `'manual'`，请求 Akamai 主机时为 `'follow'`；`serveDirect` 同样按主机类型选择。 | interceptorRedirect.test.ts 通过 engine fetchRange 与 serveDirect 两条路径断言非 Akamai redirect:'manual'、Akamai redirect:'follow'；通过。 |
| A7 | passed | brief.md | A7（XHR 重定向重试）：仅开启屏蔽 P2P（无 serve 接管）时，媒体 XHR 由 `serveDirect` 接管；首个候选返回 302/opaqueredirect 时取消响应体、记录 `Redirect`、换未尝试的候选主机重试；成功时把状态 / 头 / 流式进度 / 响应体交付 XHR；连续 4 次仍为重定向或无可换主机时调用 `sink.error()`。 | interceptorRedirect.test.ts 验证 serveDirect 遇 opaqueredirect 取消 body、换主机重试并成功交付 206/头/响应体，以及连续 5 次重定向后 sink.error()；通过。 |
| A8 | passed | brief.md | A8（fetch 重定向重试）：`onResponse` 对 `redirected === true` 且落在 P2P 域名的媒体响应取消响应体、记录 `Redirect`、换未尝试候选用 `$fetch` 重试（最多 4 次），成功返回新响应；仍失败抛出 `TypeError('Failed to fetch')`；非媒体 URL 或未重定向响应原样返回。 | interceptorRedirect.test.ts 验证 onResponse 对 redirected+P2P 响应取消 body 并用 $fetch 换主机重试，4 次仍失败抛 TypeError('Failed to fetch')，非 P2P/非媒体/未重定向原样返回；通过。 |
| A9 | passed | brief.md | A9（引擎调度）：引擎使用 `needPrimary` 调度与 `NO_HOST_MS = 1000`；没有任何在途请求且没有可用主机持续 1 秒时以 `'no host left to take it'` 放弃任务；不再包含 `fallbackToNative`、`COMMIT_TIMEOUT_MS`、`HEDGE_HEADROOM`、`rescue` / `relieve` / `endgame` 逻辑；warm-up 在 serve 请求时触发并经 `player.filesOf` 取得同视频文件；`giveUp` 记录 `nativeRetry` 并使 XHR 失败。 | interceptorRedirect.test.ts 验证无可用主机持续约 1 秒后以 'no host left to take it' giveUp 并使重试走浏览器；engine.ts 使用 needPrimary、NO_HOST_MS=1000，无已移除的 fallbackToNative/COMMIT_TIMEOUT_MS/HEDGE_HEADROOM/rescue/relieve/endgame；warm-up 经 player.filesOf 触发，giveUp 写 nativeRetry；通过。 |
| A10 | passed | brief.md | A10（上游 bugfix）：`settleRace` 中无首字节 racer 仅在 leader 于 racer 启动后仍有字节到达（`leader.lastByteAt > att.startedAt`）时才被取消；`launch` 在 `running.size === 0` 时调用 `model.noteBytes(att.startedAt)`。 | 源码核对 engine.ts:733 settleRace 条件包含 leader!.lastByteAt > att.startedAt，engine.ts:611 在 running.size === 0 时调用 model.noteBytes(att.startedAt)，与上游 6c71909 一致。 |
| A11 | passed | brief.md | A11（探索与探测）：`launch` 对范围不小于 `FULL_SAMPLE` 的尝试调用 `noteProbe`；`lastProbedAt` 返回该主机该视频最近探测时间（未探测为 `-Infinity`）；多片任务最多在 `EXPLORE_WIDTH = 3` 个未测量主机上发起探索竞速，`choose` 对未测量主机按「层级偏好、未探测过优先、最少活跃、最早探测、随机」选择。 | hostModel.test.ts 验证 lastProbedAt 初始 -Infinity 与 noteProbe 更新；interceptorRedirect.test.ts 验证 >= FULL_SAMPLE 的尝试调用 noteProbe；engine.ts:114 EXPLORE_WIDTH=3 且 choose 按层级/未探测/活跃/最早探测/随机排序；通过。 |
| A12 | passed | brief.md | A12（xhr 与类型同步）：`SyntheticXhrSink` 不再提供 `fallbackToNative`，responder 抛错时直接 `error()`；`onAfterXhrOpen` 从 hook 与 `xhrHooks` 移除；`XhrSendContext` 不含 `xhr`、`originalUrl`、`timeout` 字段。 | interceptorRedirect.test.ts 验证 SyntheticXhrSink 以 (xhr, state) 构造且无 fallbackToNative；xhrOverride.ts 的 responder 异常路径直接调用 error()；types.ts 的 XhrSendContext 不含 xhr/originalUrl/timeout，onAfterXhrOpen 已从 hook 与 xhrHooks 移除；通过。 |
| A13 | passed | brief.md | A13（页面引导兼容）：`bilibiliThreadRipper.page.ts` 保留懒启动（两开关都关闭时不接管页面）、localStorage 同步配置、postMessage 初始/变更同步、live 跳过、`setRegionPreference` 应用；仅开屏蔽 P2P、仅开线程撕裂者、两者同开三种配置下均能正确注册相应 phase 并正常工作。 | bilibiliThreadRipper.page.ts 只读审查确认保留 localStorage 同步读取、postMessage initial/change、live 跳过、setRegionPreference，以及按开关懒注册 no-p2p policy/serve phase（仅 no-p2p、仅 thread-ripper、两者同开）；build:chrome 成功。 |
| A14 | passed | brief.md | A14（检查与构建）：`npx vitest run src/features/bilibili/threadRipper` 全部通过；`npm run check` 通过；`npm run build:chrome` 成功。 | 在 worktree 执行 npx vitest run src/features/bilibili/threadRipper（9 文件/96 测试通过）、npm run check（0 errors/0 warnings）、npm run build:chrome（成功产出 bb-thread-ripper.page.js）均通过。 |

## 检查

| Agent 报告的检查 | 结果 | 执行与证据 | 验收项 | 执行原因 |
| --- | --- | --- | --- | --- |
| npx vitest run src/features/bilibili/threadRipper | passed | worktree 执行；9 个测试文件、96 个测试全部通过（含 interceptorRedirect.test.ts 12 项）；验收时重新执行确认。 | A1, A2, A3, A4, A5, A6, A7, A8, A9, A11, A12, A14 | — |
| npm run check | passed | worktree 执行 svelte-check --tsconfig ./tsconfig.json；found 0 errors and 0 warnings。 | A12, A13, A14 | — |
| npm run build:chrome | passed | worktree 执行完整 Vite 构建；成功产出 bb-thread-ripper.page.js（44.15 kB，gzip 16.48 kB）并清理 dist。 | A13, A14 | — |
| 源码与上游 6c71909 对照审查 | passed | 核对 engine.ts、hostModel.ts、candidates.ts、cdnClassify.ts、interceptorIndex.ts、xhrOverride.ts、types.ts、noP2pPolicy.ts 与 page.ts 的关键行为与已移除 API；A10/A13 由该只读审查覆盖。 | A5, A9, A10, A11, A12, A13 | — |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- npx vitest run src/features/bilibili/threadRipper: passed — 在 worktree /Users/tune/Develop/GitHub/VidBoost/.worktrees/thread-ripper-upstream-sync 执行；9 个测试文件、96 个测试全部通过（含新增 interceptorRedirect.test.ts 12 项）。
- npm run check: passed — 在 worktree 执行 svelte-check --tsconfig ./tsconfig.json；输出 found 0 errors and 0 warnings。
- npm run build:chrome: passed — 在 worktree 执行全部 Vite 构建；成功产出 bb-thread-ripper.page.js（44.15 kB，gzip 16.48 kB）并完成 cleanup-package-dir。
- 已知限制: 未在真实浏览器中对 Bilibili 线上页面做手动播放联调；本次验证基于单元测试、类型检查与扩展构建。

## 阻塞项

- **user**: Verification passed; user acceptance is required before Archive. — next: `await-user`

## 风险与跳过的工作

- 未在真实浏览器中对 Bilibili 线上播放链路做手动联调；现有证据为单元测试、类型检查、扩展构建与源码对照。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | pass | — | 验收通过。A1–A14 全部满足：全量同步上游 6c71909 的 thread-ripper/no-p2p 引擎行为，保留 VidBoost 地区偏好与懒启动引导；9 个测试文件 96 项测试、svelte-check 与 build:chrome 均通过，未发现需求遗漏或范围缩减。 | 2026-12-18T08:33:36.638Z |



## 结论

验收通过。A1–A14 全部满足：全量同步上游 6c71909 的 thread-ripper/no-p2p 引擎行为，保留 VidBoost 地区偏好与懒启动引导；9 个测试文件 96 项测试、svelte-check 与 build:chrome 均通过，未发现需求遗漏或范围缩减。
