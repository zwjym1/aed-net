# AED-Net Phase 1 视觉锁

以下文件对后续阶段（包括 DeepSeek / Kimi）只读，除非项目负责人明确批准视觉版本变更：

- `src/render/materials/CampusFacadeFactory.ts`：新增建筑必须传入 `BuildingVisualMeta` 并通过 `CampusFacadeFactory` 生成。背景按主题合批，英雄楼独立，禁止逐栋创建材质。
- `src/render/CampusEnvironment.ts`：灯光、阴影、色调映射、扫描周期与地貌高度不可私改。路径与覆盖图层从 0.14 米起。禁止在线资源、外部模型与瓦片。
- `src/styles/designTokens.css`：新 UI 必须复用变量，严禁私自新增十六进制色值。医疗状态按 ≤180 秒、>180 至 240 秒、>240 秒分级。

后续数据校准只改输入，不改模具。提交前对照锁定版本检查上述文件差异，并运行 `npm test`、`npm run typecheck`、`npm run build`、`npm run shots:campus3d`。用相同机位核对双态、路径和选楼，记录首屏、帧率和绘制调用；门槛为首屏 ≤1.8 秒、全校俯视 ≥45 FPS、绘制调用 ≤60。
