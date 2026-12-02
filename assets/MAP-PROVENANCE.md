# 地图与导航指纹

本地成品取自 Steam 提供的 Counter-Strike 2 游戏内容。主地图包、独立 3D 天空盒、公共材质、模型和编译光照共同组成浏览器场景。公共 depot 为 `2347770`，manifest 为 `1194238290806285559`，对应的应用构建为 `27045800`。[Counter-Strike 2](https://www.counter-strike.net/cs2) · [Steam 资源读取工具](https://github.com/SteamRE/DepotDownloader)

| 原版资源 | 字节数 | SHA-256 |
| --- | ---: | --- |
| maps/de_dust2.vpk | 262,476,433 | 51d6bb432b6553bfae6c38219a527c5de2464a2b107080f2b8be7d8427ebb885 |
| maps/prefabs/de_dust2/de_dust2_skybox.vpk | 4,771,894 | 751b648d2fa42292f3d133e3c491311fde5c639d79b188229f10c37e8ed3d496 |
| 主包内的 maps/de_dust2.nav | 481,872 | 64bbc202edae8a92d432368e86948bbee3af9c56555e190dda251d28c64e1ea7 |

浏览器的玩家碰撞体与地图包内的 `maps/de_dust2/world_physics.vmdl_c` 做碰撞检测。该文件的 SHA-256 为 `d31ef6c5ae4c60d1b2d242ecb9e938b7bad5ab72015c6523109f697f2c6abd41`。导出脚本读取 PHYS 块，保留普通实体、允许子弹穿过的实体与 playerclip 层，排除明确忽略玩家的几何。可运行 `python3 scripts/export-valve-map.py --part collision` 重建。

紧凑挂载目录中的共享资源均经过源 VPK 的 CRC 校验。主图导出 3,599 个网格、713 种材质和 559 张纹理，3D 天空盒导出 158 个网格、72 种材质和 92 张纹理。光照 UV 逐图元核对后随模型导出。离线文件的字节数、SHA-256 和分片清单位于 `data/manifest.js`。[VRF 地图导出文档](https://s2v.app/ValveResourceFormat/guides/exporting-maps.html)

导航提取采用 AWPy。2026 年 11 月 24 日社区数据包中的 Dust II NAV 与上表所列的 Steam 主包内文件逐字节一致。街区俗称用于识别位置，实际地面高度与连通关系来自原图 NAV。[AWPy 数据版本](https://github.com/pnxenopoulos/awpy-data/releases/tag/2000950)

前期使用 CS2 Utility Lab 的裁剪几何进行坐标与落脚点交叉检查。最终 `data/` 中的主图与外围街区直接由上述 Steam 文件转换。[社区对照记录](https://github.com/sliuhaob/mirage-utility-lab/blob/776f381d4a6e1b606190cbc9ab7430e68a03572f/assets/dust2-native.json)
