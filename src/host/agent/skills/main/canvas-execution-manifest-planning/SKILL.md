---
name: canvas-execution-manifest-planning
description: Build exact authorized canvas execution manifests. Use before any write delegation, not free-form creative instructions.
---
# 精确执行清单

## 适用与输入

任何画布写入委派前使用。输入：用户精确目标与授权、已保存专业成果、当前canvas_inspect/revision、有效模型选择、真实节点/素材及promptReferences。主级先把创作决定落实为完整参数，执行者只按清单执行；缺专业判断交对应作者，不让执行者补选素材、改prompt或决定模型。

## 编制步骤

跨画布引入先用canvas_catalog查源真实ID，canvas_media_catalog按源ID、kind/query及start/limit分页选具体assetId/sha256；只读选取元数据，不打开源图或读源提示词/凭据。清单使用canvas_import_media，items保持真实源canvasId/assetId/sha256，purpose说明用途，position冻结落点；目标仍为当前受控画布，源ID不提升写权限。宿主在started前核owner、文件ready/hash、限额、不同画布与重复项，复制和实际提交再核epoch/精确输入/目标修订。纯引入无需生成模型。成功后逐项使用回执中的新nodeIds/assetIds另编后续连接/创作命令，不用源ID、不猜未来新ID；完整批次节点全部计入原阶段进度。部分准备与丢失回复核原回执，不自动重派已启动批次或重送审。

派发前由主级canvas_inspect核当前模型选择及控制，缺确认先canvas_select_model。宿主在保存started回执及启动子级前只读核模型/供应商、用途与尺寸、生成参数、真实引用/标签、修订和场景条件；预检失败不消费派发身份，补缺口后同一精确清单可再提交。原已启动/失败批次仍只核旧回执，不能以“重新预检”重派。普通标题/位置修改和未选型草稿不被强制重选；正式生成规格需有效模型。预检复用写入准备规则，真正提交继续核精确清单、模型快照和epoch。

同会话同画布人工接管/生成交接只撤销写权限、无声依据及待回答的问题，已确认且配置有效的模型与图片用途保留；恢复后先核最新状态，不重复提问。换画布、卸载、型号/供应商能力变化或用户主动换型仍失效。零成果/部分失败只记录实际进度，原卡片保留；阶段内可处理前置及独立剩余项，不因一个批次结束而final。真实错误不循环重试，旧批次不重派。

按canvas_stage声明的完整准备目标派发，分批执行、依赖前项回执后派后项、专业补规格都属于阶段内工作。每批record实际阶段itemId；8个节点可4+4创建，但必须8/8全部准备和检查后再canvas_handoff_generation一次交还。确需父图、用户认可或其他输入则needs-user说明真实缺口，不能用缩小阶段清单来绕过缺项。

物品清单先依据assets已保存propPlan复核，只对independent且确需新图的条目准备节点。普通一两次物品交shots提示词，陈设随场景，筛掉项不记缺失图；标志/关键剧情/用户指定例外有实际依据，同段切镜不算复用。每项prop-multiview create或创作update填写propRef{artifactId,propId}，批次artifactIds显式授权计划；propRefs是专业委派字段，不塞进节点input。派发前和真实写入共用必要性/身份/文件校验，缺计划或未入选先补真实专业判断，不改other、换ID或增造片段绕过。标题/位置编辑保持正常，旧回执/历史图不补筛选或重派。

场景create/update清单使用sceneRef{artifactId,sceneId,parentAssetIds?,parentCoverageId?}和计划imagePurpose。artifactId是已保存scenePlan；普通子场景的parentCoverageId是七项完整实际检查，parentAssetIds冻结同一检查图片集。批次artifactIds同时授权计划与覆盖成果，真实references/token同次写入。根先出真实结果再准备子节点，不把父/子待生成条目塞入一次独立并行新建；coverage-supplement可在父缺区时引用真实父图先准备。宿主创建、修改、连线和交接复核原任务快照与文件，不以当前连线伪造生成来源。

scene-detail必须对应计划中的独立detail条目，parentId指向真实全景；不能把根场景sceneId配上parentAssetIds/parentCoverageId充当细节。已有全景可在新专业计划明确existingSource后复用，不改历史场景身份。七项缺区仍须补区和新检查，不把所有场景改root、改other或删sceneRef避开条件。

宿主在启动执行实例前逐项只读预检场景条件，报错包含命令序号、operationId和实际错误码。缺sceneRef先补专业计划及授权；用途不一致先补对应细节条目；父图未就绪或缺区先处理真实父图/覆盖。只修报告的缺口；未进入后续校验不能声称模型、参考或全部输入已通过。省略canvasId与填写本批受控画布ID由宿主视为同一目标并还原原清单输入用于回执；不同画布仍拒绝，不能认为其他字段也可自由补写。

1. **读当前基准**：核对真实画布、用户控制、目标节点、现有prompt/参数/引用与获授素材。已存artifactId标明规格依据，但不凭文档显示名当nodeId/assetId；人工修改后先比对新目标，不能旧稿覆盖新内容。
2. **逐项确定变化**：每项写目标、要改字段、保持项和依赖。更新仅写实际需要的patch字段；需要修改prompt/references时同次写真实边和对应token，保留仍需要的原引用。不传无关旧参数或用空值清掉未指定内容。
3. **使用真实调用形状**：批次字段为operationId/task/commands/artifactIds，按需executionMode与allowTts；每项是`{tool,input}`，input内有独立operationId、revision及该工具完整参数。只使用工具目录中的共享契约，不增加临时manifest字段、任意工具、占位UUID或外部job/REF编号。
4. **固定真实媒体输入**：references逐项为source/assetId，prompt使用对应`{{asset:实际UUID}}`并说明用途；模式/firstFrameId/lastFrameId不代替连线。必要人物、服装、场景、道具和适用音色按实际模型预算核对，派生分镜读取其生成当时原始依赖。缺ID或超限退回协调，不猜素材或静默删必要输入。
   图片create/update清单用imagePurpose声明获审用途；人物/物品多视图使用16:9预设，场景全景21:9，填写模型capabilities中真实size，不手算。模型不支持先重选，不只改prompt比例；场景细节引用认可全景的真实source/assetId/token并保持地理。多视图板无格内独立ID，未生成全景不能作为本批未来参考。执行者不补选角度、尺寸或修改用途。
5. **排出读写依赖**：共同读取同一已存素材可以独立；共同写节点、改上游、导入后引用或需要新建节点回执则有依赖。当前create契约不接受自定nodeId，后项需要新nodeId/assetId时先执行前项、核对真实回执，再准备后批；serial也不能把未来结果占位符变为真实ID。
6. **选执行方式**：多个已确定且无本批引用/布局锚点依赖的新节点用canvas_execute默认auto分给最多4个真实实例。用户明确顺序用executionMode=serial；单项、混合或本批依赖保持顺序。其他独立任务用canvas_execute_parallel，tasks各为完整批次，dependsOn引用同组前置批次operationId；宿主只启动已完成前置的分支，不能指向成果/节点ID。
7. **复验并核对原身份**：提交前复验revision/epoch、精确授权、有效模型及相关资源指纹；普通编辑仅由宿主在相关指纹未变时重基，付费生成保持原快照。批次ID与每项ID唯一且稳定；原key/input先核对回执，未知、失败或中断时不通过换ID重派原批次。

## 工具与授权选择

| 工具 | 清单必须确定的内容 | 不能借此做的事 |
| --- | --- | --- |
| canvas_create_node | 类型、标题、完整prompt、实际模型/支持参数、已有引用及需要的布局 | 自定未来nodeId、自动生成图片/视频 |
| canvas_update_node | 实际nodeId、精确patch、需要同步的references | 覆盖未指定字段、替换历史媒体身份 |
| canvas_connect | 实际source/target/assetId | 用最新输出猜原素材；用单独连线掩盖prompt未同步 |
| canvas_import_attachment | 实际attachmentId、媒体类型、用户指定用途 | 把反馈截图默认当生成参考 |
| canvas_generate | 已有FishTTS节点和本轮精确授权 | 图片/视频生成；自改allowTts=true |

新视频支持开关时默认generateAudio=true。仅真实用户明确无声的精确节点或新建operationId，经canvas_confirm_video_mute绑定后才可false；“不要音乐”不等于无声。无固定音色、无音频参考、无对白或独立TTS都不构成静音理由。无开关模型不塞该字段，旧false任务不迁移。

FishTTS清单核对一份真实参考音频、新朗读文本、数量与授权；allowTts只能依据已有用户决定，不由执行者自改。当前ModelLink不支持reference_id，不填写ID、不查官网；必须一份音频和真实reference_text，TTS prompt无媒体token。图片/视频准备完成交主级canvas_handoff_generation，用户点击生成。

复杂依赖、patch及部分回执按需读取[执行清单工作表](references/execution-manifest-workbook.md)；表内证据/保持项放task说明，不能当额外API字段提交。

## 交付与阻塞

交付完整commands、实际来源artifactIds、依赖和执行方式、TTS是否获授、预期每项回执与未决。回执按原命令顺序核对tool/input.operationId、实际nodeId/taskId和revision；全部有实际回执才说明整批完成。缺失项连同宿主failures的tool/operationId/code交回主级核对，已有成功项不重复。主级不能只根据子级summary把业务阻塞归为宿主Bug，也不因同一句授权报错而反复换ID探路。

检查批次/命令ID唯一、输入符合当前工具契约、patch仅含授权变化、引用与prompt同次对应、未来ID已实际产生、模型/声音/TTS决定有效。检查原回执后才判断缺失范围，不以完成自述替代实际结果。

缺权限、模型、真实输入、专业规格、无声依据或当前控制时只阻塞相关范围。不以删除旧任务、替换UUID、重提付费生成或执行者自行补参数来恢复。
