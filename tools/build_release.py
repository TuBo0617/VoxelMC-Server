#!/usr/bin/env python3
"""Build VoxelMC Dedicated Server Core 0.3beta-dev platform packages."""
import os, zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "dist")
VERSION = "0.3beta-dev"

COMMON = [
    "bin/voxel-server.js",
    "src/protocol.mjs",
    "src/world.mjs",
    "src/inventory.mjs",
    "src/persistence.mjs",
    "src/entities.mjs",
    "src/gateway.mjs",
    "src/modloader.mjs",
    "src/core.mjs",
    "mods/example/manifest.json",
    "mods/example/index.mjs",
    "package.json",
    "README.md",
    "README-gateway.md",
    "LICENSE",
    "voxel-server.example.json",
    "launchers/start-windows.bat",
    "launchers/start-linux.sh",
    "launchers/start-macos.command",
]
PLATFORMS = {"windows": "start.bat", "linux": "start.sh", "macos": "start.command"}

def main():
    os.makedirs(OUT, exist_ok=True)
    for plat, launcher in PLATFORMS.items():
        name = f"VoxelMC-Server-{VERSION}-{plat}.zip"
        path = os.path.join(OUT, name)
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
            for rel in COMMON:
                src = os.path.join(ROOT, rel)
                if not os.path.isfile(src):
                    raise SystemExit("missing " + rel)
                z.write(src, rel)
            z.write(os.path.join(ROOT, launcher), launcher)
            for d in ("mods/", "plugins/", "resourcepacks/", "world/", "logs/"):
                z.writestr(d, "")
            z.writestr("START_HERE.txt", f"""VoxelMC Dedicated Server Core {VERSION} ({plat})

这是自研 Java 协议服务端核心，不需要 Java，也不需要 server.jar。
需要 Node.js 18+。

启动：
  Windows: double-click {launcher}
  Linux/macOS: chmod +x {launcher} && ./{launcher}

连接：
  Connect with Minecraft Java 1.8.9 to YOUR_IP:25565.
  1.20.x / 26.x clients are not supported yet.

命令：
  node bin/voxel-server.js help
  node bin/voxel-server.js start --port 25565
  node bin/voxel-server.js mod list
  node bin/voxel-server.js resourcepack list
""")
        print(name, os.path.getsize(path))

if __name__ == "__main__":
    main()
