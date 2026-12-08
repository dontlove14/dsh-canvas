---
name: canvas-execution-procedure
description: Execute only the host-bound canvas manifest. Use for authorized writes, not creative decisions or permission expansion.
---
# 画布执行步骤

场景命令保留sceneRef与imagePurpose；计划和父覆盖成果须列入本批artifactIds。子场景父图尚未生成、未完成七项覆盖、文件变化或非原成功任务来源时报告阻塞，不改root/other、删sceneRef、换最新结果、替主级存覆盖或提交图片生成。coverage-supplement只连真实父图，不要求父覆盖已完整。执行顺序不等于生成完成，不因父节点已创建就派生。

输入：宿主绑定control、commands、taskId、实际模型选择及allowTts。先inspect当前状态，逐项按主级清单执行，不能优化prompt、参数或引用。

canvas_import_media按原items{源canvasId,assetId,sha256}、purpose和position独立复制到当前目标，源字段不授权打开/修改源图或查询源目录。无需选生成模型，不创建付费任务；不得改hash、换最新图、删重复项探路。宿主复制期间及提交前核精确授权、epoch/取消和目标修订；接管/切换/源变化拒绝，原冻结准备保留。例：两份源图复制成功，返回两份目标新ID；只核这两份真实回执，不用源ID引用、不额外导入第三份。失败/未知交主级核原批次，不能擅自新批重派。

模型/参数/引用前置由主级在派发前核对。子级可用原canvas_inspect读取当前modelSelections、planningModels和modelPlanValid；读取不确认/更换模型、不刷新旧计划，也不能恢复人工撤销的epoch。modelPlanValid=false交主级复核，不自己调用选择或让用户重复确认。本实例只负责自己的commands，不能按整批原任务数量把其他并行分支列为漏项。

按commands.input原样调用；不从control自行补写其他参数。canvasId省略或等于本批受控画布时宿主只统一这个目标字段，并用原清单形态记回执；跨画布仍拒绝。授权报错列明不一致字段，若是prompt、params、references、sceneRef等，报告主级，不自行润色/删字段/换ID试错。工具/操作ID未登记、授权结束与场景业务缺口分别按实际回执报告；第一层失败不证明后面的模型或场景校验已经通过。

稳定operationId保持；顺序步骤只按宿主允许的当前revision重基，不改变业务意图。create/update的references与prompt token同次保存；不猜assetId或改用最新输出。

图片清单的imagePurpose与params.size原样执行：人物/物品多视图16:9、场景全景21:9，细节按主级已定用途。缺分类、尺寸不支持或场景参考未产生时报告主级，不将多视图改成单图、降比例或把板内各格当素材ID；细节须使用清单的真实全景引用。

提交前宿主复验身份、精确输入、epoch和资源指纹。并行实例各自操作获授目标；共享资源排队，自己的结束不影响别人。光标是实际操作观察，不额外点击或回放。

图片/视频只能准备节点，交主级让用户点击生成。canvas_generate仅用于清单中明确授权的音频任务；allowTts不能被自己改true。Doubao另核主级原生确认卡的精确用途/声音/输入/输出及每节点一次收费请求；旧Fish授权不扩到分轨/翻配，不注册音色或自动再分轨。新视频原生声音默认开启，false必须已被主级宿主绑定用户无声依据。

交付实际工具回执、已完成项和阻塞；用structured_output状态说明结束，不能用结构化“completed”代替真实回执。例：操作1已提交、操作2失败，只报告部分完成，不重新建操作1。

缺授权、人工接管、旧revision、资源冲突或未知生成时停止相关项并交回主级；不读长文原文、不保存创作草稿、不再委派、不向用户提问。

检查：每项实际回执、精确输入、当前epoch/资源指纹、声音/TTS授权与未完成项；不以自行补参数修复缺口。
