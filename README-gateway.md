# VoxelMC 网页客户端 WebSocket 网关（MVP）

这个网关让 OpusMC 网页客户端（`src/js/net.js` 里的 `NetClient`）直接连到**本仓库的自研核心**，无需 Java 服务端。它在进程内嵌一个 `VoxelServer`，把核心的协议 47 数据包 / 世界数据翻译成 NetClient 期望的 JSON 与二进制消息。

> 当前状态：**最小可用 MVP**。资源包（`pack`）、物品栏 / 容器（`win`/`pinv`/`click`）、实体 AI、攻击 / 放置等仍为 TODO（见文末）。

## 启动

需要 Node.js 22+（网关本体用 Node 18+ 也行；测试脚本用 Node 内置 `WebSocket`，需 22+）。无需安装任何 npm 依赖。

```bash
cd C:\Users\TuBo\Desktop\OpusMC-New\workspace\VoxelMC-Server-gateway
npm run gateway
# 或指定端口 / 主机：
node src/gateway.mjs --port 8080 --host 0.0.0.0
```

环境变量（命令行参数优先）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `GATEWAY_PORT` | `8080` | WebSocket 监听端口 |
| `GATEWAY_HOST` | `0.0.0.0` | 监听地址 |
| `SEED` | `voxelmc` | 世界种子（当前核心仅记录，不参与地形生成） |

启动后日志会打印 `VoxelMC 网页网关已启动：ws://0.0.0.0:8080`。

## 网页客户端连接

在 VoxelMC / OpusMC 网页客户端的联机界面，把中转 / 服务器地址填成：

```text
ws://<你的IP>:8080
```

`NetClient` 连接后自动发送 `hello`，网关按以下顺序响应：

1. `states`（方块状态表，索引 = 核心数字方块 id）
2. `biomes`（`plains`）
3. `login`（eid / dim=0 / minY=0 / mode=survival）
4. `pos`、`abilities`、`time`、`players`
5. 二进制区块帧（type=1，palette + 4096 索引 + 天空光 + 256 字节群系）
6. 欢迎聊天、核心广播、跨区块时的新区块

## 已实现的消息

**网关 → 客户端**：`states`、`biomes`、`login`、`pos`、`abilities`、`time`、`players`、`spawn`/`move`/`remove`（其他网页玩家）、`chat`、`block`（挖掘同步）、`unload`（暂未主动发送）、`kick`、`error`。

**客户端 → 网关**：`hello`、`chat`（含 `/` 命令，走核心 `VoxelServer.command`）、`tick`（位置 / 视角，触发跨区块发送）、`settings`（渲染距离，限制在 2–3 环）、`dig`（status=2 破坏方块并广播 `block`）。`tpok` 等回执被忽略。

核心的 `chat()` / `broadcast()` / `teleport()` / `sendChunks()` / `broadcastTime()` 全部可用：每个网页玩家在核心里注册为一个带“虚拟 socket”的玩家，核心写出的协议包被翻译成 NetClient 消息。`/help`、`/list`、`/seed`、`/spawn`、`/time`、`/say`、`/voxel` 等内置命令可直接用。

## 验证

```bash
node tools/test_gateway.mjs
```

脚本会启动一个临时端口上的网关，用 Node 内置 WebSocket 模拟 `NetClient`：

- 校验 101 握手；
- 校验收到 `states` / `biomes` / `login` / `pos` / `time` / `players` / `chat`；
- 解析二进制区块帧（type/cx/cz/5 个 section/256 字节群系/palette 含石头）；
- 发送聊天与 `/list` 命令，确认能收到核心回传；
- 发送 `tick` 位置，确认无 `error`；
- 关闭连接并检查清理。

输出 `GATEWAY SMOKE TEST OK` 即通过。核心协议测试仍可用 `node tools/test_core.mjs <port>`（需另起 `npm start`）。

## 已知限制 / 下一步

1. **未与完整网页客户端做端到端联调**：测试脚本按 `net.js` 的 `onMessage`/`onBinary` 字段逐项校验，但没有在浏览器里真正跑 `NetClient`（需要浏览器环境、成品资源包与渲染上下文）。下一步：把 `ws://host:8080` 填进客户端联机页，用浏览器开发者工具观察 `onMessage` 的 `t:` 序列和 `stateMap` 映射，必要时补 `states` 表缺失的方块名。
2. **资源包**：`hello.pack` 被忽略，不下发 `pack` 消息；TODO。
3. **物品栏与容器**：`win`/`wslot`/`pinv`/`click`/`held`/`creative` 等消息暂不处理，核心的 `/give` 仍是模拟提示；TODO（0.3beta 物品栏同步）。
4. **实体与交互**：`attack`/`swing`/`use`/`drop` 不生效；只广播其他网页玩家的位置。生物 / 掉落物 / 容器实体 TODO。
5. **渲染距离**：为避免首连发送 441 个区块，客户端 `rd` 被夹在 2–3；后续可做增量发送与队列。
6. **Java 客户端**：网关进程不启动 TCP 监听；如需 Java 1.8.9 客户端同时在线，另行运行 `npm start`（两个进程的 world/玩家状态不共享）。
7. **协议细节**：核心 `joinPlay()` 写入的 Join Game 包字段顺序与 MC 1.8.9 规范不一致（多了一个 `i32`）；网关没有按字节复用它，而是显式构造 `login`，因此未修改 `src/protocol.mjs` / `src/core.mjs`。该问题应在 Java 协议路径单独修复。
