# ADR-0126：FishTTS 仅参考音频生成与音色查找暂停

状态：已采纳
记录日期：2026-11-19
文档类型：架构决策；负责人：项目维护者 / 开发执行者；最近核对：2026-11-19。

## 背景与驱动因素

1. 用户向 ModelLink 对接确认 FishTTS 已不支持 reference_id，要求节点只参考音频生成。
2. 用户同时要求暂时禁用音色查找子 Agent；须保留历史图、任务、成果与角色身份，不继续官网选 ID 或自动重试付费任务。

## 决策

- 新 TTS 参数不再默认 reference_id，历史 schema 只保留可选读取。图草稿允许未连接音频/缺原文；旧 ID 不阻止音频连接，新生成先核恰好一份实际音频和非空真实 reference_text。新快照去除旧 ID，原图/旧任务快照不迁移。
- 接口仅发 application/msgpack references[{audio:原始二进制,text:参考真实原文}]，text 为新朗读 prompt。保持 model:s1、prosody、原服务配置与原队列；零音频不回退 JSON、ID 或默认声音。付费提交前检查文件类型/字节限额，失败和未知任务不自动重提。
- 空语音节点、单份音频和历史堆叠均保留音频输入端口。编辑器删除 ID 输入，显示参考音频原文与新文本，缺音频/原文时禁用生成；旧 ID 提示停用，可接音频生成。
- voice 角色暂时禁用：新派发 schema/目录移除 voice，AGENT_CAPABILITIES disabled=true、无工具和必备方法；prepareChild/bind 拒绝，新预设请求/pre-step 拒绝，不注入方法或业务工具。保留内部预设名、角色 schema、原文档/Skill 文件/动作和历史记录。主级协调用户参考音频，audio 准备规格，不新增试听、转写或官网样音下载能力。
- 精确 allowTts、文本/声音/数量授权、原任务只读播放器和用户试听边界保持；视频原生声音默认开启，静音仍需真实用户精确授权。

## 备选方案

| 方案 | 结论 |
| --- | --- |
| 继续 ID 分支或默认声音回退 | 不符合供应商和用户要求，不采用 |
| 删除历史 ID、角色和修改存量图 | 破坏历史身份与兼容，不采用 |
| 新生成仅音频、历史只读兼容并暂停 voice | 采用，用户可直接补参考音频 |

## 后果

正面：不再提交失效 ID；节点与 Agent 流程一致，错误前置，历史结果继续可读。

负面：只有 ID 的旧节点必须补音频和真实原文；voice 不能承接新任务，线上音色效果仍需用户实际试听。

## 可逆性与重审条件

供应商新增可验证能力或用户明确要求恢复时，重新维护角色、Skill、权限与反例，不能只打开提示词。回退使用已核验包并保留新任务，不改图/DDL、不重提旧任务。

## 验证与证据

- [共享参考校验](../../src/shared/contracts.ts)、[供应商请求](../../src/host/providers.ts)、[节点编辑器](../../src/client/TtsEditor.tsx)。
- [能力权限](../../src/host/agent/capabilities.ts)、[新派发入口](../../src/host/agent/delegation.ts)、[宿主子身份](../../src/host/agent/coordinator.ts)。
- [TTS专项](../../tests/tts.test.ts)、[节点控件](../../tests/ttsUi.test.tsx)、[Agent工具](../../tests/agent.test.ts)。完整check/双构建/安装及原数据证据见171 manifest，用户手验571–575。
