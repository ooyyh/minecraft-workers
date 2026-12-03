export const apiDocs = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MC Bot API</title>
<style>
:root{color-scheme:light;--bg:#f7f5f2;--paper:#fffdfa;--ink:#292622;--muted:#7b746d;--line:#e6dfd8;--accent:#b85d42}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.75 system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:1040px;margin:auto;padding:34px 28px 80px}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}.eyebrow{color:var(--accent);letter-spacing:.14em;font:700 11px Consolas,monospace}h1{font:500 42px/1.15 Georgia,"Songti SC",serif;margin:18px 0}h2{font-size:21px;font-weight:600;border-top:1px solid var(--line);padding-top:26px;margin-top:36px}p,li{color:var(--muted)}code,pre{font:13px/1.65 Consolas,monospace;background:#eee8e1;border-radius:5px}code{padding:2px 5px;overflow-wrap:anywhere}pre{padding:18px;overflow:auto;border:1px solid var(--line);background:var(--paper);color:var(--ink)}.table{overflow-x:auto;border:1px solid var(--line);border-radius:10px;background:var(--paper)}table{border-collapse:collapse;width:100%;min-width:640px}td,th{text-align:left;vertical-align:top;border-bottom:1px solid var(--line);padding:11px 14px}th{background:#f2eee8;font-size:12px;color:var(--muted)}tr:last-child td{border-bottom:0}.note{padding:14px 18px;border-left:3px solid #d97757;background:var(--paper);border-radius:0 8px 8px 0}nav{display:flex;flex-wrap:wrap;gap:8px 18px;margin:24px 0;font-size:13px}footer{margin-top:40px;color:var(--muted);font-size:12px}@media(max-width:600px){main{padding:24px 16px 60px}h1{font-size:34px}pre{font-size:11px}}
</style></head><body><main>
<a href="/">← 返回控制台</a><p class="eyebrow">MINECRAFT BOT / API REFERENCE</p><h1>控制接口</h1>
<p>管理单个 Minecraft Java 1.8.9（协议 47）离线机器人。服务器地址保存于 Durable Object，默认 <code>play.simpfun.cn:32101</code>，可在控制台修改。</p>
<nav aria-label="文档目录"><a href="#auth">认证</a><a href="#server">服务器</a><a href="#bot">机器人</a><a href="#control">实时控制</a><a href="#world">世界数据</a><a href="#limits">限制与验证</a></nav>
<h2 id="auth">认证与请求约定</h2>
<p><code>POST /api/login</code> 接收 <code>{"username":"admin","password":"输入你的密码"}</code>。成功返回 <code>{"ok":true}</code> 和有效期 12 小时的 <code>Secure; HttpOnly; SameSite=Strict</code> Cookie。<code>POST /api/logout</code> 清除浏览器 Cookie，不停止机器人，也不撤销其他客户端已经持有的令牌。</p>
<p>除登录外的管理接口需要 Cookie 或 HTTP Basic 认证。配置非空 <code>ADMIN_PASSWORD</code>；推荐独立随机强密码（例如至少 20 字符），已有非空短密码仍可使用。下面的 curl 命令会交互询问密码：</p>
<pre>curl -u admin https://YOUR-WORKER.workers.dev/api/bot</pre>
<p>带参数请求的正文须为 JSON 对象，最多 <strong>1024 个 UTF-8 字节</strong>。服务端逐块读取并在超限时取消，不依赖 Content-Length。API 响应使用 <code>Cache-Control: no-store</code>；浏览器非 GET 请求的 Origin 必须与站点一致。</p>
<div class="table"><table><tr><th>HTTP 状态</th><th>含义</th></tr><tr><td>400</td><td>JSON、参数或请求体读取失败；游戏操作条件不满足。</td></tr><tr><td>401</td><td>未登录、Cookie 过期，或管理员/密码错误。</td></tr><tr><td>403</td><td>跨站管理请求被拒绝。</td></tr><tr><td>413</td><td>JSON 请求体超过 1 KiB。</td></tr><tr><td>503</td><td>登录服务暂时不可用，例如管理员 Secret 未配置。</td></tr></table></div>
<p>错误通常返回 <code>{"error":"原因"}</code>。服务器探测有自己的 <code>ok</code> 字段：即使 HTTP 为 200，也需要检查探测结果。</p>
<h2 id="server">服务器配置与探测</h2>
<div class="table"><table><tr><th>方法 / 路径</th><th>请求与响应</th></tr>
<tr><td>GET /api/config</td><td><code>{"target":{"hostname":"play.example.com","port":25565}}</code></td></tr>
<tr><td>POST /api/config</td><td>正文 <code>{"hostname":"play.example.com","port":25565}</code>。返回 <code>{target,changed,reconnecting}</code>；地址变化时运行中的机器人重连。</td></tr>
<tr><td>POST /api/server/probe</td><td>正文同配置接口，测试指定地址，不保存。返回 <code>{ok,target,tcpConnected,elapsedMs,status?}</code>；失败有 <code>stage,error</code>。</td></tr>
<tr><td>GET /api/server</td><td>探测当前已保存的服务器，响应同上。</td></tr></table></div>
<p>地址校验支持公网域名、IPv4、IPv6；端口为 1–65535。TCP 探测截止时间 10 秒。能返回服务器状态不等于可以登录，仍取决于版本、认证模式和服务器策略。</p>
<h2 id="bot">机器人与状态</h2>
<div class="table"><table><tr><th>方法 / 路径</th><th>请求与行为</th></tr>
<tr><td>GET /api/bot</td><td>返回机器人状态，字段见下表。</td></tr>
<tr><td>POST /api/bot/start</td><td><code>{"username":"CodexBot"}</code>，用户名为 3–16 位字母、数字或下划线。<code>{}</code> 使用默认名；空正文或损坏 JSON 返回 400。返回当前状态，连接可能仍在建立。</td></tr>
<tr><td>POST /api/bot/stop</td><td>无需正文，清除期望运行状态并断开连接，返回状态。</td></tr>
<tr><td>POST /api/bot/chat</td><td><code>{"message":"/list"}</code>，最多 <strong>100 UTF-8 字节</strong>，必须已进入游戏。成功返回 <code>{"sent":true}</code>。</td></tr>
<tr><td>POST /api/bot/control</td><td>替换控制输入，返回当前状态。字段与时序见下一节。</td></tr></table></div>
<p>中文通常每字 3 字节，表情可能更多。聊天返回成功表示发送操作完成，不代表服务器已经执行命令。</p>
<div class="table"><table><tr><th>状态字段</th><th>说明</th></tr>
<tr><td>phase / connected / desired</td><td>阶段：stopped、connecting、login、play、disconnected、error。connected 表示当前连接进入 play；desired 表示是否继续运行并尝试恢复连接。</td></tr>
<tr><td>username / target</td><td>游戏用户名及当前服务器地址。</td></tr>
<tr><td>position</td><td><code>{x,y,z,yaw,pitch}</code> 或 null；Y 为脚部位置，角度为度。</td></tr>
<tr><td>positionSequence</td><td>当前对象内的服务器位置校正序号，每次位置校正后递增。</td></tr>
<tr><td>health / food</td><td>服务器报告的生命值和饥饿值；未收到时为 null 或尚未出现该字段。</td></tr>
<tr><td>chunkCount / cachedChunkCount / coldCacheBytes</td><td>热区块数、冷热合计区块数、冷缓存压缩数据字节数。</td></tr>
<tr><td>packets / keepAlives / lastPacket / since</td><td>数据包和心跳计数、最后收包时间、进入游戏时间。</td></tr>
<tr><td>logs / disconnectReason</td><td>最近最多 80 条事件 <code>{at,kind,text}</code>，单条 text 最多 500 字符；最近断开原因。</td></tr></table></div>
<h2 id="control">实时控制与失焦释放</h2>
<pre>{
  "forward": true, "back": false, "left": false, "right": false,
  "jump": false, "sprint": false, "sneak": false,
  "yaw": 90, "pitch": 0, "positionSequence": 3
}</pre>
<p>布尔字段控制移动，遗漏的按键视为释放。yaw/pitch 必须为有限数值；pitch 限制为 -90° 到 90°。持续持有按键时，控制台每 <strong>100 ms</strong> 续发一次；服务端 <strong>750 ms</strong> 未收到控制便清除按键，之后仍按惯性和重力运动。服务端移动循环每 50 ms 运行一次，不按每个 HTTP 请求额外移动。</p>
<p>从最新状态或世界响应读取 <code>positionSequence</code> 并原样发送。若它与当前序号不同，服务端忽略该次输入并返回新状态，避免旧请求覆盖传送后的视角；兼容客户端可省略，但失去这一保护。对象重建可能重置序号，连接恢复后应重新读取状态。</p>
<p>控制台点击画面锁定鼠标，WASD 移动、空格跳跃、Shift 潜行、Ctrl 疾跑，Esc 释放。隐藏页面、失焦、暂停画面或退出登录会尝试发送全部释放；触屏支持拖动转向和屏幕按钮。</p>
<h2 id="world">世界数据与缓存</h2>
<p><code>GET /api/world</code> 返回 <code>{position,positionSequence,phase,connected,chunks,voxels,voxelStates,voxelCount,chunkCount,nearest}</code>。</p>
<div class="table"><table><tr><th>字段</th><th>数据布局</th></tr>
<tr><td>voxels</td><td>扁平数组，每四项为一个方块 <code>[x,y,z,blockId]</code>。方块范围为 [x,x+1]、[y,y+1]、[z,z+1]。</td></tr>
<tr><td>voxelStates</td><td>与 voxels 中的方块逐个对应：<code>blockId = state &gt;&gt; 4</code>，<code>metadata = state &amp; 15</code>，用于台阶、方向等形状。</td></tr>
<tr><td>chunks</td><td>简化地表摘要 <code>{x,z,step:2,heights,blocks}</code>。每个数组 64 项，按 Z 行、X 列遍历 8×8 样本。</td></tr>
<tr><td>nearest / chunkCount</td><td>最近最多 6 个热区块坐标及热区块总数。</td></tr></table></div>
<p>浏览器只接收附近 3×3 区块内水平约 26 格、脚下 18 格至上方 22 格的暴露体素，最多 12000 个。原始邻近区块保留于服务端，HTTP 输出不会发送完整游戏世界。地形未变化且玩家仍在同一整数格时复用几何结果，位置字段继续更新。</p>
<p>服务端工作集为附近 5×5、最多 25 个解码区块；其余已经收到的区块压缩保存，直到服务器明确卸载。冷缓存上限 <strong>32 MiB</strong> 或 <strong>4356 个区块</strong>，达到任一上限会报错并断开当前连接，不会静默删除后续行进需要的地形。32 MiB 仅指压缩数据，还存在热区、帧处理和解压临时内存。</p>
<p>冷热缓存均为内存状态，重新连接、换维度或对象重启时重新获取。配置、期望运行状态和最近事件持久化，TCP 连接本身不持久化。</p>
<h2 id="limits">实现范围与验证</h2>
<p class="note">当前只实现 Java 1.8.9 离线模式。在线模式加密登录、基岩版和其他协议版本不支持。物理与形状是原版的子集，复杂方块、实体、效果和完整游戏交互尚未覆盖，不能保证通过所有服务器反作弊检查。</p>
<p>机器人处理 KeepAlive、断线恢复、死亡后请求复活和服务器位置校正。恢复仍受目标服务器与 Cloudflare 生命周期影响，不保证长连接永不中断。当前未实现按 IP 的登录和 API 请求速率配额。</p>
<p>本地 Three.js 资源由 <code>npm run build</code> 复制到 <code>public/vendor</code>；<code>npm run dev</code> 会构建后启动 <code>http://localhost:8796/</code>。开发环境在未提交的 <code>.dev.vars</code> 中配置管理员密码。</p>
<p>本轮验证包含 96 项以上自动化检查及本地真实 workerd + TCP 模拟服务器测试，覆盖压缩地形、心跳和落地移动。它不是公网 Minecraft 服务器或长期生产运行验收；测试数量以当前 <code>npm test</code> 输出为准。</p>
<footer>同源 Three.js · 轻量世界快照 · <a href="/">返回控制台</a></footer>
</main></body></html>`;
