---
name: canvas-saved-artifact-handoff
description: Reuse saved artifact identities and hand off actual receipts. Use when saving or returning results, not granting approval.
---
# 已保存成果交接

输入：本批projectId/taskId、角色与获授依赖/素材/来源、本批实际保存或执行回执、成果版本与文件状态。taskId是批次身份；每份新创作成果artifactId是独立UUID，不使用taskId。保存草稿、主级审阅、用户认可和媒体任务成功是不同证据，不互相代替。

## 按角色处理

专业角色（story/assets/shots/audio/voice/review）按本批creative_artifact_save契约保存创作草稿，再交真实成果。主级读取/核对成果并协调接续，不借共享方法直接调用专业保存接口；executor只返回精确命令的实际执行回执，不保存创作草稿、读原文或替用户认可。加载本方法/工作表不会增加工具权限。

## 步骤与判断

场景成果在creative_artifact_save保留结构化scenePlan（assets/asset-spec）或sceneCoverage（assets/review的review），不只藏在Markdown正文。覆盖先canvas_view_image看本批原图，下一次模型请求后再保存；宿主写sceneEvidence，不由模型填写。回执仅sceneCount/coverageSceneId/coverageComplete，结构正文用creative_artifact_read(sceneStart=0)按scenePage.next分页，仍2000单位/8KiB预算。main不代填覆盖或认可；executor只读本批获授计划/覆盖成果。既有正文成果不重渲染。

1. **核输入与身份。** 读取必要的获授成果，核file、作者、版本、来源、status与needsReview；任务引用必须属于本批范围。草稿dependencies仅用获授或本批已保存成果ID，assetIds仅用本批真实获授素材。依赖先保存并取得回执，不能依赖将来ID、taskId或文件名。
2. **保存最小完整成果。** 长任务由主级以workUnits拆成有序小单元，当前单元每段正文约4000–6000字前就调用creative_artifact_save({artifactId,draft,sources})保存，不等全文完成。后段依赖前段真实保存ID；随后creative_progress的checkpoint记录artifactIds、当前单元completed和remaining，不将后续单元当当前缺口。宿主各实例独立压缩上下文，推理强度随主级每次请求同步，不能自动降档。保存失败先处理受影响阶段，不继续堆积全文。sources仅含sourceId/start/end且必须包含于当前实例实际readRanges；续接实例不继承前实例已读声明，未重读原文时引用旧成果作依赖。保存版本、文件、作者与状态由宿主返回，不自己填进工具参数。
3. **核实际保存回执。** 确认artifact.id与本次ID一致，taskId归本批，文件存在且版本/依赖与本次内容对应。回执缺失、错误或未知不当作成功；已有明确回执先复用，不能再次渲染文件或另存到批次ID。
4. **处理重复与修订。** 核对已保存内容优先于重新保存。确需同批原请求重放时，仅同artifactId且draft/sources完全相同才可复用；不能改数组顺序/文本后称相同请求。REQUEST_REUSED表明该ID内容冲突，停止并核对，不能自动换ID掩盖；用户授权的真实修订另用新artifactId，保留旧成果和旧认可，不覆写历史。长标题文件须保留完整UUID与扩展名。
5. **交接本批最终成果。** 已保存时用structured_output({"result":{"artifactId":"实际保存回执ID","summary":"800字以内说明","remaining":[]}})，只交本批实际产出；未完成范围写remaining并同步检查点，不能用空remaining抹掉尚未解决的检查点缺口。宿主保存/交接仅返回元数据与摘要，不回灌正文。未保存且接口允许完整draft回传时才走完整draft形式，宿主保存为独立正式成果后仍只交短回执，不能给计划ID冒充回执。获授旧成果只是输入，不能伪装本批新产出。
6. **主级核对与接续。** creative_artifact_read默认每页最多2000个UTF-16单位及字节预算，按next读取必要范围；metadataCursor分页来源/依赖/素材，目录不能冒充已读正文。超过8KiB的其他回执提供refId/taskId，用creative_handoff_read按页读取；下游须handoffRefs显式授权，不能任意读路径。读取页后释放页缓存，源等主级及获授下游结束后延迟清理；失败/未读保留24小时，正式成果不清理。过期先核正式成果，不能自动重生成。主级核真实文件/版本/作者/来源、状态、needsReview、依赖和实际范围，区分可继续部分与需决定部分。needsReview可能因来源新版本或依赖拒绝/缺失而出现，报告影响并规划必要复核；不自动改旧成果或换依赖。只有真实用户认可/拒绝才进入creative_artifact_decide，主级自检不算用户决定。
7. **中断保留事实。** CHILD_OUTPUT_LIMIT是子级输出额度耗尽，不等于上下文已满或主级输入超限。宿主只在本批仍运行时，对max-tokens或有新保存进展的部分交付有限续接当前单元；整批最多2次，连续2次无新保存就停，错误/无效格式/取消不续接。只读取获授原输入及本批真实已存成果，保留每次childId、unitId、stopReason/code和新保存ID，不恢复隐藏思考。最终blocked后主级核execution、进度及正式成果，以新operationId和continuationTaskId只委派已核实缺口，显式授权原批成果；不重创已完成内容。executor只压缩及同步强度，按原命令顺序报告真实回执，不自动续派commands或重提生成。

需要分段保存、重复请求、修订或部分失败交接时，按需读取[成果交接工作表](references/artifact-handoff-workbook.md)。

正例：批次T保存A，B依赖真实A并保存成功；最终交接B和简短摘要，主级按B的原回执读取。反例：将B全文再用T存一遍、把获授旧A冒充本批结果、自动把新版本标认可，或执行者用节点ID假造创作成果。

交付：专业角色交本批最终成果真实ID与摘要；主级交核对结果、实际依赖及必要接续；executor交精确执行回执。保留来源/版本证据、未完成项与待用户决定项，不把内部推理、整部原文或凭据写进交接。

检查：artifactId与taskId独立；内容和sources匹配原请求；文件身份完整；结果确实属于本批；来源/依赖/素材获授且真实；status/needsReview与用户认可分开；保存、节点准备和生成结果不混用。

阻塞：回执未知、文件失踪/身份不符、未读引用、ID冲突、版本或依赖待复核时停在受影响成果，报告已核事实与下一步所需证据。保留成功项，不猜成功、不补写历史、不绕过权限或自动重派。
