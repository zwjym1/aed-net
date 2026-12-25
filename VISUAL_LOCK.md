# AED-Net 三维应急调度沙盘视觉锁

## 当前基线 · 人数优先与直接试摆（2026-12-25）

本次授权升级沿用长清校界、地形、镜头与实体建筑。以下规则优先于历史基线；后续改版须另行授权并更新本锁。

| 锁定文件 | 验收约束 |
| --- | --- |
| `src/render/LiveCoverage.ts` | 仅用实时评估结果：贴地路网 0–120 秒 #10B981，至 240 秒渐变 #34D399；楼层水位按真实轮廓与最高可达层截断。人口单批 350 点，未覆盖 #F97316 呼吸，已覆盖缩小为 #E2F7F0；时段切换迁徙。路网按镜头投影补偿线宽，120 秒内目标半宽 3.5 像素，至 240 秒平滑收至 2.3 像素；聚焦时按冷灰 1.6、独占绿 3.5、重叠金 4 像素半宽依次提交，交叉口优先显示重叠段，地面半宽上限 6 米，同批深色衬边和抗锯齿，水位顶缘沿轮廓外伸 0.85 米。光点状态在 180 毫秒内过渡，连续吸附从当前颜色和尺寸衔接；台账与人数不延迟。三批常驻，吸附只更新属性。 |
| `src/render/PlacementInteraction.ts`、`src/render/placement.css` | 180 米冰蓝空心对比环独立一批。仅单台聚焦时重叠路网 #F59E0B，其余路网冷灰 20%。三类候选、磁吸、净增与重叠气泡；取消或失焦不落账，释放恢复旋转。 |
| `src/render/Sandtable.ts`、`src/render/Blocks.ts`、`src/render/materials/CampusFacadeFactory.ts` | 保留建筑细节和双线路径，日间中性暖灰、夜间石板蓝灰，不按覆盖状态整楼染色。不得复加旧屋顶状态点、随机路面人流和拥堵光圈。 |
| `src/app/dispatchWorkflow.ts`、`src/main.ts`、`index.html`、`src/styles/dispatch.css` | 移机保留台账顺序和数量。当前与深夜人数优先，楼数次级；演示独立试摆，展示直线对照、重复覆盖、锁门、宿管站、立柱、建议单、取机卡，退出恢复原台账。 |

验收：`npm test`、`npx tsc --noEmit`、`npm run build`。生产包 1920×1080 长清全景查看 `canvas[data-calls]`，全校 ≤60、拖动不增批、真机 ≥50 FPS。比较前后须使用同一相机与开关；单独记录预热后吸附评估耗时（目标每次 <1 ms），浏览器动画帧率不等于 GPU 耗时。禁止更改内核或为演示虚构覆盖数字。

## 历史基线 · 长清校区画质重构版（2026-12-24）

**后续只允许修复可复现的缺陷或补充测试，禁止改变视觉风格。** 如需改版，须先取得项目负责人明确批准并单独更新基线。修复不得借机调整配色、材质、镜头、动效节奏或布局。以下规则优先于历史记录。

本次经授权的可读性调整：桌面图例 16px，取机卡声明与正文同字号，采购建议按句换行；费时路段用亮橙实线（`#ff8900`），缓坡用黄色（`#ffd43b`），直线对照用深红虚线（`#b50936`）。路线判定和镜头不变。

### 锁定文件与职责

| 文件 | 保护范围 |
| --- | --- |
| `index.html`、`src/main.ts` | 单画布、查盲区 → 定方案 → 导出用、单侧操作卡与互斥高级抽屉、楼宇取机卡和打印布局。 |
| `src/styles/dispatch.css` | 当前 CSS Design Tokens：`:root` 与 `body.night` 的色彩、阴影、状态变量，以及地图标注、控件、响应式与打印样式。复用现有变量。 |
| `src/styles/designTokens.css` | 保留原有主题变量，不替换调度页样式入口。 |
| `src/data/changqingCampus.ts`、`data/campus_qilu_changqing.geojson` | 真实校区使用 `changqingCampus` 的校界裁剪结果，地图与调度同图。当前校内 75 栋，不混用含周边的 169 栋原图统计。 |
| `src/data/campusElevation.json`、`src/kernel/campusTerrain.ts` | 离线高程及统一地形采样。不得为视觉效果改动算法或高程输入。 |
| `src/render/Sandtable.ts` | 正交相机、35°–60° 俯角、昼夜底色、建筑锚定、人流、门禁、立柱、可达网及双线路径。禁止第一人称视角。 |
| `src/render/CampusEnvironment.ts` | 地形、道路、水体、围墙、植被、接触阴影、日夜照明与色调映射。 |
| `src/render/materials/CampusFacadeFactory.ts` | 分级立面、屋顶、入口、贴地基础裙边与材质合批，禁止逐楼创建材质。 |
| `src/render/Relief.ts`、`src/render/Blocks.ts` | 预设和导入场景的地形、底座及建筑，禁止替换长清校区的重构版渲染。 |

### 回归验收

1. 禁止外部瓦片、模型、贴图、在线字体及音频。不得通过修改 `src/kernel/` 或 `src/domain/` 算法、美化统计或虚构障碍来匹配画面。
2. 依次执行 `npm test`、`npm run typecheck`、`npm run build`、`npm run shots:campus3d -- --production`。截图入口为 `scripts/capture_campus_real.ts`，固定 1920×1080。生产包首屏目标 ≤1 秒，全校俯视 ≥45 FPS、Draw Calls ≤60。记录设备、分辨率与采样方式；浏览器动画帧采样不等同 GPU 耗时。
3. 在 `verify_shots/` 逐图对照。禁止仅覆盖截图而跳过差异检查。以下是回归检查点，不代表所有场景均已覆盖。

| 基准图 | 核查重点 |
| --- | --- |
| `verify_01_step1_day_overview.png` | 校界与楼宇对齐、坡地无悬空、接触阴影清晰，四分钟达标与超时状态可辨。 |
| `verify_02_dual_route_slope_crowd.png` | 直线虚线与真实分段路线同时可见；仅室外道路显示坡度，楼梯不标成陡坡。仅确有阻断时标记交点；无碰撞样例须另测碰撞逻辑。 |
| `verify_03_step2_night_24h_dispatch.png` | 校界外无白底，门禁与失效设备可辨；绿色光网仅覆盖实际达标路线，保留真实前后数字。 |
| `verify_04_step3_export_preview.png` | 昼夜可达楼宇显示两条取机指引；未设室外立柱或道路不通时明确告警，禁止虚构路线。 |

## 历史基线 · Phase 1

以下保留原阶段规则和受控变更记录，当前入口及验收方式以上文为准。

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
