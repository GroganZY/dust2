# 从本地 CS2 数据构建

以下命令在仓库根目录运行，使用 POSIX shell。准备 Node.js 22 或更高版本、Python 3.12、uv、带 OpenEXR 和 Radiance 支持的 FFmpeg（含 ffprobe）、Source 2 Viewer CLI 21.2，以及支持 KTX2 纹理编码的原生 gltfpack。开发时使用的地图版本为 Steam 构建 27045800；原图更新后，固定资源指纹、光照 UV 与原版机位可能需要重新核对。[资源指纹](assets/MAP-PROVENANCE.md)

## 准备工具和路径

将 `CSGO_DIR` 指向自己的游戏安装中包含 `gameinfo.gi` 的 `game/csgo` 目录，将 `VRF` 和 `GLTFPACK` 指向对应可执行文件的绝对路径。中间文件和工具缓存在项目的 `.cache/` 中，建议在有足够剩余空间的磁盘上操作。

```sh
export CSGO_DIR="/path/to/Counter-Strike Global Offensive/game/csgo"
export VRF="/absolute/path/to/Source2Viewer-CLI"
export GLTFPACK="/absolute/path/to/gltfpack"
export OUT="$PWD/.cache/valve/converted"
mkdir -p "$OUT" .cache/tmp
export TMPDIR="$PWD/.cache/tmp"
export UV_CACHE_DIR="$PWD/.cache/uv"
export npm_config_cache="$PWD/.cache/npm"
npm ci
```

在不支持 npm 可执行文件链接的文件系统上，可用 `npm ci --no-bin-links`。导出使用上面指定的原生 gltfpack。[Source 2 Viewer](https://s2v.app/ValveResourceFormat/guides/command-line.html) · [gltfpack](https://github.com/zeux/meshoptimizer/tree/master/gltf)

## 导出街区、天空和玩家碰撞

```sh
python3 scripts/export-valve-map.py --game "$CSGO_DIR" --vrf "$VRF" --out "$OUT"
python3 scripts/export-valve-sky.py --csgo "$CSGO_DIR" --vrf "$VRF" --out "$OUT"
uv run scripts/export-surface-layers.py --csgo "$CSGO_DIR" --cli "$VRF" --converted "$OUT"
uv run --with pillow scripts/export-valve-effects.py --game "$CSGO_DIR" --vrf "$VRF" --out src/valve-effect-masks.json
```

若使用裁剪过的游戏资源目录，天空脚本还支持 `--vpost /path/to/de_dust2_prefab.vpost_c`，用于指定自己从对应游戏版本提取的调色文件。导航脚本会获取固定版本的 AWPy 社区资料并校验哈希。

```sh
uv run scripts/build-nav.py
uv run --python 3.12 --with numpy --with scipy --with shapely --with scikit-image --with fast-simplification --with embreex scripts/bake-exhibit-support.py
```

## 打包并验证

```sh
python3 scripts/pack-official.py --gltfpack "$GLTFPACK" \
  --map "$OUT/world/world.gltf" --light-uv "$OUT/world/world-light-uv.json" \
  --skybox "$OUT/sky/sky.gltf" --sky-light-uv "$OUT/sky/sky-light-uv.json" \
  --converted "$OUT"
npm run build
node scripts/check-official.mjs
node scripts/check-nav.mjs
node scripts/check-player.mjs
```

双击根目录的 `index.html`，将同目录的 `data/` 与它一起保留。导航和玩家测试可在仅具备 README 所列四项本地输入的情况下运行；源数据对齐检查还会读取导出阶段生成的中间文件。

## 构建第一人称双手、AK-47 和玩家 HUD

在地图打包完成后、执行 `npm run build` 前可运行以下命令。将 `CSGO_DIR` 指向包含完整游戏资源包的本地 CS2 安装。导出脚本读取该版本的 AK-47 高清模型、手臂、手套、持枪待机姿势、雷达图和 Panorama 图标。DMX 读取使用 Blender Source Tools 的 MIT 许可模块，下载位置在项目缓存内。

```sh
mkdir -p .cache/viewmodel
curl -fL https://raw.githubusercontent.com/Artfunkel/BlenderSourceTools/3d5fd9bf681547d86fa369715a0e8dd6013edcb7/io_scene_valvesource/datamodel.py -o .cache/viewmodel/datamodel.py
uv run --python 3.12 --with scipy --with pillow scripts/export-viewmodel.py \
  --game "$CSGO_DIR" --vrf "$VRF" --dmx-module .cache/viewmodel/datamodel.py
npm run build
```

三个生成文件 `data/player-view.js`、`data/player-view.json`、`data/player-hud.js` 随本地地图一起使用，版权归 Valve 或相关权利人。旧数据包也能使用已有的步行和地图浏览功能。[Blender Source Tools](https://github.com/Artfunkel/BlenderSourceTools) · [Source 2 Viewer CLI](https://s2v.app/ValveResourceFormat/guides/command-line.html)
