# 校园 3D 可视化方案调研 + 试装 + A/B 对比

> 调研日期：2026-12-23。范围：`aed-net` 现有自建 Three.js 校园场景（169 栋 OSM 轮廓建筑、3 个高精度片区）对比 GitHub 开源方案。
> 结论先行：**自建 Three.js 保持默认**；**MapLibre GL JS（fill-extrusion + 离线卫星瓦片）作为展示级可选后端**（真实底图 + 真实轮廓/层高、生态活跃、BSD-3-Clause、可完全离线）；**OSMBuildings 仅作技术验证**（体块阴影好看、体积最小，但 2020 年后停更且 LICENSE 含 GPL v3 片段，不建议生产采用）。想把"细节"真正往上抬，瓶颈是 **OSM 数据缺层数/屋顶标签**，不是渲染器；下一步应做数据增强（OSM2World 预烘焙 glTF/3D Tiles 或采购倾斜摄影/3D Tiles），见 §7。

---

## 1. 调研结论：能力边界

关键前提（实测统计 `data/campus_qilu_changqing.geojson`）：

| 指标 | 数值 |
| --- | --- |
| 建筑面 | 169 栋（Polygon / MultiPolygon），道路 401 条，水面/绿地若干 |
| 带 `building:levels` | **1 / 169** |
| 带 `height` / `building:height` | **0 / 169** |
| 带 `roof:shape` | **0 / 169** |
| 内核推导层数 | 2–6 层，均值 3.49 层（按用途默认层数） |
| 内核层高 | 按用途默认 3.2–6.5 m（`readFloorHeightM`，有 height 时才反推） |

> 这意味着：**任何渲染器都只能拿到"真实轮廓 + 内核推导层高"**。换渲染器能带来真实卫星底图、光照/阴影、立面与屋顶表现，但**不会凭空增加真实建筑细节**。当前数据下，"真实屋顶"只有 OSM 标签存在时才可能；本校区样例为 0 条。

### 1.1 方案对比表

| 方案 | 类型 / 运行时 | 真实轮廓 | 真实层高 | 真实屋顶 | 卫星底图 | 许可 | 运行时包体积 | 离线可行性 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **MapLibre GL JS 6.23.1**（已试装） | WebGL 矢量/栅格地图引擎，`fill-extrusion` 挤出 GeoJSON/矢量瓦片 | ✅ 原始 OSM 轮廓 | ✅ 读 feature 的 height 属性（本接入用内核 `levels × floorHeightM`，单位米） | ⚠️ 不支持坡屋顶，只有平顶 + 垂直渐变明暗；真实屋顶纹理需叠加要素或换方案 | ✅ Raster source 可接任意 XYZ 卫星瓦片（本地预取） | **BSD-3-Clause** | 实测：JS 992.7 KB + worker 506.8 KB + CSS 71.2 KB ≈ **1.57 MB 原始 / 417 KB gzip** | ✅ 可完全离线（GeoJSON 源 + 本地 XYZ 瓦片）；✅ 支持 3D 倾斜/旋转、点击拾取 | **推荐作为展示级第二后端** |
| **Mapbox GL JS 3.37.1** | 同上，商业版 | ✅ | ✅ | ⚠️ 同 MapLibre（平顶挤出） | ✅ 仅 Mapbox 卫星服务 | **专有许可**（`SEE LICENSE IN LICENSE.txt`，v2+ 需 token 计费；v1.13.3 为 BSD-3） | 安装包 68.7 MB（unpacked） | ❌ 运行时依赖 Mapbox token/在线瓦片；自托管受限 | ❌ 不适合离线/零费用交付 |
| **OSMBuildings WebGL v4**（已试装，`@community-garden/osmbuildings` 4.1.1） | WebGL 建筑体块渲染器，自带阴影/环境光/窗带/坡屋顶三角化 | ✅ | ✅ `properties.height` / `levels`（米） | ⚠️ 支持 `roofShape`（gabled/hipped/mansard…）但本数据无屋顶标签；默认平顶 | ✅ `addMapTiles` 接 XYZ 瓦片（本地预取） | **有风险**：npm 写 MIT，但 `LICENSE.md` 为 BSD-2 + 第三方声明，其中 **"Code fragments from osmstreetview" 标注 GPL v3**；上游仓库 GitHub 识别为 NOASSERTION，最后更新 2020/2021 | 实测：UMD 151.8 KB（**42.2 KB gzip**）+ 适配层 6.4 KB | ✅ 传 GeoJSON 对象 + 本地瓦片即可离线 | ⚠️ **仅原型验证**，许可需法务复核；tilt 上限 45°，GL 管线较老（WebGL1 风格） |
| **OSMBuildings Classic 2.5D**（`kekscom/osmbuildings`） | Leaflet 插件，2.5D 体块 | ✅ | ✅ | ⚠️ 有限 | ✅ 依赖 Leaflet 底图 | **BSD-2-Clause** | npm `osmbuildings@0.2.0-b`（2017） | ⚠️ 默认连 `data.osmbuildings.org` 建筑瓦片服务；离线需自建瓦片服务 | ❌ 过时、与 Leaflet 绑定，不如 WebGL 版 |
| **Streets GL**（StrandedKitty/streets-gl，MIT） | TypeScript + WebGL2 自研 OSM 3D 渲染器，实时生成 Simple 3D Buildings 几何 | ✅ | ✅（读 OSM height/levels） | ✅ 按 Simple 3D Buildings 生成坡屋顶 | ⚠️ 底图需自备瓦片/风格 | **MIT** | 非 npm 即插即用；应用级工程，预计 >1 MB | ⚠️ 需自建 OSM 矢量瓦片管线（离线可行但工程量大） | 研究价值高、接入成本高；若未来做"高保真 OSM 3D"可再评估 |
| **OSM2World**（tordanik/OSM2World，MIT） | Java 17+ 桌面/CLI/JVM 库；OSM PBF → glTF/GLB/OBJ/**3D Tiles** | ✅ | ✅ | ✅ 支持 250+ OSM 标签与复杂屋顶，优于纯挤出 | ❌ 只出模型，底图需另配 | **MIT** | 非运行时；Java 工具链 + 生成模型（视范围而定） | ✅ 预处理离线；产物可由 `3d-tiles-renderer` 加载 | **做"真屋顶/细节"的最佳离线预烘焙路线**（需补 OSM 数据质量） |
| **3d-tiles-renderer**（NASA-AMMOS，Apache-2.0） | three.js/Babylon 的 3D Tiles 加载器（LOD 流式） | 取决于瓦片数据 | 取决于瓦片数据 | 取决于瓦片数据 | 取决于数据 | **Apache-2.0** | unpacked 4.05 MB（引入时约百 KB~数百 KB，按需打包） | ✅ 本地 3D Tiles 离线；官方 Cesium OSM Buildings 需在线 ion token | 适合接 OSM2World / 倾斜摄影 3D Tiles，不是"从 GeoJSON 出体块"的渲染器 |
| **three-globe** 2.45.7 | Three.js 球体数据可视化（arcs/polygons/heatmaps） | ⚠️ 球面尺度多边形 | ⚠️ 仅有 altitude 概念，无建筑层高/立面 | ❌ | ❌ | **MIT** | unpacked 26.2 MB | ✅ | ❌ 面向全球数据叙事，不适合 3 km 级校园建筑细节 |
| **three.js 自建/程序化建筑**（现状） | Three.js r180，自有 `CampusRealScene3D` + `ProceduralBuilding` | ✅ | ✅ 内核层高（当前 `VERTICAL_SCALE=1`） | ⚠️ 程序化窗带/屋顶，非真实影像 | ❌（可加投影贴图但无真实底图） | **MIT** | 现有主包 1.12 MB 原始 / 292 KB gzip | ✅ 纯前端离线 | ✅ 交互语义最完整（室内/门洞/路线/热力/应急卡），保留默认 |
| **harp.gl**（@here/harp.gl 0.28.0） | HERE 的 three.js 3D 地图引擎 | ✅（矢量瓦片） | ✅（样式驱动挤出） | ⚠️ 依赖矢量瓦片属性 | ✅ 需瓦片源 | **Apache-2.0** | unpacked 16.2 MB，npm 最后发布约 5 年前 | ⚠️ 需自建瓦片/样式；仓库 **2023-02 已归档** | ❌ 停止维护，不选 |
| **tilegrid** | 瓦片网格/覆盖计算工具（非渲染器） | — | — | — | — | MIT（npm 0.1.1） | 很小 | — | ❌ 与建筑可视化无关，仅瓦片数学工具 |
| （补充）**deck.gl** `GeoJsonLayer` | WebGL2 图层框架，可挤出多边形 + MapLibre 底图 | ✅ | ✅ | ⚠️ 平顶挤出 | ✅ 需配底图 | MIT | unpacked ~? 未试装 | ✅ | 可替代 MapLibre 图层做大数据量拾取，但对 169 栋属过度设计 |

### 1.2 直接回答四个问题

1. **哪些能保留"真实轮廓 + 真实层高"？**
   MapLibre / Mapbox 的 `fill-extrusion`、OSMBuildings WebGL、Streets GL、OSM2World、3d-tiles-renderer（数据自带时）、当前 Three.js 自建版都能吃原始多边形并挤出高度。前提是高度来源正确：本接入用现有内核 `CompiledBuilding.levels × floorHeightM`（真实 OSM 轮廓、真实/推导层高，**米制、不做 ×3 视觉夸张**）。
2. **哪些能带来"真实屋顶 + 卫星底图"？**
   真实屋顶：Streets GL、OSM2World（按 `roof:shape`/`roof:levels` 生成坡屋顶；本校区数据 0 条屋顶标签，效果不会体现）、OSMBuildings（支持 roofShape，同样缺数据）。MapLibre/Mapbox `fill-extrusion` 只有平顶。卫星底图：MapLibre（任意 XYZ 栅格源，可离线预取，本次已实测）、Mapbox（在线付费）、OSMBuildings（可挂 XYZ 瓦片，本次已实测）。
3. **包体积与许可**：见上表。新增直接依赖：`maplibre-gl@6.23.1`（BSD-3-Clause）、`@community-garden/osmbuildings@4.1.1`（npm 声明 MIT，但 LICENSE.md 含 GPL v3 片段，见 §6）。全部按需懒加载，默认首屏不下载。
4. **能否离线**：MapLibre ✅（GeoJSON 源 + 本地瓦片目录）、OSMBuildings ✅（GeoJSON 对象 + 本地瓦片目录）、OSM2World ✅（预处理）、3d-tiles-renderer ✅（本地 3D Tiles）。Mapbox ❌ 需 token/在线服务。本次两个新后端**运行时零外网请求**（验证：0 个瓦片失败、0 个 console error）。

---

## 2. 试装实现（不拆现有实现）

新增文件：

- `src/scene/campusMapLayers.ts`：GeoJSON 适配层。读取 `campusGraph` + `campusDistricts` 内核（`buildBuildingDetailMeta` / `defaultFloorHeightM` / `partitionBuildings`），把 169 栋建筑补上 `height_m`（米）、`levels`、`district`、分类配色；同时输出道路/水面/绿地要素；提供 256px 瓦片基准的相机拟合 `computeMapCamera`。**不修改内核任何计算语义**。
- `src/scene/MapLibreCampusBackend.ts`：MapLibre GL JS 后端。`fill-extrusion` 建筑 + 白色轮廓线 + 卫星/道路/水面/绿地栅格与矢量叠加 + 点击拾取 + 选中高亮（`selected` 源）+ 片区机位联动 + 周期 FPS 探针。**懒加载**：`await import()` 时才拉取 992 KB JS + worker + CSS。
- `src/scene/OsmBuildingsCampusBackend.ts`：OSMBuildings 4.x 后端。从 npm 包内 `dist/OSMBuildings/OSMBuildings.js` 以 `?url` 资产按需加载 UMD，传入由同一份 GeoJSON 转换的 `FeatureCollection`（`properties.height` 米、`wallColor/roofColor/levels`）与本地卫星瓦片，启用其环境光/阴影/体块渲染。
- `src/scene/campusMapBackend.ts`：两个地图后端的统一接口。
- `src/ui/campusRealView.ts`：
  - 舞台新增 `#campus-map-host` 与「渲染后端」切换条（`data-campus-backend="three|maplibre|osmbuildings"`），**默认 `three`**。
  - 切到地图后端时暂停自建 Three.js 渲染循环（新增 `CampusRealScene3D.suspend()/resume()`），避免后台占 GPU；切回时恢复，状态（时段/片区/视角/选中楼）同步回填。
  - 地图后端下「贴地跟跑」不可用，点击时提示并保持当前机位（路线/室内语义仍只属于自建版）。
  - 支持 `?backend=maplibre#campus` / `?backend=osmbuildings#campus` 直接首屏进入某后端，便于 A/B 测首屏时间；不带参数时行为与改动前完全一致。
- `scripts/prefetch_campus_tiles.mjs`：离线卫星瓦片预取脚本（XYZ JPEG，z13–z18，bbox 外扩 4 圈瓦片，支持 `--zooms=13-18 --buffer=4 --force`），产出 `public/tiles/satellite/{z}/{x}/{y}.jpg` + `manifest.json` + `ATTRIBUTION.txt`。
- `scripts/capture_campus_ab.ts`：A/B 截图 + 加载时间 + FPS 采集脚本，产出 `verify_shots/ab/` 与 `ab_report.json`。

### 2.1 离线瓦片：在线依赖标注 + 体积

- **在线依赖标注**：本次瓦片由 **Esri World Imagery** 在线服务一次性预取（Endpoint `server.arcgisonline.com/.../World_Imagery/MapServer/tile/{z}/{y}/{x}`）。**运行时不需要联网**，请求全部指向本地 `tiles/satellite/...`；UI 右下角常驻「离线本地瓦片」标记与 Esri / OSM 署名。
- **许可提醒**：Esri World Imagery 受 Esri 服务条款约束，**缓存瓦片不得再分发**；本包仅用于内部 A/B 评估。生产环境请替换为自有航拍/已购授权底图（天地图、MapTiler、Mapbox 或自建正射影像），并按服务商条款控制缓存范围。若改用 OSM 标准栅格，也受 OSM Tile Usage Policy 约束（禁止批量预取）。
- **实测体积**（`public/tiles/satellite/`，z13–z18 + 4 圈缓冲，1960 张 256×256 JPEG）：

| 缓冲范围 | 瓦片数 | 体积（MiB） |
| --- | --- | --- |
| 仅校园 bbox（无缓冲） | 760 | 9.18 |
| +2 圈 | 1264 | 15.65 |
| +3 圈 | 1588 | 19.84 |
| **+4 圈（本次采用，斜视/边缘无缺瓦片）** | **1960** | **24.72** |

  可行做法：CI/发布前执行 `node scripts/prefetch_campus_tiles.mjs`，把目录随静态站点一起部署；或改为 PMTiles 单文件（离线单包，需要额外转换脚本）。不建议运行时直连第三方瓦片。

---

## 3. A/B 截图（1920×1080，同一机位、同一片区）

输出目录：`verify_shots/ab/`。三套后端均为 1920×1080 视口、1532×998 舞台、同一份 `campus_qilu_changqing.geojson`、米制 1:1 高度。

**全校俯视（top）**：相机中心 (116.816271, 36.5552)，MapLibre/OSM Buildings zoom 15.49、pitch 0；自建版为自身拟合机位。

| 自建 Three.js | MapLibre 卫星体块 | OSM Buildings 体块 |
| --- | --- | --- |
| ![](../verify_shots/ab/ab-all-top-three-1920x1080.png) | ![](../verify_shots/ab/ab-all-top-maplibre-1920x1080.png) | ![](../verify_shots/ab/ab-all-top-osmbuildings-1920x1080.png) |

**主教学区 · 斜视**：相机中心 (116.806, 36.55675)，MapLibre zoom 16.51 / pitch 50°；OSM Buildings zoom 16.51 / pitch 45°（其 `MAX_TILT=45` 上限）；自建版斜 45° 机位。

| 自建 Three.js | MapLibre 卫星体块 | OSM Buildings 体块 |
| --- | --- | --- |
| ![](../verify_shots/ab/ab-teaching-oblique-three-1920x1080.png) | ![](../verify_shots/ab/ab-teaching-oblique-maplibre-1920x1080.png) | ![](../verify_shots/ab/ab-teaching-oblique-osmbuildings-1920x1080.png) |

补充：`ab-teaching-top-{three,maplibre,osmbuildings}-1920x1080.png`（主教学区俯视三张）。

观感结论：

- **MapLibre**：卫星底图真实、轮廓与影像对位准确、体块高度可辨，最像"汇报演示级"；但平顶、无窗带/门洞/立面纹理，顶视时浅色建筑与卫星屋顶易混。首次加载后需等瓦片与样式空闲（idle）。
- **OSM Buildings**：体块带环境光/阴影/简单窗带，整体立体感最强，体量感好；但卫生纸色调偏灰黄、坡屋顶无数据体现、斜视俯仰被锁 45°、顶部边缘超出瓦片范围会露黑边（+4 圈缓冲后本次截图无缺瓦片）；首屏加载最慢。
- **自建 Three.js**：交互语义完整（室内、门洞、热力、标签、贴地跟跑、应急卡联动），但缺少真实底图与真实场地纹理，整体偏示意模型。
- 三者建筑轮廓一致（同源 GeoJSON + 同源层高），差异来自渲染表现而非几何。

---

## 4. 实测数据（首屏加载 / FPS / 渲染开销）

测试环境：Windows、Playwright Chromium headless、1920×1080、deviceScaleFactor 1、**无 GPU 的软件 WebGL（SwiftShader）**。绝对 FPS 低于真机独立显卡，仅用于三方案同环境横向比较。首屏时间 = 从 `page.goto`（`domcontentloaded`）到 `data-ready` + 后端就绪 + 首个 FPS 徽标出现（新后端含懒加载 chunk 与瓦片空闲）。FPS 采样：稳定后连续 4 次 650 ms 读后端内置 FPS 取中位数 + 2.5 s `requestAnimationFrame` 计数。

| 后端 | 首屏加载（ms） | 全校俯视 FPS（内置中位 / rAF） | 主教学区斜视 FPS（内置中位 / rAF） | 缺瓦片 | JS 异常 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| 自建 Three.js | **1666** | 46 / 47.4 | 50 / 51.0 | 0 | 0 | draw calls 20–22，三角面 51.7k–52.6k（`renderer.info`） |
| MapLibre 卫星体块 | 2321 | 28 / 28.2 | 24 / 25.4 | 0 | 0 | 软件 GL 下 fill-extrusion + 栅格重绘开销大；本机每帧主动 `triggerRepaint()` 对齐 Three 常驻循环，真机 GPU 通常可 60 fps |
| OSM Buildings 体块 | 3998 | 41 / 42.3 | 39 / 42.1 | 0 | 0 | 自带阴影/环境光通道 + 投影纹理，首屏最慢；稳定后 FPS 介于两者之间 |

> 说明：three 后端的数据已包含现有 169 栋/60 候选点、102 栋高精度/67 栋仅外观；两个地图后端同样显示 169 栋、60 候选点（同一份地图数据驱动 UI 侧栏不变），但没有室内/路线/热力/候选点标记等 Three.js 专属图层。MapLibre 顶部相机参数见 `verify_shots/ab/ab_report.json`。生产构建（`vite preview`）复测两个新后端均正常就绪、0 报错、0 缺瓦片。

---

## 5. 包体积增量

基线（改动前 `dist`）：`index-*.js` 1,096,165 B + `index-*.css` 65,375 B + `index.html` 14,576 B ≈ **1.176 MB**。

改动后（`npm run build`，新后端全部动态 `import()` 懒加载，默认首屏不请求新 chunk）：

| 产物 | 原始 | gzip | 何时加载 |
| --- | --- | --- | --- |
| 主包 `index-*.js` | 1,124,443 B（+28.3 KB） | 291.6 KB | 首屏（默认 Three 版） |
| 主包 `index-*.css` | 69,670 B（+4.3 KB） | 13.0 KB | 首屏 |
| MapLibre 后端 chunk | 992,725 B | 261.3 KB | 切到 MapLibre / `?backend=maplibre` |
| MapLibre worker（独立资产） | 506,836 B | 145.3 KB | 同上 |
| MapLibre CSS chunk | 71,203 B | 10.1 KB | 同上 |
| OSMBuildings 适配层 chunk | 6,438 B | 2.5 KB | 切到 OSM Buildings / `?backend=osmbuildings` |
| OSMBuildings UMD 资产 | 151,829 B | 42.2 KB | 同上 |
| 共享 GeoJSON 适配层 `campusMapLayers` | 3,931 B | 1.6 KB | 任一地图后端 |
| **离线卫星瓦片包 `public/tiles/satellite`** | **25.92 MB（24.72 MiB，1960 张 + 2 个元数据文件）** | —（JPEG 已压缩） | 地图后端运行时按需读取本地文件 |

- **默认首屏增量**：JS/CSS 合计 +32.6 KB 原始（主要是后端切换 UI 与接口胶水；新库全部懒加载）。
- **MapLibre 方案增量**：约 **1.57 MB 原始 / 417 KB gzip**（+ 约 24.7 MiB 可选离线瓦片）。
- **OSMBuildings 方案增量**：约 **158 KB 原始 / 44.7 KB gzip**（+ 同一离线瓦片包）。

---

## 6. 许可证清单（新增依赖）

| 依赖 | 版本 | 声明许可 | 说明 / 风险 |
| --- | --- | --- | --- |
| `maplibre-gl` | 6.23.1 | **BSD-3-Clause** | 直接依赖，可商用，需保留版权与免责声明 |
| `@community-garden/osmbuildings` | 4.1.1 | npm: **MIT**；`LICENSE.md`: BSD-2 风格 + 第三方条款 | ⚠️ `LICENSE.md` 含 "Code fragments from osmstreetview — GNU GPL v3" 声明；上游 `OSMBuildings/OSMBuildings` GitHub 许可识别为 NOASSERTION、最后推送 2021；该 fork 最后推送 2020。**生产采用前必须法务复核**；本项目定位仅原型验证 |
| 传递依赖（maplibre 打包内） | — | pbf BSD-3；earcut/kdbush/potpack/tinyqueue/@mapbox/point-geometry/@maplibre/geojson-vt/@maplibre/maplibre-gl-style-spec ISC；bidi-js/zustand/gl-matrix/murmurhash-js/@maplibre/vt-pbf MIT；@maplibre/mlt MIT OR Apache-2.0；@mapbox/tiny-sdf/@mapbox/unitbezier BSD-2；@mapbox/vector-tile BSD-3；@types/geojson MIT | 全部宽松许可，无 GPL/AGPL |
| 传递依赖（osmbuildings 构建期） | — | parse-svg-path MIT、svg-path-contours MIT、qolor（上游仓库 BSD-2，npm 未声明）、suncalc（上游 BSD-2，npm 未声明） | UMD 产物已内联相关代码；qolor/suncalc 的 package.json 缺 license 字段，需一并记入法务核对 |
| 现有 `three` | 0.180.0 | MIT | 未变 |

> 所有新增直接依赖均为可商用宽松许可（OSMBuildings 的 GPL 片段声明除外）；调研中涉及但**未安装**的方案许可见 §1 表格（OSM2World MIT、Streets GL MIT、3d-tiles-renderer Apache-2.0、harp.gl Apache-2.0、three-globe MIT、tilegrid MIT、Mapbox GL JS 专有）。

---

## 7. 方案建议

1. **默认继续用自建 Three.js**：它是唯一支持"可进入 3D 校园"完整语义的后端（室内走廊/楼梯、门洞、贴地跟跑、热力、应急卡、MCLP 联动），且首屏最快、包体最小、离线零依赖。
2. **展示/汇报场景启用 MapLibre 卫星体块后端**：真实卫星底图 + 真实轮廓/真实米制层高，观感最接近"真实校园"；BSD-3 许可清晰；可完全离线（24.7 MiB 卫星瓦片包）。建议后续补：屋顶高度分级着色/高度标注、把 `model.heatByPeriod` 与候选点/AED 做成 MapLibre 图层、按 `fill-extrusion` 的 `fill-extrusion-vertical-gradient` 之外加屋顶纹理/楼层分色。
3. **不推荐生产采用 OSM Buildings 后端**：虽然体积最小、体块光影最好，但停更 + 许可含 GPL 片段 + 45° 倾斜上限 + WebGL 管线老旧；仅保留为可选对比开关或移除。
4. **要真正提升"细节/精准度"，优先补数据而不是换渲染器**：
   - 路线 A（离线、MIT）：用 OSM2World 从完整 OSM PBF（补全 `building:levels` / `height` / `roof:shape`，或融合校方 CAD/航测数据）预烘焙 glTF/3D Tiles，再由 `3d-tiles-renderer` 接入现有 Three.js 场景（作为高精度片区/全校园图层），可得到真实坡屋顶与更丰富立面，运行时零新增服务依赖。
   - 路线 B（最高真实度、需采购）：接入有授权的倾斜摄影/实景三维 3D Tiles（本地部署），替换/叠加片区底图。
   - 路线 C（低成本增强现状）：把本次离线卫星瓦片作为自建 Three.js 的地面贴图/底线叠加 + 继续完善程序化立面，可显著提升"真实感"且不改内核。
5. **上线前事项**：替换 Esri 预取瓦片为已授权底图源；把 `scripts/prefetch_campus_tiles.mjs` 纳入构建流水线并固定瓦片包版本；对新依赖做一次 license 扫描（重点 OSMBuildings）。本次**未部署**。

---

## 8. 验证与红线

- 单元测试：`npm test` → **9 文件 / 66 条全部通过**。
- E2E：`npx playwright test` → **64 passed（4.2m）**，覆盖 chromium-1440×900、firefox-1920×1080、webkit-1920×1080 等项目矩阵。
- 内核语义：未改动 `src/kernel/` 任何文件；仅新增 `CampusRealScene3D.suspend()/resume()` 两个不影响原逻辑的方法。
- 默认行为：`/#campus` 默认仍是自建 Three.js，`?backend=` 才进入新后端；现有测试选择器与数据属性保持兼容。
- 新后端运行时网络：仅请求本地 `tiles/satellite/**`（实测 0 失败、0 报错），无第三方运行时请求。
- 复现命令：
  - `node scripts/prefetch_campus_tiles.mjs`（离线瓦片包）
  - `npx tsx scripts/capture_campus_ab.ts`（A/B 截图与指标 → `verify_shots/ab/ab_report.json`）
  - `npx playwright test` / `npm test` / `npm run build`
