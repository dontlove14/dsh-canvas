# ADR-0123：物品先筛选必要性，再准备独立资产

文档类型：架构决策记录；负责人：项目维护者 / 开发执行者；最近核对：2026-11-19。

状态：已采纳
记录日期：2026-11-19。

## 背景与驱动因素

1. 现有资产方法逐项提取人物、地点和道具，再判定身份与变体，缺少物品是否值得独立生图的前置判断。普通物品只出现一两次也可能进入多视图规格、阶段必交清单和视频参考预算，造成无用生成及不必要阻塞。
2. 用户要求只有后续复用且需保持外观的物品才默认成为资产；标志性或有明确用途的物品可以例外。仅修改assets方法仍可能被下游规格、参考或阶段清单重新扩为资产，需要共同前置判断。

## 决策

1. assets先筛物品，再设计独立身份/变体/视图。普通一两次物品交shots写视频描述，普通陈设随场景；反复出现且需保持同件外观才独立。标志性、关键剧情道具或真实用户明确指定，可少量出现例外，须说明依据与一致性用途。人物和场景继续原规则。
2. 以不同实际已知生成片段或独立场次计复用，同段内部切镜用同一逻辑标识。普通recurring独立项至少有三个不同片段及identityRequired=true；这只是最低证据门槛，不意味着三次自动入选，不通过拆视频凑次数。未知后续不猜高频，undetermined只影响真正依赖身份的范围。
3. 原creative_artifact_save的assets/asset-spec增加可选propPlan。props每项有独立逻辑UUID、name、treatment（independent/shot-description/scene-setting/undetermined）、reasonKind、reason、identityRequired、appearances与basis。源证据须本批已读并引用；成果证据须获授且记dependencies并核文件；用户指定须真实用户原话。proposal不能准许独立生成。逻辑条目ID不是媒体assetId。
4. 主级用creative_artifact_read的propStart分页读计划，元数据只提供数量和读取入口，保持8KiB大回执边界。主级复核必要性后，只将independent且确需新图的条目纳入新的节点准备阶段与生图数量；已有获授适用素材优先复用。规划阶段包含筛选和必要规格，中间不逐项交用户审核，筛掉项不报缺图，不缩减已启动目标。
5. 正式assets prop-multiview委派须propRefs及精确artifactIds；前置检查在started/启动子级之前，只核实际有效计划、条目、用途、文件与授权。原批回放仍只读旧回执，不重派；失败前置不消费派发身份。实际任务提示包含精确propRefs，方法只写入选物品规格。
6. create或创作update的prop-multiview须propRef{artifactId,propId}及批次artifactIds。主级串行/独立新建/显式并行预检与executor实际写入共享只读verifyPropNode/verifyPropSelection，未入选、无计划、未授权或文件变化拒绝。原节点已记用途不能通过省略用途绕过；标题/位置编辑正常。propRef不写CanvasGraph，无新工具、DDL或历史身份迁移。
7. 主级、assets设计/一致性/生图规格、shots视频规格、共享参考与review统一筛选边界。普通物件可以入画，不要求独立图，不占独立物品参考预算、不因无图阻塞视频；原历史素材依赖仍正常核验与精确排除，不自动删除引用。

## 契约与错误

propPlan、propRefs和propRef均是原工具的可选结构字段，旧成果和回执不补写。propPlan仅assets保存asset-spec，其他专业角色不可越权写计划。propStart不能与sceneStart同次使用，正文和结构计划沿原分页工具读取。

AGENT_PROP_PLAN_REQUIRED表示缺有效实际计划或精确条目；AGENT_PROP_NOT_SELECTED表示物品属于普通描述/陈设/未决；AGENT_PROP_SELECTION_INVALID表示引用重复或用途不符。未授权仍CREATIVE_SCOPE，用户原话不真实仍CREATIVE_STAGE_USER_EVIDENCE，文件变化沿原工作区错误码。宿主核结构和实际证据范围，不声称机器能证明“标志性”或专业审美；语义由assets、主级与用户审阅。

## 备选方案

| 方案 | 判断 |
| --- | --- |
| 仅改提示词 | 无法阻止下游把筛掉物品重新列为生图，不采用 |
| 固定次数自动入选 | 会误把普通陈设变资产，不采用 |
| 所有物品索要用户确认 | 增加阶段打断，不采用 |
| 专业必要性判断与宿主精确前置核对 | 采用，保留例外、实际依据与已有授权 |

## 后果

正面：减少无用独立图和参考预算，保持整阶段交付，普通物品没有独立图不再成为缺口。

负面：专业需保存可核对筛选依据，主级需携带条目引用；未知后续不能凭空决定复用。基于自由文本的ordinary/other用途不由宿主猜测语义，专业方法和主级审阅须遵守不改标签绕过规则。

## 可逆性与重审条件

creative-projects.json仅新增可选propPlan，原停机备份/重启恢复路径保持；没有新sidecar文件或图/两库DDL变更。旧成果/回执不补写或重派。若要自动推断语义、自动认可或强制所有历史物品补计划，须重新审查。

## 验证与证据

[筛选契约](../../src/shared/props.ts)、[只读前置](../../src/host/agent/props.ts)、[真实工具保存](../../src/host/agent/creativeTools.ts)、[派发](../../src/host/agent/delegation.ts)与[实际写入](../../src/host/agent/preset.ts)保持同一规则。[专项](../../tests/props.test.ts)及[Agent回归](../../tests/agent.test.ts)核普通一两次、同段切镜、重复陈设、标志/剧情/用户依据、未知后续、零资产、越权、原回执、未启动拒绝、实际节点与文件改动。

沿web3080完成check、双构建、包内37份方法与资源身份、同包安装/正常重启、HTTP加载和原数据库/历史核验。成功前保留167回退包，结果见168 manifest；浏览器与实际模型行为由用户手验556–560，不自动生成或重派旧任务。
