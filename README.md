# VoxelMC Server Core · 0.1beta

跨平台（Windows / Linux / macOS）的 Minecraft Java 服务端核心启动器。  
**真正运行的是 Mojang 官方 `server.jar`**：因此原版服务端拥有的功能（生存/创造、红石、命令、世界生成、Boss、传送门、白名单/OP、RCON、Query、资源包要求等）全部由官方服务端提供。本程序负责：

- 首次启动自动从 Mojang 官方清单下载原版 `server.jar`
- 生成 `server.properties` / `eula.txt` / 目录结构
- 启动并转发控制台命令（`stop`、`op`、`whitelist` 等）
- 添加 / 列出 / 删除模组或插件
- 添加资源包并写入 `resource-pack`、`resource-pack-sha1`、`require-resource-pack`
- 可选的内置静态 HTTP 服务，用来给客户端提供资源包下载地址

> 0.1beta 是启动器核心，不含修改版服务端实现；需要 Node.js 18+ 与 Java（26.4.x 需要 Java 25+；旧版服务端可用 Java 17+）。  
> 原版服务端本身不加载模组：要加载模组，请把 `loader` 设为 `fabric` / `forge` / `paper`，并自备对应的服务端 jar（放到 `server.jar`）。本程序会照常启动它。

## 快速开始

### 发行包（推荐）

下载与你系统对应的发行包并解压：

- `VoxelMC-Server-0.1beta-windows.zip` → 双击 `start.bat`
- `VoxelMC-Server-0.1beta-linux.zip` → `chmod +x start.sh && ./start.sh`
- `VoxelMC-Server-0.1beta-macos.zip` → 双击 `start.command`（或 `./start.command`）

第一次启动会：

1. 检查 `eula.txt`；没有同意时提示输入 `yes`（也可以直接带 `--accept-eula`）
2. 没有 `server.jar` 时，从 Mojang 官方版本清单下载当前 release
3. 启动官方服务端，控制台会输出端口、版本等信息

也可以手动指定版本与内存：

```bash
node bin/voxel-server.js start --accept-eula --memory 4G --mc-version latest
```

## 添加自定义模组 / 插件

```bash
# Fabric / Forge 模组（放到 mods/）
node bin/voxel-server.js mod add ./my-mod.jar
node bin/voxel-server.js mod list

# Paper 插件（loader=paper 时放到 plugins/）
node bin/voxel-server.js config set loader=paper
# 把 Paper 服务端 jar 放到 server.jar，然后：
node bin/voxel-server.js mod add ./my-plugin.jar
```

> 原版 `loader=vanilla` 不会加载 `mods/` 里的内容；启动器会给出提示。

## 添加资源包

```bash
# 1) 启动内置 HTTP 服务（可选，用于给局域网 / 公网客户端提供下载地址）
node bin/voxel-server.js start --accept-eula --http-port 8080

# 2) 另一个终端添加资源包并写入 URL + sha1 + 强制加载
node bin/voxel-server.js resourcepack add ./packs/my-pack.zip \
  --url http://192.168.1.10:8080/resourcepacks/my-pack.zip --require
```

也可以手动改 `server.properties`：

```properties
resource-pack=https://example.com/my-pack.zip
resource-pack-sha1=<zip 的 sha1>
require-resource-pack=true
```

`resourcepack list` 会列出 `resourcepacks/` 里的文件和对应 sha1；`resourcepack clear` 清空配置。

## 常用命令

```bash
node bin/voxel-server.js init
node bin/voxel-server.js start --accept-eula
node bin/voxel-server.js status
node bin/voxel-server.js set motd=我的服务器
node bin/voxel-server.js set server-port=25565
node bin/voxel-server.js config get
node bin/voxel-server.js version
node bin/voxel-server.js help
```

## 目录结构

```
bin/voxel-server.js     核心 CLI
launchers/              三平台启动脚本（发行包中放在根目录）
mods/                   Fabric / Forge 模组
plugins/                Paper 插件
resourcepacks/          资源包 zip
world/                  世界存档（官方服务端生成）
logs/                   日志
server.properties       官方服务端配置
eula.txt                Minecraft EULA 同意记录
voxel-server.json       启动器配置（内存、版本、loader、java 路径）
```

## 0.1beta 的边界（请务必阅读）

- **原版功能**：通过运行官方 `server.jar` 获得；不是重新实现一套服务端。首次下载需要联网；离线环境请手动把官方 `server.jar` 放到根目录。
- **模组/插件**：启动器只负责放置文件与启动；能否加载取决于你使用的 Fabric / Forge / Paper 服务端 jar。0.1beta 不内置这些加载器。
- **资源包**：启动器写入官方配置并提供可选静态文件服务；客户端能否下载取决于 URL 是否可达。`require-resource-pack=true` 时官方服务端会要求客户端接受。
- **Java 版网页客户端连接**：VoxelMC 网页客户端（`VoxelMC` 仓库）的「服务器」列表已支持填写 Java 原生服地址与 Java 网关地址，但**浏览器不能直接开 TCP 连 Java 服务端**。0.1beta 的 VoxelMC-Server 是官方服务端启动器，**不是 WebSocket ↔ Minecraft Java 协议的完整转发网关**；Hypixel 这类正版验证服还需要官方账号与完整协议转发，当前未包含。
- **账号**：官方 `server.jar` 的 `online-mode=true` 只接受正版验证；`online-mode=false` 可离线进入。第三方账号（LittleSkin 等）需要相应认证网关，原版服务端不原生支持。
- **Java 版本**：Minecraft 26.4.x 官方服务端需要 **Java 25+**（启动器会检查并给出明确提示）；旧版（如 1.20.4）可用 Java 17+。具体版本要求以官方服务端为准。
- **EULA**：启动官方服务端代表你同意 [Minecraft EULA](https://aka.ms/MinecraftEULA)。本项目不绕过 EULA。

## 许可证

启动器代码 MIT；Minecraft 服务端与相关资源版权归 Mojang / Microsoft 所有，本项目不分发 `server.jar`。
