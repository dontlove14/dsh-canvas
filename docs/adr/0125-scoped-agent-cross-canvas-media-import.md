# ADR-0125：Agent 跨画布素材查询与精确引入

状态：已采纳
记录日期：2026-11-19
文档类型：架构决策；负责人：项目维护者 / 开发执行者；最近核对：2026-11-19。

## 背景与驱动因素

1. 手动跨画布引入已按[ADR-0110](0110-cross-canvas-independent-media-import.md)实现独立复制和审核继承，但执行子 Agent 只会导入用户附件。
2. 需要主级找现有素材、确定用途并委派精确复制，保持已有角色与宿主权限，避免源 ID 被误用于目标引用。

## 决策

- 主级增加 canvas_media_catalog，参数 canvasId、可选 query/kind、start 默认0、limit 默认50且上限50。源必须属于当前 owner 且未删除；列出节点实际素材及真实历史输出的 ready 文件。只返回 canvasId/nodeId/nodeTitle/assetId/sha256、媒体类型、名称、格式、字节数、尺寸与时长，以及 total/next。不读取提示词、任务快照、存储 locator 或凭据，不需要切换源画布。专业与执行角色没有全局查询权限。
- 执行角色增加 canvas_import_media，并加入主级 canvas_execute/parallel 的统一精确 commands 契约。input 包含 operationId、revision、可选当前目标 canvasId、items 中1–100份源 canvasId/assetId/sha256、position 和1–500字 purpose。源字段仅授权读取选定文件，不能切换目标或自由挑选；纯复制无需图片/视频模型或 TTS 许可。
- 新批次在 started/派发前用原复制底座只读预检 owner、不同画布、重复选择、实际文件/hash和限额。执行时仍核真实身份、精确清单、epoch/取消，网络复制不占图队列、目标全图写租约排队。原文件准备和图提交之间若目标修订变化则拒绝，提交前复查源与目标。
- 复用 catalog_mutations 的原冻结 copy 清单和文件对象，requestId 由目标及 operationId 稳定派生。相同输入恢复原对象与新身份；改源/hash/落点拒绝 REQUEST_REUSED。Agent 已启动/失败/中断批次先读原回执，不自动重派。完成回执丢失时原复制结果优先，不重新复制。
- 成功返回 requestId/nodeIds/assetIds、purpose、referenceReady=true。新节点与素材均为独立 uploaded 媒体，无生成参数/提示词/任务/源边。原命令与数组顺序保持；呈现、光标、阶段证据含全部实际 nodeIds。后续命令需读新 ID 再编清单，不允许未来占位或拿源 ID 直接连目标。
- 当前域同 hash 的 active Seedance 审核沿原规则继承独立本地身份及官方 ID；不自动重送审。手动引入 UI 和原 API 保持，不改 CanvasGraph、DDL、存量任务/成果/认可身份，不调用付费生成。

## 备选方案

| 方案 | 结论 |
| --- | --- |
| 执行者自由浏览源画布并选择最新图 | 不能固定用户所选对象，不采用 |
| 主级直接写图或复制源生成节点 | 跨职责且携带原参数/任务/引用，不采用 |
| 主级只读查询、执行者按精确清单复用独立复制 | 采用，复用原幂等、存储与审核规则 |

## 后果

正面：既有媒体可由主级查询和委派引入，原复制、审核与真实 ID 交接复用。负面：复制期间目标或源变化会阻塞本批，保留已准备对象，需按真实回执处理。

## 可逆性与重审条件

新增两个受限工具，不添加图字段或数据库表。可移除 Agent 入口而保留手动引入及所有历史 copy 回执。取消或失败可能留下原冻结准备对象，不能清空或更换身份伪装重试；相关批次需主级核实际缺口。复制能力不能冒充已生成、看过视频或听过音频。

若以后要求执行者全局选源、源图写入或自动重送审，另行设计权限与反例，不扩展本精确导入工具。

## 验证与证据

- [统一清单](../../src/shared/execution.ts)、[权限](../../src/host/agent/capabilities.ts)、[宿主工具](../../src/host/agent/preset.ts)、[复制底座](../../src/host/media/imports.ts)。
- [Agent 集成测试](../../tests/agent.test.ts)验证分页/隐私、角色拒绝、精确输入、预检、无模型复制、多节点回执/阶段、取消/接管/切换/CAS/源变化、幂等与新 ID 引用；[原复制回归](../../tests/mediaImports.test.ts)覆盖历史结果、三类媒体、独立对象、部分准备重启与审核继承。
- 原方法、按需工作表与随包哈希同步；沿 check、双构建、同包安装、web3080正常重启、HTTP加载及原数据核验。浏览器手验见[566–570](../manual-tests.md)。
