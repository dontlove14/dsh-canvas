# ADR-0118：父场景真实出图与全景覆盖后派生

文档类型：架构决策记录；负责人：项目维护者 / 开发执行者；最近核对：2026-11-17。

状态：已采纳
记录日期：2026-11-17。

## 背景与驱动因素

1. 同一套房的两个卧室各自文生图会丢失共享材质、光向与空间关系；原scene-detail只要求任意图片参考，不能证明引用了真正父场景。
2. 21:9是画幅，“720°”提示词无法证明四周、顶底与接缝已覆盖，缺区须真实检查并允许补图。

本条扩展ADR-0116，阶段交付沿ADR-0117：关键成果展示原文件卡片并final结束，下一条真实用户消息正常接续，不加入同意口令。

## 决策

assets以asset-spec保存结构化scenePlan，单份计划最多100项独立UUID。每项有name、relation（root/contained/detail/coverage-supplement）、parentId、imagePurpose、region、layoutBasis、invariants、allowedChanges。父级存在且无环，只有root无父级；只建一致性需要的最少层级，不机械生成整栋楼。空间包含关系独立于图用途，contained卧室仍可scene-panorama/21:9。全景panorama声明observationPoint、expected的front/right/back/left/ceiling/ground/seam七项目标与hiddenAreas。

布局依据区分原文source、用户user、提议proposal；原文sourceId须位于本批实际已读引用，提议不得冒充历史事实。父全景一个观察点看不见关闭门内的所有卧室，隐藏区明确，必要房间按资料/用户设定与父图风格空间基准派生，不声称从父图看见隐藏内容。

先准备根场景节点，用户亲自点击生成；结果须成功保存后再准备子场景。create/update精确参数增加sceneRef{artifactId,sceneId,parentAssetIds?,parentCoverageId?}，场景用途必须绑定真实计划。普通派生须父级真实图片及完整覆盖回执，真实references和prompt的素材token同次连入；子全景默认21:9。所选模型须支持image参考并容纳整个真实父图集，超宽文生能力本身不足。计划/覆盖成果必须显式授权给本批executor。

assets/review在本批获授canvas_view_image读原图并进入下一次模型请求后，才能以review保存sceneCoverage：planArtifactId、sceneId、imageAssetIds、七项checks、hiddenAreas。每项status为covered/missing/unknown、具体assetIds与observation；全部七项covered才完整。保存需要真实计划依赖与图片范围，宿主添加原文件sha256的sceneEvidence，模型不能伪填；主级不能代写检查。完整专业检查不等于用户认可，不自动approved。七项检查体现可见覆盖，不保证标准球面投影或可导航三维空间，实际质量仍由用户检查。

父图有缺区时，可用计划声明的coverage-supplement节点引用真实父图补顶部/地面等；补区不要求父级已完整覆盖，避免循环阻塞。补图仍用户点击生成；专业实际看父图/补图后保存新的覆盖成果，再派生普通子场景，不覆写旧检查或自动重提交父图。

新增creative-scenes.json独立sidecar保存根会话/项目/画布/节点、sceneRef、生成意图指纹和时间。写图前先持久保存意图，图或副作用失败不将待生成节点当结果。成功任务须node/result/asset身份对应、原snapshot的已解析prompt/modelId/params/有序referenceIds指纹吻合，且任务不早于意图；子图原任务必须实际包含父图。当前连线、当前源prompt或selectedResultId不是历史来源。保留各历史意图，不覆盖旧生成身份。已有根图仅在新计划existingSource明确本批授权nodeId/assetId时复用，不自动猜历史分类。

创建、修改、连线和生成交接复核计划/覆盖原文件、父素材可用性/hash、成功原任务与本批精确授权；提交守卫再验相关资源与状态。来源缺失、覆盖不足或被拒绝只阻塞相关范围；不自动修图、猜隐藏区、恢复旧付费批次、裁图或改变人工生成权限。原CanvasGraph、媒体DTO、TaskSnapshot、两库DDL与旧成果/任务ID保持。

## 接口与错误

creative_artifact_save新增可选scenePlan/sceneCoverage，仅assets可保存计划，assets/review可保存实际覆盖，分别限定asset-spec/review类型；sceneEvidence仅宿主生成。旧纯正文成果可读，但不充当可执行结构化场景来源。

creative_artifact_read(sceneStart=0)返回场景JSON的scenePage，按next继续，仍每页2000个UTF-16单位及8KiB预算；普通回执只给sceneCount/coverageSceneId/coverageComplete，目录不回灌大结构，原Markdown文件保留可审核的结构与证据。

409 AGENT_SCENE_PLAN_REQUIRED：缺/失效计划或未绑定场景；AGENT_SCENE_PARENT_PENDING：父图尚未成功出图；AGENT_SCENE_COVERAGE_REQUIRED：缺完整七项覆盖；AGENT_SCENE_IMAGE_UNSEEN：本批未在前一步实际获得图片；AGENT_SCENE_SOURCE_INVALID：来源/实际依赖不匹配；AGENT_SCENE_COVERAGE_STALE：图/文件/状态变化；AGENT_SCENE_MODEL_REQUIRED：参考能力/预算不足。403 CREATIVE_SCOPE：跨角色/批次或未显式授权计划、覆盖、图片。幂等仍以原operationId及完整输入核对，不换ID掩盖旧任务失败。

## 备选方案

| 方案 | 判断 |
| --- | --- |
| 仅提示词写“同风格、720°” | 不能证明父图来源与覆盖，拒绝 |
| 按当前连线/最新输出追溯 | 可能生成后补线或换图，拒绝 |
| 把父子身份写入存量图/数据库 | 触动兼容边界，拒绝 |
| 结构化专业成果、实际图片证据和独立意图记录 | 可分阶段执行且保留历史，采用 |

## 后果

正面：新增来源校验与明确缺区，生成次数只增加确有必要的父级/补图，同源空间不再独立准备文生图。

负面：父图与专业检查阶段需要用户生成与阅读时间。模型生成质量无法靠字段保证，专业检查与用户验收均须真实图像。

## 可逆性与重审条件

回退保留新sidecar与原成果，旧包忽略可选场景字段；无数据迁移。增加自动投影、裁图、生成、认可或更改历史身份需重审。

## 验证与证据

[场景契约](../../src/shared/scenes.ts)、[来源宿主](../../src/host/agent/scenes.ts)、[实际覆盖保存](../../src/host/agent/creativeTools.ts)、[精确写入/交接](../../src/host/agent/preset.ts)、[回归](../../tests/scenes.test.ts)及[Agent回归](../../tests/agent.test.ts)覆盖无父/成环、实际结果、错误图、前一步观图、缺顶底/七项、补图不死锁、21:9子全景、文件与授权、恢复与旧快照。沿check、双构建、同包安装、web3080加载及原数据/配置/历史核验；用户手验531–537，自动检查不能代替真实模型画面。
