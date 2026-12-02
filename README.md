# Dust II · 炙热沙城

在浏览器里走进 Counter-Strike 2 的 Dust II。可以沿 A 大道上坡，穿过中门，助跑蹲跳上箱，也可以飞到上空，绕着整座街区观察。场景使用原生 JavaScript、Three.js 和 WebGL 2 绘制，玩家碰撞由 Rapier 处理。

![网页实渲的 Dust II 全图，街区以方形底座呈现](全图预览.webp)

第一人称可显示原版 AK-47、戴手套的双手和基于 Panorama 图标重建的 HUD。雷达和地点名随玩家更新，H 切换 HUD，全图和飞行模式自动收起武器与 HUD。生命、护甲、经济、弹药与比分显示自由练习的初始值。

## 运行

这个仓库提供查看器、角色控制器、资源导出工具和校验脚本。地图模型、纹理、光照和碰撞数据需要在本地准备。第一次构建需要安装依赖；构建完成后，双击 `index.html` 即可离线进入地图。与他人分享代码时，游戏数据保存在各自的电脑上。

- **从自己的 CS2 安装开始**　按照[本地构建指南](BUILD.md)导出地图并打包。
- **已经有本项目的本地成品和构建数据**　从同一版本复制以下四项，保留相对路径，再在克隆目录执行构建命令。

```text
data/
assets/nav-data.json
src/exhibit-section.json
src/valve-effect-masks.json
```

```sh
npm ci
npm run build
node scripts/check-nav.mjs
node scripts/check-player.mjs
```

## 操作

| 操作 | 效果 |
| --- | --- |
| 单击街面，移动鼠标 | 第一人称环顾。浏览器限制鼠标锁定时，按住左键拖动或用方向键转头 |
| WASD / Shift | 跑动、横移 / 按住慢走 |
| 空格 / Ctrl 或 C | 跳跃 / 按住蹲下。助跑起跳后按住蹲键可以收腿上箱 |
| F / Q、E | 切换飞行 / 在空中下降、上升 |
| 0 / Enter | 查看全图 / 回到第一人称 |
| 拖动、滚轮 | 在全图中旋转、缩放 |

触屏时长按左半屏再滑动可以持续移动，右手滑动转头。左手保持按住时，右侧轻点起跳，按住蹲下。

## 实现

- **移动**　物理模拟以 128 Hz 固定步长处理地面摩擦、空中加速、重力、踏阶和头顶净空。回归测试涵盖 A 区箱子、小道楼梯和上下重叠的通道。
- **光影**　渲染器读取原图的烘焙光照、太阳遮挡、探针、HDR 天空及调色表。曝光、反射和泛光由 WebGL 管线实现。[版本与渲染记录](资料与版本.md)
- **资料**　项目记录了源文件指纹、开发时使用的 Steam 构建，以及用于对齐视角的原版机位。[地图指纹](assets/MAP-PROVENANCE.md) · [场景设计](场景设计与提示词.md)

## 许可证

项目原创代码使用 MIT 许可证。第三方组件沿用各自的许可证。Counter-Strike 2、Dust II 及画面中的游戏素材归 Valve 或相关权利人所有。上图为本项目实渲截图，供展示渲染效果。[MIT 许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.txt) · [Steam 订户协议](https://store.steampowered.com/subscriber_agreement/)
