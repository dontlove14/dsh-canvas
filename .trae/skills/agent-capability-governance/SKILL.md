---
name: agent-capability-governance
description: Maintain the canvas Agent, Skill and host permission design. Use when adding agents or capabilities, not for unrelated UI changes.
---
# Agent 能力变更治理

任何新增子Agent、给既有Agent增加能力、接入新Skill或工具，都遵循[ADR-0104](../../../docs/adr/0104-agent-skills-and-host-authority.md)，不能只扩大提示词或开放通用终端/文件工具。

输入：用户已授权范围、现有角色与真实工具、资料/画布授权和预期成果。先确定是现有角色追加方法、工具扩展，还是确需新角色。

步骤：
1. 第一层声明角色身份、职责、协作方式和硬边界；新角色同步预设、共享角色契约、真实子身份与Agent空间只读映射。
2. 第二层提供按任务触发的Skill，包含输入、专业步骤、具体例子、交付、检查与阻塞；稳定名称匹配目录。随包清单、版本、正文/资源哈希和最小默认加载同步维护。
3. 第三层在AGENT_CAPABILITIES登记精确工具白名单，同时由restrict、guard及宿主身份/批次/资源授权校验。读取Skill不增加权限，方法不能绕过用户决定。
4. 验证跨角色加载、同名覆盖、资源路径、必备缺失、取消迟到、真实成果回执和并行隔离；有写操作核对精确commands、CAS/epoch/幂等。
5. 公共行为/接口变化写ADR与操作说明，执行现有check、双构建、包/安装身份和web3080重启核验。

交付：实现、方法、权限、检查和文档一起可审阅。没有实际观看/试听/剪辑工具不得以Skill声称新增该能力。图片/视频仍用户点击生成，TTS需精确授权；支持视频声音默认开启，静音要真实用户依据。

检查历史图/DDL/任务/成果ID与认可不迁移、不重提生成。若方法缺失或权限无法成立，阻塞该能力，不影响独立成功项。用户已授权实施和本地发布时直接完成，不重复请求批准。

对外根预设接入按[ADR-0127](../../../docs/adr/0127-shared-canvas-api-and-scoped-external-operators.md)：EXTERNAL_OPERATOR_CAPABILITIES与局部API_TOOLS同步登记，工具/Skill不全局注入，不替换客户restrict。read/edit批准、挂载代际、短期control及精确WorkGrant独立核验；共享kernel不固定内置身份。内外能力变更同步字段投影、Skill/hash、真实SDK及事务故障/页面驱动反例、包内清单和接口指南。

对外会话权限以approvals的具体canvasId为准；activeOperationCanvasId及activeCanvasId兼容别名仅报告活动批次，null不代表未授权或GUI未打开。effectivePermissions只作会话摘要，read/edit/catalog按真实批准与挂载投影；状态语义随capabilities返回并纳入契约指纹，不替代目标守卫。

按[ADR-0129](../../../docs/adr/0129-opened-canvas-read-and-native-edit-cards.md)，当前会话真实owner界面打开且载入的画布自动只读，openedCanvas仅取受顺序/实例/挂载/5秒时效守卫的报告；关闭或切换失效，明确撤销不由同一选择心跳恢复。工具输入和GET候选不能创建批准。编辑缺权主动用canvas_api_access原生卡片，真实允许答案才授予edit；批准后新快照，取消/拒绝/迟到不恢复。#空态用无插入提示，原控制与精确写权限保持。

客户预设#菜单与输入提示共用真实挂载资格；choices/resolve仅当前实例/挂载read批准画布，读取前后核授权指纹，不开放file或取得edit/control。收到引用沿精确canvasId/nodeId/assetId的inspect detail处理，随包方法与目录/撤权/迟到反例同步；不按预设名或基础插件安装推断资格。

音频按[ADR-0131](../../../docs/adr/0131-model-bound-audio-generation-and-post-production.md)：主级kind=audio选择真实服务，专业modelKinds及族方法绑定；Doubao另用canvas_confirm_audio原生卡冻结用途/声音/真实输入/输出及每节点一次收费任务。旧Fish allowTts不授分轨/翻配；专业角色不生成/注册，voice仍暂停，客户九工具无新增正式音频权限。同步unknown不重POST，多音轨/字幕/视频原身份复验，接管/取消及迟到守卫与随包hash一起维护。
