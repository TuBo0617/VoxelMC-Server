# VoxelMC Dedicated Server Core · 0.3beta-dev

这是 **VoxelMC 自研 Java 服务端内核 MVP**，不是“官方 server.jar 启动器”。  
它不下载、不启动官方服务端；核心协议、世界、登录、聊天、命令、区块发送、模组加载、资源包发送都由本仓库代码实现。

> 当前版本：`0.3beta-dev`  
> 当前协议：`47`（Minecraft Java 1.8.9）  
> 目标：逐步实现 VoxelMC 专属服务端核心，最终覆盖尽可能多的原版功能。  
> 现实边界：MVP 尚不等价于完整原版服务端，红石、完整生物 AI、维度、NBT 存档、完整物品/方块交互、正版会话验证等仍需后续迭代。

## 为什么重做

`0.1beta` 是官方 `server.jar` 启动器，不符合“专属服务端核心”的要求。  
`0.2beta-dev` 起改为自研核心，`0.3beta-dev` 加入了世界层与网页网关：

- 自己监听 Java TCP 端口
- 自己处理 VarInt 分包、握手、状态页、登录、Play 状态
- 自己生成区块并发送 Chunk Data
- 自己处理聊天、命令、玩家位置、时间、资源包提示
- 自己加载 VMC 风格模组

## 快速开始

需要 Node.js 18+。不需要 Java，也不需要 server.jar。

```bash
node bin/voxel-server.js start --port 25565 --motd "VoxelMC Core MVP"
```

然后用 **Minecraft Java 1.8.9** 客户端连接：

```text
服务器地址：你的IP:25565
```

> 当前仅支持协议 47 / MC 1.8.9。1.20.x / 26.x 客户端会收到“不支持的协议版本”提示。

## 已实现

### 网络 / 协议
- Java 服务器 TCP 监听
- VarInt 包长解析与封包
- Handshake / Status ping / Login / Play 状态
- 离线 UUID 生成
- Login Success / Join Game / Spawn Position / Player Position & Look
- KeepAlive 包解析
- 断开连接包

### 世界
- 自研扁平世界生成器
- 石头、泥土、草方块、基岩、煤矿、铁矿、树
- 全区块编码发送（protocol 47）
- `/spawn`、`/time`、跨区块自动发送新区块

### 方块交互 / 基础物品栏
- 解析 Play 包：Player Block Placement（0x08）、Use Item / 切换手中物品（0x09）、Player Digging（0x0A）
- 服务端校验（目标方块必须是空气、距离限制、Y 范围）并更新世界
- 广播 Block Change（0x23），所有在线玩家即时看到方块变化
- 登录时通过 Window Items（0x30）+ Held Item Change（0x09）同步 36 格物品栏 / 9 格热栏
- 初始热栏自带石头、泥土、草方块、原木、沙子各一组
- 挖掘掉落基础物品（石头→圆石、草方块→泥土、煤矿→煤、钻石矿→钻石等），通过 Set Slot（0x2F）同步
- `/give <itemId|名称> [数量]` 现在真实写入物品栏并同步（不再只是模拟提示）
- 模组 API 新增 `api.giveItem(player, id, count)`

> 简化边界：不支持完整原版容器/合成/附魔，物品栏仅做基础同步；含 NBT 的物品栏位不解析。

### 聊天 / 命令
- 玩家聊天广播
- 内置命令：
  - `/help`
  - `/list`
  - `/seed`
  - `/spawn`
  - `/time day|night|<tick>`
  - `/give <itemId|名称> [数量]`
  - `/say <text>`
  - `/voxel`
- 控制台命令：`stop`、`list`、`say <text>`、`time <tick>`

### VMC 风格模组加载

模组目录参考客户端 VMC：

```text
mods/
  example/
    manifest.json
    index.mjs
```

`manifest.json`：

```json
{
  "id": "my-mod",
  "name": "My Mod",
  "version": "0.1.0",
  "entry": "index.mjs",
  "enabled": true
}
```

`index.mjs`：

```js
export default {
  id: 'my-mod',
  onLoad(api) {},
  onEnable(api) {
    api.registerCommand('hello', '示例命令', (_api, player, args) => {
      api.sendChat(player, '§bHello ' + player.name);
    });
  },
  onTick(api, dt) {},
  onChat(api, player, text) {},
  onCommand(api, player, cmd, args) {},
  onPlayerJoin(api, player) {},
  onPlayerLeave(api, player) {}
};
```

API 提供：
- `api.log(level, msg)`
- `api.broadcast(text)`
- `api.sendChat(player, text)`
- `api.players()`
- `api.getBlock(x,y,z)`
- `api.setBlock(x,y,z,id,meta)`
- `api.world`
- `api.server`
- `api.registerCommand(name, desc, fn)`

### 资源包

```bash
node bin/voxel-server.js resourcepack add ./pack.zip --url http://你的IP:8080/pack.zip --require
```

启动时会向客户端发送 Resource Pack Send 包。资源包状态会在服务端日志记录。

## 常用命令

```bash
node bin/voxel-server.js version
node bin/voxel-server.js init
node bin/voxel-server.js start --port 25565 --max-players 20
node bin/voxel-server.js set motd=我的VoxelMC服务器
node bin/voxel-server.js config get
node bin/voxel-server.js config set maxPlayers=30
node bin/voxel-server.js mod list
node bin/voxel-server.js resourcepack list
```

## 验证

```bash
# 内置协议客户端：启动服务端、登录、放置/挖掘方块、校验世界状态与广播包
node tools/test_blocks.mjs

# 旧版最小 smoke（需先在 25566 端口启动服务）
node bin/voxel-server.js start --port 25566 &
node tools/test_core.mjs 25566
```

## 0.3beta-dev 新增

- 种子化地形、JSON 世界存档（方块修改 / 玩家位置 / 时间 / 实体），自动保存与备份恢复
- 实体 API：确定生成、简单 AI / 碰撞 / 重力、封包助手；核心已接入并广播实体包
- 方块破坏 / 放置与基础物品栏：协议 47 Block Change / Window Items / Set Slot；`/give` 会真实写入物品栏
- 修复登录状态未切到 Play 导致所有交互包被忽略的问题
- VoxelMC 网页客户端 WebSocket 网关 MVP：`npm run gateway` 或 `node src/gateway.mjs --port 8080`

## 0.3beta-dev 的能力边界

这是自研内核 MVP，不是完整原版服务端。当前明确**不支持**：

- Minecraft 1.20.x / 1.21.x / 26.x 协议（当前只支持 1.8.9 / protocol 47）
- 正版 / Mojang / Microsoft 会话验证
- 加密连接
- 完整 NBT 存档读写
- 完整方块交互（红石、方块实体、容器方块仍未实现；基础放置/破坏已可用）
- 红石系统
- 完整生物 AI
- 维度 / 地狱 / 末地
- 完整物品栏与容器（基础 36 格同步已可用，容器/合成/附魔未实现）
- 完整命令体系
- 完整资源包强制策略（当前只发送资源包提示）
- VoxelMC 网页客户端 WebSocket 网关

## 路线图

### 0.2beta
- 自研协议 47 核心
- 扁平世界
- 聊天与基础命令
- VMC 风格模组系统
- 资源包提示

### 0.3beta
- 方块放置 / 破坏（基础版已实现）
- 物品栏同步（基础版已实现）
- 基础实体
- 基础存档

### 0.4beta
- 红石基础
- 生物 AI
- 维度

### 0.5beta
- WebSocket 网关
- VoxelMC 网页客户端接入

### 1.0
- 更高版本协议
- 完整原版功能等价目标

## 许可证

MIT。项目不包含 Minecraft 原版代码、贴图或 Mojang 服务端。  
Minecraft 是 Mojang / Microsoft 的商标。

---

## 世界层：种子化地形 / JSON 存档 / 实体 API（供 core 接入）

本分支新增三个独立模块，`src/core.mjs`、`src/protocol.mjs` 不需要为它们改动协议实现：

| 文件 | 职责 |
| --- | --- |
| `src/world.mjs` | 种子化确定性地形、区块编码、`World.snapshot()` / `World.restore()` |
| `src/persistence.mjs` | `world/world.json` 轻量 JSON 存档（含 `.bak` 备份、原子落盘） |
| `src/entities.mjs` | 实体模型、生成/移动/简单 AI、快照恢复、可选协议 47 封包助手 |

验证脚本：`node tools/test_world.mjs`（7 项，全部通过覆盖地形确定性、存档往返、损坏回退、实体 AI/事件与封包布局）。

### 1. 种子化地形（确定性）

```js
import { World, BLOCK, terrainHeight, hash2D } from './src/world.mjs';

const world = new World({
  seed: 'voxelmc',                 // 字符串或数字，决定地形/矿石/树木
  ground: 64, sea: 63,
  terrain: { amplitude: 3, scale: 24, octaves: 2, treeChance: 96 }
});
world.surfaceY(0, 0);              // 随种子变化，但同种子永远一致
world.setBlock(3, 70, 4, BLOCK.STONE); // 方块修改进入 edits，随存档保存
```

- 地形使用 FNV-1a 种子 + 整数哈希平滑噪声，不依赖 `Math.random()` 或时钟。
- 相同 `seed + ground + sea + terrain` 配置，跨进程生成完全相同的区块；不同种子产生不同地形。
- 海水、沙滩、矿石、树木同样由 `hash2D(seed, x, z, salt)` 决定。
- `world.setSeed(seed)` 会清空已生成区块并按新种子重新生成；默认保留玩家方块修改（传 `{ keepEdits: false }` 可一并清除）。
- 原扁平世界的公开 API（`BLOCK`、`Chunk`、`chunk.packet()`、`World.getBlock/setBlock/surfaceY`）全部保持兼容。

### 2. JSON 存档（简单可靠）

存档路径默认是 `<root>/world/world.json`，内容示例：

```json
{
  "version": 1,
  "seed": "voxelmc",
  "ground": 64,
  "sea": 63,
  "terrain": { "amplitude": 3, "scale": 24, "octaves": 2, "treeChance": 96 },
  "time": 12345,
  "edits": [[3, 70, 4, 1, 0]],
  "players": [{ "name": "Steve", "uuid": "...", "x": 0.5, "y": 66, "z": 0.5, "yaw": 0, "pitch": 0, "onGround": true }],
  "entities": { "version": 1, "seed": "voxelmc", "rngState": 123, "nextId": 5, "ticks": 0, "entities": [] }
}
```

- 只存种子、地形配置、时间、方块修改、玩家位置、实体；地形在读取时按种子重新生成，文件很小。
- 写入先写 `world.json.tmp` 并 `fsync`，再把旧档轮转为 `world.json.bak`，最后重命名；主档损坏时自动回退到 `.bak`。
- `WorldPersistence` 不会抛“文件不存在”错误：`load()` 返回 `null` 表示新世界。
- 这不是 NBT 存档，也不保存完整区块/物品栏；该能力仍属后续迭代。

底层 API：

```js
import { WorldPersistence } from './src/persistence.mjs';

const store = new WorldPersistence({ dir: path.join(root, 'world'), file: 'world.json', log });
const saved = store.load();                                  // null = 首次启动
store.saveWorld(world, { time, players, entityManager });     // 保存
store.restoreWorld(world, saved, { entityManager });          // 读取 -> { players, time }
```

### 3. 实体模型与 API

```js
import { EntityManager, ENTITY_TYPES, hostileWanderAI,
         spawnMobPacket, destroyEntitiesPacket, entityTeleportPacket } from './src/entities.mjs';

const entities = new EntityManager({ world, seed: world.seed, log });
entities.spawn('PIG', 4.5, null, 5.5);     // y = null -> 自动落在地表上
entities.spawnDefault(8, 6);               // 按种子确定性生成初始动物
entities.registerAI('ZOMBIE', hostileWanderAI);
entities.setAI(entity, myAiFunction);       // 单个实体覆盖 AI
entities.on('spawn',  (e, mgr) => {});      // core 可在此广播 Spawn Mob
entities.on('despawn',(e, mgr) => {});
entities.on('move',   (e, mgr) => {});
entities.update(0.05, { players: [...server.players.values()] }); // core tick 中调用
entities.snapshot(); entities.restore(data);
```

- 内置占位类型：`PIG / SHEEP / COW / CHICKEN`（被动）与 `ZOMBIE / SKELETON / SPIDER / CREEPER`（敌对，12 格内追踪最近玩家）。
- AI 签名：`fn(entity, manager, dtSeconds, context)`；注册即覆盖默认行为，方便后续接行为树。
- 实体移动带简单的逐轴方块碰撞 + 重力；实体管理器自身**不发包**，通过事件通知 core。
- 可选封包助手（协议 47）：`spawnMobPacket(e)` → 0x0F，`destroyEntitiesPacket(ids)` → 0x13，`entityTeleportPacket(e)` → 0x18。
- RNG（mulberry32）状态随实体快照保存，恢复后生成序列保持一致。

### 4. core 接入点（由 core 负责人修改 `src/core.mjs`，本模块未改动它）

1. **导入与构造**（`VoxelServer.constructor`）：

```js
import path from 'node:path';
import { World } from './world.mjs';
import { WorldPersistence } from './persistence.mjs';
import { EntityManager } from './entities.mjs';

// 注意：bin/voxel-server.js 已把 opts.seed / opts.ground 传进来，core 应显式交给 World
this.world = new World({ ...opts.world, seed: opts.seed, ground: opts.ground });
this.entities = new EntityManager({ world: this.world, seed: this.world.seed, log: (l, m) => this.log(l, m) });
this.persistence = new WorldPersistence({ dir: path.join(this.root, 'world'), file: 'world.json', log: (l, m) => this.log(l, m) });

const saved = this.persistence.load();
if (saved) {
  const r = this.persistence.restoreWorld(this.world, saved, { entityManager: this.entities });
  this.time = Number.isFinite(r.time) ? r.time : 1000;
  this.savedPlayers = r.players || [];
} else {
  this.time = 1000;
  this.entities.spawnDefault(8, 6);
}
```

2. **玩家上线恢复位置**（`onLogin` 创建 `p` 时）：按名字从 `this.savedPlayers` 查找，命中则用存档的 `x/y/z/yaw/pitch`，否则沿用出生点。

3. **每 tick**（`tick()`，50 ms）：`this.world.time = this.time; this.entities.update(0.05, { players: [...this.players.values()] });`；可每 400 tick 自动保存一次（约 20 秒）。

4. **停止时**（`stop()`）：先 `this.persistence.saveWorld(this.world, { time: this.time, players: [...this.players.values()], entityManager: this.entities })`，再关闭监听。`serializePlayer` 只取安全字段，不会把 socket 写进 JSON。

5. **实体广播（可选）**：在 `entities.on('spawn'/'despawn'/'move')` 中把 `spawnMobPacket / destroyEntitiesPacket / entityTeleportPacket` 写给 `this.clients` 中的 socket（`move` 建议节流）。

未解决/边界：实体尚未与客户端物品、伤害、生物群系、区块卸载联动；存档不含物品栏（由 inventory 模块负责）；协议封包助手未接入 core，需 core 负责人按上述接入点启用。
