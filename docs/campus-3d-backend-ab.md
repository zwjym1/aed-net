# 校园 3D 可视化方案调研与选型结论

> 调研日期：2026-12-23。范围：`aed-net` 现有自建 Three.js 校园场景（169 栋 OSM 轮廓建筑、3 个高精度片区）对比 GitHub 开源方案。
> **结论先行**：最终采用自建 Three.js 程序化几何渲染（`CampusRealScene3D` + `ProceduralBuilding`），未采用外部在线影像瓦片，也未采用第三方 OSM 建筑体块渲染库。仓库不包含卫星瓦片资源、瓦片预取脚本或相关展示级后端代码。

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

> 这意味着：**任何渲染器都只能拿到"真实轮廓 + 内核推导层高"**。换渲染器不会凭空增加真实建筑细节；当前数据下，"真实屋顶"只有 OSM 标签存在时才可能，而本校区样例为 0 条。

### 1.1 方案对比表

| 方案 | 类型 / 运行时 | 真实轮廓 | 真实层高 | 真实屋顶 | 卫星底图 | 许可 | 运行时包体积 | 离线可行性 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **MapLibre GL JS 6.23.1** | WebGL 矢量/栅格地图引擎，`fill-extrusion` 挤出 GeoJSON/矢量瓦片 | ✅ 原始 OSM 轮廓 | ✅ 读 feature 的 height 属性（接入时用内核 `levels × floorHeightM`，单位米） | ⚠️ 不支持坡屋顶，只有平顶 + 垂直渐变明暗 | ✅ Raster source 可接 XYZ 栅格 | **BSD-3-Clause** | 实测：JS 992.7 KB + worker 506.8 KB + CSS 71.2 KB ≈ **1.57 MB 原始 / 417 KB gzip** | ✅ 可离线（GeoJSON 源 + 本地 XYZ 瓦片） | ❌ 未纳入最终构建；无已授权离线影像源，且不增加真实建筑细节 |
| **Mapbox GL JS 3.37.1** | 同上，商业版 | ✅ | ✅ | ⚠️ 平顶挤出 | ✅ 仅 Mapbox 卫星服务 | **专有许可**（`SEE LICENSE IN LICENSE.txt`，v2+ 需 token 计费；v1.13.3 为 BSD-3） | 安装包 68.7 MB（unpacked） | ❌ 运行时依赖 token/在线瓦片；自托管受限 | ❌ 不适合离线/零费用交付 |
| **第三方 OSM 建筑体块渲染器** | WebGL 建筑体块，自带阴影/环境光/窗带/坡屋顶三角化 | ✅ | ✅ `properties.height` / `levels` | ⚠️ 支持坡屋顶但本数据无屋顶标签；默认平顶 | ✅ 可接 XYZ 瓦片 | 许可条款与维护状态不清晰，不适合作为公开仓库依赖 | 体积较小 | ✅ 传 GeoJSON + 瓦片可离线 | ❌ 未采用；许可与维护风险高，不列入依赖 |
| **Streets GL**（StrandedKitty/streets-gl，MIT） | TypeScript + WebGL2 自研 OSM 3D 渲染器，实时生成 Simple 3D Buildings 几何 | ✅ | ✅（读 OSM height/levels） | ✅ 按 Simple 3D Buildings 生成坡屋顶 | ⚠️ 底图需自备瓦片/风格 | **MIT** | 非 npm 即插即用；应用级工程，预计 >1 MB | ⚠️ 需自建 OSM 矢量瓦片管线（离线可行但工程量大） | 研究价值高、接入成本高；若未来做"高保真 OSM 3D"可再评估 |
| **OSM2World**（tordanik/OSM2World，MIT） | Java 17+ 桌面/CLI/JVM 库；OSM PBF → glTF/GLB/OBJ/**3D Tiles** | ✅ | ✅ | ✅ 支持 250+ OSM 标签与复杂屋顶，优于纯挤出 | ❌ 只出模型，底图需另配 | **MIT** | 非运行时；Java 工具链 + 生成模型（视范围而定） | ✅ 预处理离线；产物可由 `3d-tiles-renderer` 加载 | **做"真屋顶/细节"的最佳离线预烘焙路线**（需补 OSM 数据质量） |
| **3d-tiles-renderer**（NASA-AMMOS，Apache-2.0） | three.js/Babylon 的 3D Tiles 加载器（LOD 流式） | 取决于瓦片数据 | 取决于瓦片数据 | 取决于瓦片数据 | 取决于数据 | **Apache-2.0** | unpacked 4.05 MB（按需打包） | ✅ 本地 3D Tiles 离线；官方 Cesium OSM Buildings 需在线 ion token | 适合接 OSM2World / 倾斜摄影 3D Tiles，不是"从 GeoJSON 出体块"的渲染器 |
| **three-globe** 2.45.7 | Three.js 球体数据可视化（arcs/polygons/heatmaps） | ⚠️ 球面尺度多边形 | ⚠️ 仅有 altitude 概念，无建筑层高/立面 | ❌ | ❌ | **MIT** | unpacked 26.2 MB | ✅ | ❌ 面向全球数据叙事，不适合 3 km 级校园建筑细节 |
| **three.js 自建/程序化建筑**（最终采用） | Three.js r180，自有 `CampusRealScene3D` + `ProceduralBuilding` | ✅ | ✅ 内核层高（当前 `VERTICAL_SCALE=1`） | ⚠️ 程序化窗带/屋顶，非真实影像 | ❌ | **MIT** | 现有主包 1.12 MB 原始 / 292 KB gzip | ✅ 纯前端离线 | ✅ 交互语义最完整（室内/门洞/路线/热力/应急卡），最终保留为唯一渲染后端 |
| **harp.gl**（@here/harp.gl 0.28.0） | HERE 的 three.js 3D 地图引擎 | ✅（矢量瓦片） | ✅（样式驱动挤出） | ⚠️ 依赖矢量瓦片属性 | ✅ 需瓦片源 | **Apache-2.0** | unpacked 16.2 MB，npm 最后发布约 5 年前 | ⚠️ 需自建瓦片/样式；仓库 **2023-02 已归档** | ❌ 停止维护，不选 |
| **tilegrid** | 瓦片网格/覆盖计算工具（非渲染器） | — | — | — | — | MIT（npm 0.1.1） | 很小 | — | ❌ 与建筑可视化无关，仅瓦片数学工具 |
| （补充）**deck.gl** `GeoJsonLayer` | WebGL2 图层框架，可挤出多边形 + MapLibre 底图 | ✅ | ✅ | ⚠️ 平顶挤出 | ✅ 需配底图 | MIT | unpacked ~? 未试装 | ✅ | 可替代 MapLibre 图层做大数据量拾取，但对 169 栋属过度设计 |

### 1.2 直接回答四个问题

1. **哪些能保留"真实轮廓 + 真实层高"？**
   MapLibre / Mapbox 的 `fill-extrusion`、第三方 OSM 建筑体块渲染器、Streets GL、OSM2World、3d-tiles-renderer（数据自带时）、当前 Three.js 自建版都能吃原始多边形并挤出高度。前提是高度来源正确：接入时用现有内核 `CompiledBuilding.levels × floorHeightM`（真实 OSM 轮廓、真实/推导层高，**米制、不做 ×3 视觉夸张**）。
2. **哪些能带来"真实屋顶 + 卫星底图"？**
   真实屋顶：Streets GL、OSM2World（按 `roof:shape`/`roof:levels` 生成坡屋顶；本校区数据 0 条屋顶标签，效果不会体现）。MapLibre/Mapbox `fill-extrusion` 只有平顶。卫星底图需要额外接入影像瓦片源，而离线缓存第三方影像受服务条款约束，本次最终选型**不引入任何外部影像瓦片**。
3. **包体积与许可**：最终仅保留 `three@0.180.0`（MIT）作为渲染依赖，未引入地图引擎或第三方建筑体块库；仓库不包含任何预取瓦片包。
4. **能否离线**：最终方案纯前端离线，运行时零外网请求、零瓦片依赖。

---

## 2. 最终实现与清理范围

- **渲染后端**：仅保留自建 Three.js 程序化几何路径（`src/scene/CampusRealScene3D.ts`、`ProceduralBuilding.ts` 等）。材质、灯光、Shader、配色、镜头与地形未做改动。
- **已移除的试装内容**：展示级地图后端与对应适配层、后端切换 UI 与 `?backend=` 入口、瓦片可用性构建开关、离线瓦片预取脚本及 A/B 截图采集脚本均已从仓库移除。
- **构建产物**：`vite.config.ts` 关闭 `publicDir`，产物不包含任何瓦片资源；`CAMPUS_TILES=0 npm run build` 可正常构建。
- **依赖**：`package.json` / `package-lock.json` 仅保留 `three` 运行时依赖，不包含许可不清晰的第三方体块库或地图引擎。

---

## 3. 后续可选路线

1. **继续使用自建 Three.js 程序化几何渲染**：它是唯一支持"可进入 3D 校园"完整语义的后端（室内走廊/楼梯、门洞、贴地跟跑、热力、应急卡、MCLP 联动），首屏最快、包体最小、离线零依赖。
2. **要真正提升"细节/精准度"，优先补数据而不是换渲染器**：
   - 路线 A（离线、MIT）：用 OSM2World 从完整 OSM PBF（补全 `building:levels` / `height` / `roof:shape`，或融合校方 CAD/航测数据）预烘焙 glTF/3D Tiles，再由 `3d-tiles-renderer` 接入现有 Three.js 场景，可得到真实坡屋顶与更丰富立面，运行时零新增服务依赖。
   - 路线 B（最高真实度、需采购）：接入有授权的倾斜摄影/实景三维 3D Tiles（本地部署），替换/叠加片区底图。
   - 路线 C（低成本增强现状）：继续完善程序化立面与场地材质，不改内核。
3. 若未来确需引入影像底图，必须使用已获授权且允许项目所采用分发方式的瓦片源，并自行评估条款与署名要求；本次项目未取得此类授权，因此未包含任何影像瓦片。

---

## 4. 验证与红线

- 内核语义：未改动 `src/kernel/` 任何算法、物理常数与测试断言。
- 默认行为：`/#campus` 始终使用自建 Three.js 后端着色与交互。
- 运行时网络：无第三方在线请求，无本地瓦片目录依赖。
- 复现命令：`npm test`、`npx tsc --noEmit`、`CAMPUS_TILES=0 npm run build`。
