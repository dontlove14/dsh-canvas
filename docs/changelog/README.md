# 无限画布 · 版本改动说明

<!-- 文档类型：说明；负责人：项目维护者；最近核对：2026-12-04。 -->

本文件集中维护版本改动说明，按版本从新到旧排列。使用与安装方法见[主 README](../../README.md)。

0.2.172：版本改动说明移至本文件，主 README 保留更新记录链接；后续版本说明统一在此维护。

0.2.171：FishTTS 改为只用一份参考音频生成，填写参考音频原文与本次新朗读文字，移除音色 ID 输入；旧 ID 节点可接音频，历史记录保留。音色查找子 Agent 暂时禁用，主级协调音频，audio 准备语音规格。见[参考音频契约](../adr/0126-fishtts-audio-reference-only.md)。

0.2.170：主 Agent 可查找其他画布的具体素材，执行子 Agent 按精确清单独立引入图片、视频和音频，后续使用目标新 ID。复用原请求恢复与审核继承，复制期间接管、切换或目标变动会阻止提交；纯引入无需选生成模型。见[跨画布引入权限](../adr/0125-scoped-agent-cross-canvas-media-import.md)。

0.2.168：物品先筛必要性。普通一两次物件直接写视频提示词，陈设随场景；跨片段复用且需同件外观、标志/关键剧情/用户指定物品才独立。主 Agent 复核后确定生图数量，专业规格与节点准备必须引用实际入选条目，普通物件无图不阻塞视频。见[物品资产筛选](../adr/0123-prop-necessity-selection-before-asset-generation.md)。

0.2.167：阶段按完整用户目标交付。分批保存、专业返回、复核与部分节点只更新进度，全部必交成果齐全才交审；真实用户输入、点击生成和无法继续的问题仍暂停。8份规划可分批完成但统一审核，8个节点全部准备后统一交生成。见[完整目标阶段](../adr/0122-goal-based-stages-and-continuous-internal-work.md)。

0.2.166：人工操作后保留仍有效的图片/视频模型确认，主 Agent 在派发前检查模型、参数与真实引用；缺少确认先在主级处理。零成果失败可继续补前置；并行子 Agent 只核自己的清单。部分成果交付的阶段粒度由0122调整。见[派发与模型确认](../adr/0121-model-confirmation-lifetime-and-dispatch-preflight.md)。

0.2.165：子智能体自动压缩上下文，长专业任务按小单元及时保存并有限续接；推理强度随主智能体当前选择自动同步。已保存成果保留，取消或真实错误停止续接。见[子级执行](../adr/0120-child-compaction-work-units-and-reasoning-sync.md)。

0.2.163：同套房、楼内房间先生成共享父场景，再用真实父图派生子场景。全景实际检查四周、顶部、地面与接缝，缺区先补图后派生；子房间全景仍21:9，隐藏空间按明确布局依据处理。见[父场景与覆盖](../adr/0118-parent-scene-provenance-and-panorama-coverage.md)。

0.2.162：关键创作阶段完成后，Agent展示成果卡片并结束回复；下一条消息正常继续、改稿或答疑，无需固定措辞确认。“改吧，继续”不再被阶段确认拦截；卡片仍打开右侧原文档。见[阶段接续](../adr/0117-stage-reply-boundaries-without-consent-gates.md)。

0.2.161：人物、物品资产默认16:9多视图，场景全景21:9并规划四周与顶底覆盖；选型按真实比例能力筛选。场景细节从用户认可的全景参考派生，各阶段仍先检查。见[资产覆盖与选型](../adr/0116-multiview-assets-and-panorama-model-requirements.md)。

0.2.159：暂时移除对话左上角 Agent 空间展示，保留实现与消息协同胶囊。专业成果改为短回执和分页读取，长任务分段保存，输出额度耗尽时保留已保存成果与续接缺口。见[有界交接](../adr/0114-suspended-agent-space-and-bounded-handoffs.md)。

0.2.158：框选媒体时，顶部按钮组增加“Seedance 送审”，批量跳过审核通过项并提交未送审/失败素材；展开堆叠的任意卡片右键均可收起。见[批量送审](../adr/0113-selected-media-batch-review-and-stack-collapse.md)。

0.2.157：节点右键增加下载、放大查看、旋转、堆叠与 Seedance 送审等已有操作；审核通过显示“审核已通过”并禁用，失败支持“重新送审”。展开后操作针对右键点到的具体素材，原按钮保留。见[节点右键](../adr/0112-node-context-actions-and-review-status.md)。

0.2.156：图片和视频画面双击统一放大查看原文件，普通资源、单份生成和堆叠/历史素材操作一致；不再同时放大画布视口。见[双击查看](../adr/0111-consistent-media-double-click-preview.md)。

0.2.155：底部“上传素材”支持从其他画布多选引入图片、视频和音频，底部徽章可移除选择；每份复制为独立媒体节点，并继承符合条件的 Seedance 已通过信息。见[跨画布素材](../adr/0110-cross-canvas-independent-media-import.md)。

0.2.154：消息里的协同提示改为小胶囊，显示子 Agent 名称、循环工作视频与工作 / 完成图标；胶囊无点击操作，按主 Agent 调用位置显示。见[消息胶囊](../adr/0109-inline-agent-dispatch-capsules.md)。

0.2.153：Agent在正式分镜/生图规格前确认对应模型，按当前型号能力规划生成片段，并自动加载GPT Image、Banana、Seedream、Seedance、MiniMax、Wan或Kling提示词方法。详见[模型创作流程](../adr/0108-model-first-planning-and-family-prompt-skills.md)。
