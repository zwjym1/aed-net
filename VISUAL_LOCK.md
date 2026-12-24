# AED-Net Phase 1 视觉锁

以下文件对后续阶段（包括 DeepSeek / Kimi）只读，除非项目负责人明确批准视觉版本变更：

- `src/render/materials/CampusFacadeFactory.ts`：新增建筑必须传入 `BuildingVisualMeta` 并通过 `CampusFacadeFactory` 生成。背景按主题合批，英雄楼独立，禁止逐栋创建材质。
- `src/render/CampusEnvironment.ts`：灯光、阴影、色调映射、扫描周期与地貌高度不可私改。路径与覆盖图层从 0.14 米起。禁止在线资源、外部模型与瓦片。
- `src/styles/designTokens.css`：新 UI 必须复用变量，严禁私自新增十六进制色值。医疗状态按 ≤180 秒、>180 至 240 秒、>240 秒分级。

后续数据校准只改输入，不改模具。提交前对照锁定版本检查上述文件差异，并运行 `npm test`、`npm run typecheck`、`npm run build`、`npm run shots:campus3d`。用相同机位核对双态、路径和选楼，记录首屏、帧率和绘制调用；门槛为首屏 ≤1.8 秒、全校俯视 ≥45 FPS、绘制调用 ≤60。

## 受控变更记录（DEM 地形接入，2026-12-24）

本次为接入离线 DEM 高程资产 `src/data/campusElevation.json`（真实 SRTM 30m / Copernicus GLO-90 烘焙）做了最小受控变更，仅调整几何高度，不改灯光、阴影、色调映射、扫描周期、材质颜色、UI 变量与渲染管线：

- `src/render/CampusEnvironment.ts`：
  - 构造函数新增可选参数 `terrainHeight?: (x, z) => number`，默认返回 0（无 DEM 时保持原行为）。
  - 仅在 `build()` 内把地表网格、道路/草地/广场/水面/球场贴地多边形、建筑接触阴影、围墙、路面标线、行道树/路灯/座椅/景石/芦苇等实例的 y 坐标按地形采样值抬升；未改动任何视觉参数、材质定义或 shader。
  - 原因：地形高差跨度约 73m，若地表不随 DEM 置换会出现建筑埋入地下或悬空、道路悬空。
- `src/render/materials/CampusFacadeFactory.ts`：
  - `BuildingVisualMeta` 新增可选字段 `baseElevation?: number`；`build()` 内每栋楼的基底局部高度改为 `BASE + baseElevation`，并在首层向下增加 1.5m 基座裙边防止坡地边角悬空。
  - 原因：把建筑基底锚定到 footprint 质心 DEM 高程，满足“地表与建筑基底接到高程”的要求；无 `baseElevation` 时与锁定版本数值完全一致。
- `src/styles/designTokens.css`：未改动。
- 对应场景侧适配位于未锁定文件 `src/scene/CampusRealScene3D.ts` 与新增 `src/kernel/campusTerrain.ts`。
