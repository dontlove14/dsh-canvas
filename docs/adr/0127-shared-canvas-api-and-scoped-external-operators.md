# ADR-0127：共享画布操作接口与受控外部操作者

文档类型：架构决策记录；负责人：项目维护者 / 开发执行者；最近核对：2026-12-07。

状态：已采纳
记录日期：2026-12-04

用户批准后实施于0.2.173。实际契约见[接口指南](../canvas-api.md)；[设计提案](../proposals/public-canvas-agent-api-and-permission-lifecycle-v0.1.md)保留批准背景。

0.2.180的读取来源与卡片体验由[ADR-0129](0129-opened-canvas-read-and-native-edit-cards.md)补充：真实owner界面打开当前会话画布自动只读，openedCanvas报告精确目标；显式批准独立保持。关闭/换图/失联撤回自动读权，编辑仍由canvas_api_access原生卡片批准，原control/WorkGrant与九工具范围保持。以下首版显式read批准描述按该补充解释。

## 背景与驱动因素

1. 客户可能在Harness使用自己的Agent预设，希望保留其模型、提示词与工具，并能够操作无限画布。
2. 用户要求后续画布能力变化时维护对外接口，内置执行Agent也共用同一实现，降低双份方法和权限维护成本。
3. 用户补充要求其他Agent操作时共用原有只读、操作水印、跟随、光标和人工接管交互。
4. 外部Agent有其他业务工作，画布接管需要只撤销画布运行，不能把客户整个会话任务取消。

| 驱动因素 | 约束 |
| --- | --- |
| 真实身份和有限授权 | Skill或预设名字不授予权限；宿主识别真实scope/实例/挂载代际 |
| 内外同步演进 | 共用命令定义、领域预检、执行和回执，适配器保留既有角色策略 |
| 操作过程一致 | 页面只消费真实运行/control事件，不依赖外部Agent自述或通用running |
| 存量与成本 | 不改CanvasGraph/DDL/历史任务/成果身份，不扩大图片/视频提交权限 |

## 决策

在同一宿主提取共享画布指令及执行服务，提供客户预设局部工具适配器和随包Skill。内置executor继续使用原角色与旧工具名的兼容适配；外部运行使用真实调用者上下文，不冒充内置main或专业角色。MCP留作后续身份和协议适配。

权限分为当前会话/画布的用户read/edit批准、短期原control和每批精确WorkGrant。真实接口权限取注册表、挂载策略、原生工具scope、用户批准和精确资源清单的交集。

首版草稿接口开放有界读取、新建三类原生成草稿、布局编辑及未选模型草稿的prompt/引用同次保存；已有正式节点只改标题/位置。不开放删除、整图、任意文件/密钥/配置、跨图复制、生成提交、重试或成果认可。

正常运行结算后，外部策略自动释放画布control并保留批准；新实际画布调用可以复用批准。人工接管暂停edit并增加epoch，需新的真实用户授权恢复；不因通用消息或10秒空闲恢复。原内置消息/空闲策略独立保留，不推广给外部预设。

0.2.178明确会话状态语义：权限以approvals中的具体canvasId及read/edit为准；新增activeOperationCanvasId只报告进行中的画布批次，activeCanvasId保留同值兼容别名。空值不能推断未授权或GUI未打开，session不报告GUI可见画布，展示沿canvas_api_open。有效权限摘要按当前挂载与批准投影read/edit/catalog，不能替代精确目标守卫。sessionStateSemantics随capabilities返回并参与契约指纹，随包Skill同步说明有效批准复用；接口1.0、原控制策略及草稿范围保持。

0.2.179扩展ADR-0084/0085的聊天#入口：客户端菜单与原生输入提示共享按session/preset隔离的真实operator-session挂载查询；内置main保持原入口，客户根实际eligible且presetName匹配才启用。宿主沿同一ownerActor核真实实例/scope/工具挂载，choices/resolve复用原目录与索引，仅客户read批准的画布及非空分类可见；不以catalogRead或预设名扩权。读取前后复验Agent对象及挂载/批准版本指纹，分页签名绑定该指纹，拒绝撤权或卸载后的迟到数据和客户file引用。引用不夺control、不增edit，不新增工具、图或DDL；随包Skill指导精确ID的inspect detail，原生@和/保持。客户端活跃查询共享、隐藏/重连重验、无订阅取消，不持久化资格。

接管同步撤销新写资格，取消相关画布WorkGrant及问题，等待已交给SQLite Worker的原事务结算；接管ACK以后旧epoch新增提交必须为0。已提交结果保留committed，不能抛取消错误掩盖事实。客户根Agent的其他任务不取消。

操作索引使用独立原子sidecar引用原mutation/hash，不迁移原ledger或主表。图提交和sidecar回执间的故障用原mutation精确恢复，不自动重派旧批次。

新外部UI投影使用真实调用Agent与runtimeExecutorId，区分host-operation和真实内置childAgent，不伪造历史角色/childId。原光标外观、跟随与权限校验共用；Agent空间浮动页面保持暂停。

本记录扩展ADR-0086/0104的内置角色专属接入，新增外部操作者策略；不废弃内置精确执行、模型/领域前置和用户生成规则。EXTERNAL_OPERATOR_CAPABILITIES与API_TOOLS同源，局部挂载不扩大客户其他工具权限。

## 备选方案

| 方案 | 判断 | 理由 |
| --- | --- | --- |
| 将executor工具全局注册 | 不采用 | 固定角色/根身份校验不成立，非目标预设会看到工具 |
| 仅发布Skill | 不采用 | 不能实施写权限、取消、幂等与回执 |
| 同宿主共享服务和局部适配 | 采用 | 保留宿主身份和原服务，维护真源明确 |
| 首版另建独立MCP进程 | 暂不采用 | 当前需求是同实例，额外认证/取消/存储锁尚无必要 |

## 后果

正面：客户预设保留自身工作方式，内外共用同源规则；页面能可靠显示真实画布操作；人工接管范围明确，旧成果和任务兼容。

负面：需要拆分现有工具对main/executor、阶段、模型和呈现的耦合；需要外部授权/请求索引与事务故障恢复检查。图与sidecar不能声称跨文件原子；外部正常释放策略也需专门UI集成。

责任由项目维护者及开发执行者承担；模块和检查入口见设计提案第3、20、21节。原CanvasService/Store仍拥有图、媒体和任务；身份适配器、授权服务、执行服务与只读呈现通过共享契约连接。

## 可逆性与重审条件

关闭外部适配器可恢复只使用内置/手动画布。原图/媒体/历史身份不改，新外部sidecar可忽略但不能丢弃未结算回执。提取内核成本中等；MCP的新增进程、认证和部署成本后置。

出现远程多人ACL、多进程写入、无人值守付费生成，或者真实SDK身份/取消无法满足契约时重审。接口版本和默认权限变化需新契约，不原地扩大已有批准。

## 验证与证据

已进行只读源码核对：

- [原命令](../../src/shared/execution.ts)、[节点工厂](../../src/shared/nodeFactory.ts)、[共享准备](../../src/host/agent/executionPreparation.ts)。
- [协调与授权](../../src/host/agent/coordinator.ts)、[模型确认](../../src/host/agent/modelSelection.ts)、[写入工具](../../src/host/agent/preset.ts)。
- [图事务](../../src/host/service.ts)、[Store提交](../../src/host/sqlite-store.ts)、[Worker发送](../../src/host/persistence/database.ts)与[SQL事务](../../src/host/persistence/worker.mjs)。
- [控制按钮](../../src/client/AgentControl.tsx)、[呈现客户端](../../src/client/presentation.ts)、[宿主事件](../../src/host/agent/presentation.ts)。

实现证据：[同源契约](../../src/shared/canvasApi/contracts.ts)、[共享内核](../../src/host/canvasApi/kernel.ts)、[外部授权执行](../../src/host/canvasApi/service.ts)、[原生SDK/事务/故障测试](../../tests/canvasApi.test.ts)、[页面驱动](../../tests/canvasPresentation.test.ts)、[产物检查](../../scripts/verify-artifact.mjs)。专项验证覆盖实际原生工具与Skill、撤权与最后Worker守卫、提交丢回复恢复、unknown写关闭、100项回执分页及四宿主实例；内置258项Agent回归通过。视觉/交互仍由用户按576–582手验，MCP未实施。

| 架构属性 | 门槛 | 检查频率/失败处置 |
| --- | --- | --- |
| 依赖方向 | 共享契约不导入宿主/客户端，内核不依赖固定preset | 每次能力修改；失败阻止发布 |
| 权限隔离 | 未授权写入=0，接管ACK后旧epoch新提交=0 | 每次权限修改；保持关闭并修复 |
| 公共兼容 | 旧命令/回执/ID保持，同命令内外结果语义一致 | 每次发布；保留可用包 |
| 幂等恢复 | 丢回复/重启后重复mutation=0 | 每次回执修改；只查原回执 |
| 性能/容量 | 提案第20节明确预算与统一宿主限额 | 首次实现及性能变更；以真实样本定位 |
| 界面一致 | 不重播、只读不显示操作、接管不取消客户其他任务 | 用户手验；HTTP不能代替 |
