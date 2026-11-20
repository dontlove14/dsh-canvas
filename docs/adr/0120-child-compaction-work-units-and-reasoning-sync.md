# ADR-0120：子级上下文压缩、有界工作单元与推理强度同步

文档类型：架构决策记录；负责人：项目维护者 / 开发执行者；最近核对：2026-11-18。

状态：已采纳
用户阶段粒度由[ADR-0122](0122-goal-based-stages-and-continuous-internal-work.md)补充：整批专业返回仍是阶段内进度，完整目标齐全后才交审；单批有界续接、强度同步与不重派保持。
记录日期：2026-11-18。

## 背景与驱动因素

1. 会话session-23db903d-df6a-445f-849f-9660d860504c的视觉资产实例以max-tokens结束，单轮输出额度32768，输入含缓存约70206，模型窗口262144，未保存成果。证据支持单轮输出耗尽，并非已证实上下文打满。主级配置了独立compaction，七类子级未配置。
2. 长专业任务需要及时保存、有限推进，避免一直等待全文最终交付；用户要求推理强度随主级修改自动同步，不自动降档。

用户要求子级具备自动压缩、合理拆分和续接能力，并明确其推理强度必须与主级保持一致，主级修改后自动同步。补充ADR-0104/0117，替代ADR-0114中必须等主级新批才能处理当前运行专业单元输出中断的限制；已结束旧批次、执行命令、生成任务仍不能自动重派。

## 决策

1. story/assets/shots/audio/voice/review/executor预设均使用与main相同的隔离compaction-basic。压缩由Harness既有窗口压力及真实输入超限处理触发，压缩摘要不是专业成果保存，也不保证避免所有模型失败。
2. canvas_specialist新增可选workUnits，1–12项{id,title,task}，ID唯一；省略兼容一个单元。主级按自然小范围拆分，宿主在原operationId内依次启动独立子实例，每单元及时保存并核验真实回执。小单元不增加角色、工具或用户阶段，跨角色/模型决定/媒体生成仍沿原阶段边界。
3. 仅当前仍运行专业批次可自动续接：实际max-tokens，或有效交付有remaining且本次新保存了成果。全批最多2次自动续接，连续2次无新保存停止；错误、无效格式、取消或守卫失败立即停止。完成单元才推进后单元，停止时保留未开始单元。Executor只压缩和同步强度，不自动重放commands。
4. 新实例只获原授权输入、同批已保存成果及原handoffRefs。原读范围累计仅用于审计；成果sources必须由当前实例实际分页读取支持，沿旧成果推导以dependencies引用。已保存文件、ID、作者、版本、认可保持，不能恢复隐藏推理或将前单元成果冒充下一单元产出。
5. creative-projects.json的run可选execution记录有序units、完成标记、续接次数与各次childId/unitId/stopReason/code/新增成果ID/起止时间。旧sidecar缺字段兼容，不迁移CanvasGraph或DDL。宿主重启将running转interrupted，不恢复或派发；原operationId回放读取原账本，不重复启动。
6. 同批协作记录保留原taskId/parentCallId锚点，换实例追加公开next事件并保持工作态，仅最终返回完成或阻塞；中途不显示假完成。整体关键阶段结束仍按0117展示原成果卡片并final。
7. 子级派发及每次agent/request读取主级最新已核验provider/model和最近model/selection或request/header中的reasoningEffort。默认选择清除旧显式强度，再由同模型适配器解析默认值；不静默降档或换模型。主级模型变化未核验阻塞新调用，已发请求在下一调用同步。强度不进入批次幂等内容hash。

## 接口与错误

workUnits每项id最多80字符、title最多160字符、task最多6000字符。专业任务task及原来源、素材、计划授权保持。result增加execution及remaining，超过原8KiB回执预算仍由宿主临时引用分页处理。execution只为审计和有界推进，模型不能自由写此字段。

CHILD_OUTPUT_LIMIT、INVALID_STRUCTURED_RESULT、CHILD_INCOMPLETE及既有保存/权限错误码保持；部分交付的尝试记SPECIALIST_PARTIAL。最大续接数和无进展停止不覆盖最后真实stopReason。AGENT_MODEL_CHANGED表示主子模型不一致或根新模型尚未核验。旧批次回放仍沿原key/input，最终blocked后新批须continuationTaskId及显式原成果授权，不能换ID整批重跑。

## 备选方案

| 方案 | 判断 |
| --- | --- |
| 只增加上下文压缩 | 不能解决单轮输出额度及迟保存 |
| 给子级降低推理强度 | 违背用户要求，也不能保障交付 |
| 无限自动重跑整批 | 可能重复成果和付费生成，拒绝 |
| 压缩、自然小单元、即时保存和有界续接 | 采用；既有角色和授权边界保持 |

## 后果

正面：子级具备自动压缩及稳定检查点，当前小单元可有限推进，主子推理选择一致，真实中断原因和成果身份保留。

负面：续接会增加有限模型调用，新实例可能需要重读必要来源；不能保证每次子级在额度内完成。宿主无法替模型判断稿件是否专业完整，最终仍需用户检查。

## 可逆性与重审条件

回退保留原sidecar及可选execution审计记录，无图或DDL迁移。增加续接次数、执行命令重放、付费生成、扩大资料授权或自动用户认可需重新审查；不因回退重发旧任务。

## 验证与证据

[批次派发](../../src/host/agent/delegation.ts)、[推理与资料守卫](../../src/host/agent/coordinator.ts)、[预设压缩](../../cordis.patch.yml)及[Agent回归](../../tests/agent.test.ts)检查动态强度/默认清除、单元推进、两类续接上限、引用隔离、取消/真实错误、幂等/重启和执行者不重放。

发布沿现有check、双构建、同包安装、web3080正常重启及HTTP加载/原数据核验，结果记录在版本manifest与[验证记录](../verification.md)。用户手验541–545，测试及HTTP不代替实际长任务、模型和浏览器验收。
