<a href="https://linux.do"><img src="https://img.shields.io/badge/LINUX%20DO-%E7%A4%BE%E5%8C%BA-FFB003?style=flat-square" alt="LINUX DO 社区" /></a>
# Minecraft Workers Bot

![Minecraft Workers Bot 仓库封面：体素世界、机器人与边缘网络](assets/minecraft-bot-console-cover.webp)

运行在 Cloudflare Workers 和 Durable Objects 上的 Minecraft Java 1.8.9 离线机器人，提供中文管理控制台、服务器配置、状态监控、聊天和简化第一人称画面。

> 上图是 AI 生成的项目主题插画，不是控制台截图。实际画面使用轻量 Three.js WebGL 体素渲染。

Three.js 0.180.0 随应用部署到同源 `/vendor/`，无需在浏览器访问第三方 CDN。画面使用 WebGL 2、纯色方块和简化光照；附近区块按块状态生成形状，支持鼠标锁定、全屏与触屏操作。

[控制台](https://minecraft-connectivity-probe.ooyyh.workers.dev/) · [API 文档](https://minecraft-connectivity-probe.ooyyh.workers.dev/docs)

## 功能

- 在页面配置服务器域名/IP 和端口，测试连接并保存；运行中的机器人在切换地址后重连。
- Durable Object 持久化服务器配置和运行状态，处理 KeepAlive、断线重连和死亡复活。
- 显示连接状态、生命、饥饿、游戏坐标、区块和数据包计数，支持事件筛选、导出。
- 提供附近区块的第一人称画面、鼠标锁定、全屏、FOV/灵敏度设置和触屏操作。
- 按 50 ms 游戏步长处理移动、跳跃、重力和部分方块碰撞，响应服务器传送与自身速度包。
- 支持发送聊天及 `/` 开头的服务器命令。
- 管理接口支持 HttpOnly Cookie 和 HTTP Basic 认证。

## 部署

需要 Node.js 22+、npm 和可使用 Workers / Durable Objects 的 Cloudflare 账号。

```bash
git clone https://github.com/ooyyh/minecraft-workers.git
cd minecraft-workers
npm ci
npx wrangler login
```

按需修改 `wrangler.jsonc` 中的 Worker 名称。通过交互输入设置管理员密码，推荐独立的随机强密码（例如至少 20 字符）；运行时兼容已有非空短密码，不会因长度建议让旧配置失效：

```bash
npx wrangler secret put ADMIN_PASSWORD
npm run check
npm test
npm run deploy
```

打开部署后输出的 URL，以 `admin` 和自己设置的密码登录。在“服务器连接”面板中填写地址和端口，测试并保存，然后设置游戏用户名、启动机器人。默认服务器为 `play.simpfun.cn:32101`，可在控制台修改。

## 控制

点击游戏画面获取焦点并锁定鼠标，`Esc` 释放；`W/A/S/D` 移动，空格跳跃，`Shift` 潜行，`Ctrl` 疾跑。滚轮或设置面板调整视野，全屏按钮放大画面。触屏拖动画面转向，屏幕按钮移动和跳跃。

浏览器在持续按键时约每 100 ms 续发控制状态；750 ms 未收到控制时，机器人清除持有的按键。失焦、隐藏页面或退出画面会尝试立即发送释放操作。清除输入后仍按物理惯性/重力运动，不是瞬间冻结位置。服务器传送后，客户端使用 `positionSequence` 丢弃过时的控制朝向。

## 本地开发与验证

在本地 `.dev.vars` 配置非空 `ADMIN_PASSWORD`，不要提交该文件。`npm run dev` 会先构建同源 Three.js 资源，再启动端口 8796：

```bash
npm ci
npm run build
npm run dev
```

打开 `http://localhost:8796/`。开发和部署脚本均自动执行资源构建；直接调用 Wrangler 前应先运行 `npm run build`。

```bash
npm run check
npm test
```

本轮已验证 96 项以上自动化检查，覆盖协议、区块、物理、认证、控制台竞态及渲染。测试还会启动本地 TCP Minecraft 协议模拟服务器和真实 workerd Durable Object，验证压缩登录、地形、KeepAlive、移动与落地；这不是连接公网 Minecraft 服务器的验收，也不证明特殊方块或长时间运行已完整兼容。具体测试数量以当前输出为准。

## API

除登录外，下面的管理接口都需要认证。浏览器使用有效期 12 小时的 HttpOnly Cookie，脚本可使用 HTTP Basic。带参数请求使用 JSON 对象，按 UTF-8 字节流最多读取 1024 字节；超限返回 `413`，无效参数返回 `400`，未认证返回 `401`。非 GET 管理请求检查浏览器 Origin。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | `/api/login` | 使用管理员账号和密码登录 |
| POST | `/api/logout` | 退出登录 |
| GET / POST | `/api/config` | 读取/保存 `{ "hostname": "play.example.com", "port": 25565 }` |
| GET | `/api/server` | 查询已保存的服务器 |
| POST | `/api/server/probe` | 测试指定地址，不保存配置 |
| GET | `/api/bot` | 状态、坐标、事件和当前服务器 |
| POST | `/api/bot/start` | 启动，`{ "username": "CodexBot" }`；`{}` 使用默认名，无效或空请求体返回 400 |
| POST | `/api/bot/stop` | 停止 |
| POST | `/api/bot/chat` | 发送消息/命令，`{ "message": "/list" }`；最多 100 UTF-8 字节 |
| POST | `/api/bot/control` | 移动与视角控制 |
| GET | `/api/world` | 获取附近区块与体素数据 |

以下命令让 curl 交互询问密码：

```bash
curl --user admin https://YOUR-WORKER.workers.dev/api/bot
```

`/api/bot` 含 `health`、`food`、`positionSequence`、`chunkCount`（热缓存）、`cachedChunkCount`（全部缓存）和 `coldCacheBytes`。`/api/world` 的 `voxels` 每四项为 `[x,y,z,blockId]`，`voxelStates[i]` 为对应完整块状态，满足 `blockId = state >> 4`、`metadata = state & 15`。完整字段说明见部署站点的 `/docs` 页面。

聊天按字节而不是字符计数：中文通常每字 3 字节。登录、探测、控制等接口有输入长度和业务校验，但当前未实现按 IP 的登录或请求速率配额。

## 项目结构

```text
src/index.ts          HTTP 路由和服务器状态探测
src/bot.ts            Durable Object 连接、生命周期与冷热区块缓存
src/bot-physics.ts    Java 1.8.9 常见地形的移动和碰撞子集
src/bot-protocol.ts   Java 1.8.9 登录与数据包编解码
src/world.ts          区块解码和体素缓存
src/world-view.ts     Three.js WebGL 渲染与输入控制
src/page.ts           中文管理控制台
src/dashboard.ts      控制台操作、轮询与会话状态
src/target.ts         服务器默认配置和输入校验
src/auth.ts           管理员认证
src/request-body.ts   1 KiB 流式 JSON 请求体校验
src/docs.ts           在线 API 文档
scripts/build-assets.mjs  同源 Three.js 资源构建
tests/                单元、浏览器行为模拟与本地 workerd/TCP 测试
assets/               仓库封面图及生成说明
```

## 当前范围

当前客户端实现针对 Java 1.8.9（协议 47）的离线模式服务器。在线模式加密登录、基岩版和其他 Java 版本尚未实现。物理包含普通地形、台阶等部分方块，以及有限的水、梯子和魂沙行为；并非完整原版物理。实体交互、背包、挖掘放置及复杂形状/效果仍不完整，不能保证通过所有服务器的反作弊检查。

机器人保持附近 5×5、最多 25 个区块的解码热缓存。其他服务器已发送的区块压缩保留到卸载，冷缓存最多 32 MiB 或 4356 个区块，触及任一上限会明确报错并断开当前连接。该内存缓存会在重新连接、切换维度或 Durable Object 重启后重新获取，不写入持久存储。服务器可能忽略客户端视距，不能把未渲染区块直接丢弃。

浏览器只接收附近 3×3 区块内约 26 格水平半径、脚下 18 格至上方 22 格的可见体素，最多 12000 个。缓存限额之外还有帧缓冲、解压和渲染的临时内存开销；32 MiB 不是整个 Worker 的内存用量。

配置、期望运行状态及最近事件持久化；TCP 连接与游戏世界缓存不持久化。连接受 Cloudflare 出站 TCP 规则、Durable Object 生命周期和目标服务器策略影响，自动重连不保证会话永不中断。当前没有公网稳定性或完整游戏兼容性保证。

## 许可证

[Apache License 2.0](LICENSE)
