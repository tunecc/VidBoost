# 目标

让 VidBoost 的 H5 倍速功能(默认"稳住倍速 = 均衡"模式)在小红书(xiaohongshu.com)视频页面真实生效:用户按快捷键改速后,倍速被应用并被守住;同时保持低干预实现,避免触发小红书风控。

# 背景与调查发现(代码事实)

- 倍速链路:`src/content/index.ts` 挂载 `H5Enhancer`(隔离世界)→ `MediaBridge`(`window.postMessage`)→ `media-kernel.page.ts`(MAIN world,manifest `<all_urls>` 注入)→ `RateController`。
- "稳住倍速"三档(`h5_config.compatMode`):`safe`(只改一次)/ `compat`(均衡,改速后 `stickyMs=3000` 窗口内 reconcile)/ `strict`(持续守护)。默认 `compat`。
- `src/lib/siteProfiles.ts` 目前没有 `xiaohongshu` 站点配置;H5Enhancer 对未知站点走默认 compat 路径(douyin 有专属 MAIN-world guard,小红书没有)。
- manifest 的 content_scripts 与 media-kernel 均为 `<all_urls>`,小红书页面应当被注入;具体失效根因尚未实测,候选假设:
  1. 小红书把 `playbackRate` 刷回 1x(时机待实测:切换视频/滚动 feed/暂停后);
  2. 快捷键事件或 primary 视频选择在小红书页面结构下失效;
  3. postMessage 通道被页面脚本干扰。
- 调试环境事实(2026-11-29 实测):
  - 用户 Brave 正在运行但未开远程调试端口(9222 等均未监听;9223 为 Moor 托管浏览器,非用户 Brave)。
  - chrome-devtools(Moor)与 Playwright MCP 各自持有自己启动的空白浏览器实例,连接目标在 MCP 启动时固定,无法直接接管用户 Brave。
  - Chromium 136+ 默认禁止默认用户数据目录的 CDP 调试,Brave 158 同样受限;直连现有 Brave 需先设置 `DevToolsRemoteDebuggingAllowed` 策略并带 `--remote-debugging-port` 重启。
- 调试约束(用户明确要求):小红书风控严格。调试时由用户打开并选定视频页面,Agent 通过浏览器控制做只读观察与最小必要操作;不自动登录、不做高频自动化操作;不在新浏览器 profile 里登录小红书(新指纹登录风险高)。

# 范围

## 目录结构

### 修改

- `src/lib/siteProfiles.ts` — 新增 `xiaohongshu` 站点 profile(域名 `xiaohongshu.com`/`xhslink.com`),按根因补充倍速相关配置。
- `src/features/H5Enhancer.ts` — 小红书站点的倍速应用适配(按实测根因决定具体改动)。
- `src/features/media-kernel/*`(按需)— 若根因在内核(视频识别/守护策略),在 MAIN-world 内核侧修复。

### 明确不建

- `public/manifest.json` — 已 `<all_urls>` 注入,无需新增权限或入口。
- 不做"打开/切换视频自动应用默认倍速"功能(用户已确认不做)。

# 上网调研结论(2026-11-29,来源见验收前说明)

- 小红书播放器为字节 **xgplayer** 定制版;视频在主文档(无 iframe),Vue SPA 客户端动态渲染,任何静态查询都会落空,需事件/Observer 等待挂载。
- **WebCodecs(usewcs)路径【关键】**:video 带 `usewcs="1"` 属性时是代理元素,**直接写 `playbackRate` 无效**;唯一有效手段是点击原生倍速菜单项 `li[cname]`,官方档位仅 `0.5/0.75/1/1.5/2`(生产包实证 `playbackRate:[2,1.5,1,.75,.5]`),该路径上限 2x,>2x 无公开解法。这是"改速完全没效果"的最可能根因。
- 站点重置倍速时机:换视频/重建播放器实例(内部 `rate` 默认 1,canplay 前后回写)与清晰度切换;暂停/seek 无公开记录会重置。与"均衡语义:换视频回 1x"的用户决定一致。
- 参考实现:WhiteSevs「小红书优化」(GreasyFork #483960,566★)——不 hook prototype、不 defineProperty、不持续轮询;监听 `loadstart/loadedmetadata/canplay/play`(捕获)+ MutationObserver(src/usewcs 属性)事件驱动;非代理视频直接写 `defaultPlaybackRate`+`playbackRate`,代理视频点菜单;以 `.xgplayer` 容器内主 video 为准(排除清晰度切换的多 video)。
- 风控:无任何"改 playbackRate 被封号"公开案例;社区风险集中在自动评论/批量操作类脚本。低调设计(不 hook、模拟真人点击菜单)已是社区共识做法。
- 关键选择器:`video` / `.xgplayer` / `.xgplayer-playbackrate`(及 `xg-playbackrate ul`)/ `li[cname="1.5"]` / WebCodecs 标记 `video[usewcs="1"]`。
- 本机调试环境:Moor 托管 Chrome 用户数据目录 `/Users/tune/Library/Caches/ms-playwright-mcp/mcp-chrome-8a5edab`(持久化,登录可保留),CDP 端口 127.0.0.1:9223。

# 用户决定(2026-11-29)

- Q1(已答):当前倍速在小红书"没有任何效果",本次目标就是**做适配让倍速生效**——按快捷键改速后立即生效并被守住;不做"自动默认倍速"新功能。
- Q2(已答):守护采用**均衡语义**——每次改速只守住当前视频(窗口内),换视频回 1x,最低干预。
- Q3(已答):调试使用 Agent 可控制的**托管 Chrome**(chrome-devtools MCP,127.0.0.1:9223),由**用户在该浏览器里自行登录小红书**并选定视频页;不重启用户 Brave。

## 第二轮需求修订(2026-11-29,验收后用户反馈)

- R1(已答):usewcs 代理路径下**按回 1x 也必须生效**。已确认的真实缺陷:现实现按 video 元素 `playbackRate` 属性判断是否跳过菜单点击,而真实 usewcs 会话中该属性与实际播放**脱钩**(属性值不可信),会错误跳过"回 1"点击。代理路径必须总是执行菜单点击。
- R2(已答):要求**与其他视频站一致,支持最高 16x,不走原生菜单 2x 上限**。

## 第二轮调研结论(2026-11-29,生产包逐字节分析)

- usewcs 本质:video 是 WebCodecs 解码管线代理元素(画面经 MediaStreamTrackGenerator 喂帧,声音走 AudioWorklet),MediaStream 驱动的 video **天然忽略 playbackRate**;速度唯一入口是解码器实例 `cmse.currentPlaybackRate`。
- **>2x 无数值钳制**:Proxy → cmse → 渲染 Worker 全链路仅校验 `rate > 0`,无上限;音频经 AudioWorklet 提速不受 `<audio>` 元素 16x 限制。架构上 16x 可行。
- **官方客户端开关**【生产包原文】:`Codec.isSupportWebCodecs()` 首行 `if("1"===localStorage._closeWebCodecs) return !1` —— 写入该键即关闭 WebCodecs,H264(及有硬件 HEVC 的 H265)回落**标准原生 video(浏览器原生 MSE)**,`playbackRate` 直写 0.0625–16x 全范围生效。此为站点自己的调试逃生门,无需 hook prototype 或拦截模块加载器。
- 代价:`_closeWebCodecs=1` 关闭整个 profile 下小红书的 WebCodecs 解码(回标准 MSE);无硬件 HEVC 机器的 H265 内容会退到 WASM 代理路径(该路径不打 usewcs 标但仍为代理元素,直写无效,保留菜单 ≤2x 兜底)。
- 残余对抗点:原生路径下 xgplayer 插件在每次 `play` 事件把速度拉回菜单选中值——与均衡语义一致(3 秒守护窗口内 reconcile 守住,窗口结束后以站点行为为准)。
- 排除方案:webpack chunk push 拦截捕获解码器实例以直设 `currentPlaybackRate`(可行但模块级侵入、随 bundle 更新脆弱,不符合低干预约束,不做)。

## 第三轮需求修订(2026-11-29,第二轮验收后用户反馈)

- R3(已答,后被 R4 修订):~~隐藏站点原生倍速菜单~~ → 见第四轮 R4。
- 实测反馈依据:经 `_closeWebCodecs` 开关走标准路径直写 3x 时,站点原生菜单显示仍停留在 2x(速率不匹配任何官方档位时 UI 不更新),直到切回 1x 才同步——误导用户。

## 第四轮需求修订(2026-11-29,第三轮验收后用户反馈)

- R4(已答):**不隐藏原生倍速菜单,改为把原生菜单显示直接同步为 VidBoost 当前实际倍速**——设 3x 时菜单显示"3x"。撤回 R3 的隐藏样式注入;改为内核在 xiaohongshu.com 上每次成功应用倍速后同步原生菜单 UI:更新菜单标签(`p.playback-name`)为实际生效值;`li.selected` 高亮仅在速率恰为官方档位时设置(非档位速率不高亮任何项,只更新标签,保持诚实显示);代理路径菜单点击后站点自身会同步 UI,内核同步结果一致。重写 A10:菜单可见、标签显示实际生效倍速、非档位速率不高亮档位项;其他行为不变。

# Open questions

(无 [blocking] 项)

# 非目标

- 不做绕过小红书风控/鉴权的对抗性设计;所有守护仅针对页面内 `playbackRate` 属性。
- 不新增扩展权限(manifest 保持 `<all_urls>`,不加 host_permissions)。

# 验收示例

- A1 候选:小红书视频页改速(含 usewcs 会话回 1x)实际生效,OSD 显示实际生效倍速。
- A2 候选:均衡模式守护语义不变(改速后约 3 秒窗口内不被刷回,窗口结束后不再干预)。
- A3 候选:换视频(切换笔记/滑动 feed)后不自动沿用倍速,最低干预语义不变。
- A4 候选(重写):小红书上默认经官方 `localStorage._closeWebCodecs` 开关关闭 WebCodecs 解码,回落标准原生 video 路径,`playbackRate` 直写支持至浏览器上限 16x;内核 MAIN-world 脚本在 xiaohongshu.com 页面 document_start 阶段写入该键(try/catch 保护,不影响其他站点)。
- A5 候选:残留代理路径(如无硬件 HEVC 的 H265 WASM)兜底:菜单取档 ≤2x,**总是执行点击**(不按元素 playbackRate 判断跳过,修复回 1 不复原);>2x 请求就近取档,OSD 显示实际生效值。
- A6 候选:守护保持低干预:不 hook HTMLMediaElement prototype、不拦截模块加载器、无持续高频轮询;菜单点击仅在用户主动改速时发生。
- A7 候选:YouTube/B 站/抖音等现有站点倍速行为回归不变;`_closeWebCodecs` 写入仅限小红书域名。
- A8 候选:`npm run check` 通过;chrome/firefox 构建成功;适用平台验证脚本通过;内核单测覆盖新增逻辑。
- A9 候选:托管 Chrome 小红书视频页实测(标准路径全速 + 模拟代理路径回 1/取档)通过;真实 usewcs 会话(用户 Brave)由用户更新扩展后复验。
- A10 候选(第四轮重写):xiaohongshu.com 上原生倍速菜单**保持可见**,且标签(`p.playback-name`)显示 VidBoost 实际生效倍速(如 3x 显示"3x");速率恰为官方档位时对应 `li` 高亮,非档位速率不高亮任何 `li`;R3 的隐藏样式注入撤回;其他站点不受影响;代理路径兜底点击仍可用。

# 参考来源(调研)

- WhiteSevs/TamperMonkeyScript「小红书优化」源码(GreasyFork #483960,XHSVideo.ts)——事件驱动倍速与 usewcs 处理。
- 小红书 PC 生产 JS 包 `fe-static.xhscdn.com/.../index.7450b53e.js`——xgplayer 配置与倍速档位实证。
- charlesAcmen/xiaohongshu-video-speed-control(GreasyFork #574801)、ZhengZhaoxi「小红书倍速增强」(#524835)——菜单注入参考。
- bytedance/xgplayer 官方仓库——播放器结构与 playbackrate 插件。
