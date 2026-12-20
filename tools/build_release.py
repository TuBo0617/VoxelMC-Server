#!/usr/bin/env python3
"""Build the three 0.1beta platform packages for VoxelMC Server Core."""
import os, zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "dist")
VERSION = "0.1beta"

COMMON = [
    "bin/voxel-server.js",
    "package.json",
    "README.md",
    "LICENSE",
    "voxel-server.example.json",
    "launchers/start-windows.bat",
    "launchers/start-linux.sh",
    "launchers/start-macos.command",
]
PLATFORMS = {
    "windows": "start.bat",
    "linux": "start.sh",
    "macos": "start.command",
}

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
            z.writestr("使用说明.txt", f"""VoxelMC Server Core {VERSION}（{plat}）
1. 安装 Node.js 18+ 与 Java 25+（26.4.x 服务端需要 Java 25；旧版如 1.20.4 可用 Java 17+）。
2. 双击 {launcher}（Linux/macOS 可能需要 chmod +x）。
3. 第一次启动会提示同意 Minecraft EULA，并自动从 Mojang 官方清单下载原版 server.jar。
4. 模组 / 插件放到 mods/ 或 plugins/；资源包放到 resourcepacks/。
5. 详细命令见 README.md。
""")
        print(name, os.path.getsize(path))

if __name__ == "__main__":
    main()
