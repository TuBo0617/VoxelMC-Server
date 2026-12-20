# VoxelMC Dedicated Server Core · 0.2beta-dev

这是 **VoxelMC 自研 Java 服务端内核 MVP**，不是“官方 server.jar 启动器”。  
它不下载、不启动官方服务端；核心协议、世界、登录、聊天、命令、区块发送、模组加载、资源包发送都由本仓库代码实现。

> 当前版本：`0.2beta-dev`  
> 当前协议：`47`（Minecraft Java 1.8.9）  
> 目标：逐步实现 VoxelMC 专属服务端核心，最终覆盖尽可能多的原版功能。  
> 现实边界：MVP 尚不等价于完整原版服务端，红石、完整生物 AI、维度、NBT 存档、完整物品/方块交互、正版会话验证等仍需后续迭代。

## 为什么重做

`0.1beta` 是官方 `server.jar` 启动器，不符合“专属服务端核心”的要求。  
`0.2beta-dev` 已改为自研核心：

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

### 聊天 / 命令
- 玩家聊天广播
- 内置命令：
  - `/help`
  - `/list`
  - `/seed`
  - `/spawn`
  - `/time day|night|<tick>`
  - `/give <item>`（MVP 模拟）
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

## 0.2beta-dev 的能力边界

这是自研内核 MVP，不是完整原版服务端。当前明确**不支持**：

- Minecraft 1.20.x / 1.21.x / 26.x 协议（当前只支持 1.8.9 / protocol 47）
- 正版 / Mojang / Microsoft 会话验证
- 加密连接
- 完整 NBT 存档读写
- 方块破坏 / 放置同步
- 红石系统
- 完整生物 AI
- 维度 / 地狱 / 末地
- 完整物品栏与容器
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
- 方块放置 / 破坏
- 物品栏同步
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
