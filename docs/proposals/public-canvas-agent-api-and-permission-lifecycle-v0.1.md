# 对外画布操作接口与权限生命周期设计 v0.1

文档类型：设计提案；负责人：项目维护者 / 开发执行者；最近核对：2026-12-04。

状态：用户已批准，首版实施于0.2.173。本文件保留批准设计与伪代码背景；实际字段、限额、状态和挂载示例以[接口指南](../canvas-api.md)与同源Schema为准。实现通过仓库Harness0.2.1-rc.2原生工具/Skill SDK检查，本机安装沿已有Harness CLI；MCP未实施。

配套决策：[ADR-0127](../adr/0127-shared-canvas-api-and-scoped-external-operators.md)。实施前遵循 [Agent 能力治理](../../.trae/skills/agent-capability-governance/SKILL.md)，历史分工、画布和媒体约束以已有 ADR 为准。

## 1. 设计结论与范围

对外提供一个可以挂在客户 Harness 预设里的画布能力插件，以及随插件更新的操作 Skill。内置画布执行 Agent 和客户预设调用同一套指令定义、准备、校验、执行和回执服务。将来增加 MCP 时，只增加调用身份与协议适配。

客户预设保留自己的身份、对话模型、提示词和其他工具。画布宿主负责真实调用身份、用户授权、控制权、精确操作范围、提交版本、幂等回执及页面操作事件。

首版提供同实例接入、当前画布的有界读取、生成草稿节点创建、节点改名与移动、未选模型草稿的提示词编辑，以及通过同次保存提示词和真实引用完成素材连线。首版还必须完成原有只读状态、水印、跟随、高亮、光标、人工接管和重连交互。

首版不开放画布/节点删除、整图替换、任意文件读取、供应商配置/密钥、任意 URL 下载、跨画布复制、生成任务提交、任务重试或成果认可。后续能力逐项进入注册表并单独授权；接口框架不能自动开放当前所有内置能力。

“执行批次完成”只说明这一批操作取得完整回执，不代表客户 Agent 的整个用户目标完成。内置主级继续按 [ADR-0122](../adr/0122-goal-based-stages-and-continuous-internal-work.md)管理阶段。

## 2. 已核对的现状及需要拆开的耦合

| 当前实现 | 可复用部分 | 必须调整的边界 |
| --- | --- | --- |
| [执行契约](../../src/shared/execution.ts) | 原始命令、精确参数、操作 ID、引用和批次限制 | 从同一注册表生成对外允许的字段投影，避免复制另一份 Schema |
| [执行准备](../../src/host/agent/executionPreparation.ts) | 节点工厂、模型/用途、引用与默认参数校验 | 依赖真实 `main` Agent 的部分改为接受可信操作上下文和策略 |
| [协调服务](../../src/host/agent/coordinator.ts) | 控制 epoch、提交队列、资源授权、撤权 | 目前根身份绑定 `canvas-creator`；外部预设不能伪装成 `main` |
| [模型确认](../../src/host/agent/modelSelection.ts) | 真实用户答案、供应商身份、用途与快照 | 将决定绑定可信会话上下文，不为所有外部预设强制图片输入模型 |
| [写入工具](../../src/host/agent/preset.ts) | 幂等、实际 mutation、写前/提交前校验、回执 | 注册、内置角色限制、阶段和执行逻辑当前混在一起 |
| [画布服务](../../src/host/service.ts)与[Store](../../src/host/sqlite-store.ts) | 原图增量事务、图校验、数据库 mutation 回执 | 继续使用原事务，不新增数据库表/字段或改写历史 |
| [呈现服务](../../src/host/agent/presentation.ts)与[客户端](../../src/client/presentation.ts) | 会话/画布/epoch匹配、视角跟随、可见性与回执 | 外部会话的通用 running 状态不能直接表示画布正在工作 |
| [控制按钮](../../src/client/AgentControl.tsx) | 保存后委托、接管、只读状态 | 准入、文案和能力查询应识别已启用的外部会话 |

SDK 已证实：预设支持组合子插件，工具执行上下文带由 Agent loop 设置的 `agent`、`callId` 和 `signal`。预设组合有保留代际；同名预设或相同显示名不代表同一个受信挂载。MCP 的具体认证、调用关联和取消行为尚未验证，不列入首版承诺。

## 3. 决策驱动、备选方案与模块边界

| 驱动因素 | 设计要求 |
| --- | --- |
| 客户继续使用自己的预设 | 接入局部能力，不替换角色、模型和已有工具策略 |
| 内外能力随画布更新 | 指令/校验/执行只有一个真源；适配器和 Skill 使用同一版本清单 |
| 操作过程和人工接管一致 | 统一控制服务和真实操作事件，页面状态不由模型自述驱动 |
| 原图与付费任务兼容 | 增量写入原服务；历史 ID、DDL、认可和任务不迁移、不重派 |
| 外部预设有其他业务 | 撤销画布能力时，只取消画布运行和相关问题 |

| 方案 | 收益 | 代价 | 判断 |
| --- | --- | --- | --- |
| 将内置 executor 的所有工具直接全局注册 | 改动少 | 真角色、根身份和资料权限失效，所有预设都可能看到工具 | 不采用 |
| 只发一份 Skill | 方法容易分发 | 没有受控执行入口；提示词不能实施权限和幂等 | 不采用 |
| 同宿主共享执行服务，预设局部挂载 | 保留真实身份、低额外开销、内外同步 | 需要提取现有角色耦合，增加外部会话授权管理 | 首版采用 |
| 所有调用先经独立 MCP 进程 | 通用客户端接入 | 增加认证、连接寿命、取消和存储锁成本 | 有跨进程需求后增加适配器 |

```mermaid
flowchart TB
    I[内置执行 Agent 适配器] --> K[共享画布指令与执行服务]
    E[客户预设工具适配器] --> K
    M[后续 MCP 身份适配器] -.-> K
    K --> A[授权及控制服务]
    K --> S[原 CanvasService 和事务]
    K --> P[真实操作事件与页面呈现]
```

| 上下文 | 负责人/检查入口 | 数据与语言 | 相邻关系与翻译面 |
| --- | --- | --- | --- |
| 接入适配器 | 插件维护者；真实 SDK 集成检查 | `ToolExecution`、协议参数 | 对上游遵从宿主身份，对下游将调用转为可信 `ActorContext` |
| 能力与授权 | 插件维护者；权限/撤权专项 | 挂载代际、授权范围、控制 epoch | 与执行服务共享契约；用户意图转为有限授权，不转为角色冒充 |
| 共享执行服务 | 插件维护者；双入口行为检查 | 规范命令、资源指纹、运行/回执 | 遵从原 CanvasService 图契约；内置阶段策略在适配器中组合 |
| 原画布与媒体服务 | 项目维护者；现有服务和存量检查 | 原 CanvasGraph、任务、素材、SQL mutation | 继续拥有业务数据；不接受外部原始 SQL/整图替换 |
| 页面呈现 | 插件维护者；用户手验 | 当前控制与实际执行事件 | 只读消费宿主投影；呈现 ACK 不成为写授权 |

新增目录为`src/shared/canvasApi/`和`src/host/canvasApi/`，分别容纳纯契约和服务/适配器。共享契约不得依赖Harness、客户端或数据库；执行内核不得导入客户预设提示词或依赖某个固定预设名。独立WorkGrant在service内冻结，回执只保留必要原mutation/hash，不持久化授权。

## 4. 身份和授权对象

身份、长期会话授权和短期执行范围分开。下列类型是设计用伪代码，不是已经实现的 API。

```typescript
type ActorContext = {
  hostInstanceId: string;       // 当前宿主实例/启动身份
  runtimeActorId: string;       // 本次真实 Agent 实例；禁止客户端自行填写
  rootSessionId: string;        // 原生根会话身份
  presetId: string;             // 原真实预设，不替换为 canvas-creator
  mountRevisionId: string;      // 受信工具提供者的实际挂载代际
  adapter: "builtin" | "harness" | "mcp";
  callId: string;
  userTurnId: string | null;    // 宿主核验的用户轮次，不能由模型提交
  signal: AbortSignal;
};

type CanvasApproval = {
  id: string;
  rootSessionId: string;
  mountRevisionId: string;
  canvasId: string;
  read: "granted" | "revoked";
  edit: "not-granted" | "granted" | "suspended" | "revoked";
  permissions: string[];       // 用户已批准且当时可用的精确权限集合
  authorityVersion: number;    // 范围、状态或代际变化时增加
  issuedFromUserEvent: string; // 实际按钮操作/宿主用户答案
  suspendedAfterTurnId?: string;
};

type CanvasWorkGrant = {
  id: string;
  actorId: string;
  approvalId: string;
  approvalVersion: number;
  canvasId: string;
  epoch: number;
  requestId: string;
  commandIntentHash: string;
  baseRevision: number;
  resources: { read: string[]; write: string[] };
  referenceFingerprints: Record<string, string>;
  policyFingerprint: string;
  abortController: AbortController;
};
```

`ActorContext`由受信适配器构造。模型参数中的 `sessionId`、`rootId`、`role`、`owner`、`approvalId`、`grantId`、`allowTts`、权限数组或确认布尔值不被接收。拥有一个授权 ID 或读取引用 ID，也不构成持有者凭据。

用户授权限定真实根会话、真实挂载代际和一张画布。首版允许范围为当前画布全体已有节点及本会话新建节点；节点级选区授权暂不提供，避免在引用闭包和新建节点范围上留下未实现的承诺。

下游 Agent 不自动继承根的全部授权。内置 executor 只继承本批精确 `CanvasWorkGrant`；客户自建子 Agent 首版不自动挂载画布写工具。后续授权子级必须核验真实父子关系，并取父授权与本批范围的交集。

同一预设的多个会话各自授权。相同 presetId、名字、prompt 或 Skill 不共享权限。

这里约束的是插件提供的受控接口。当前Harness仍为实例owner边界；客户预设如果另外拥有终端、任意文件工具或owner认证凭据，它们的权限由宿主自己的策略控制。本接口不能把同一操作系统用户下的其他工具变成多租户隔离沙箱。首版不向这些工具追加权限，也不把插件grant当作它们的认证。

## 5. 权限矩阵与准入

最终权限是以下集合的交集：

```text
当前指令注册表
∩ 当前挂载配置允许的能力
∩ 原生工具作用域允许的能力
∩ 用户对当前会话/画布批准的能力
∩ 本批精确命令与资源范围
∩ 当前有效的 epoch、版本和领域前置
```

| 权限 | 首版外部预设 | 授权依据及限制 |
| --- | --- | --- |
| `capability.read`、`session.read` | 开放 | 只查自己的可用工具、授权状态和限制 |
| `catalog.read` | 挂载时显式启用 | owner目录的 ID/名称/归档/目录 revision；不读画布正文或素材 |
| `canvas.read` | 用户批准后开放 | 指定画布的有界节点、素材和任务摘要；也可单独只读授权 |
| `receipt.read` | 开放本会话自己的记录 | 历史操作元数据，不因 edit 撤销而丢失，不借此读取当前图 |
| `node.create-draft` | 用户 edit 授权后开放 | 现有三类生成节点；不写模型/生成参数，不发任务 |
| `node.update-layout` | 用户 edit 授权后开放 | 有权限的节点标题和位置；不改素材/任务身份 |
| `node.update-draft`、`reference.attach` | 用户 edit 授权后开放 | 未选模型的草稿；提示词和引用同次保存 |
| `canvas.present` | 在有效授权范围内开放 | 展示本会话已授权画布；不获取控制权，不改持久 viewport |
| `canvas.create`、`canvas.update-catalog` | 首版不开放 | 后续独立权限；内置主级原能力不受影响 |
| `media.import`、`media.cross-canvas-import` | 首版不开放 | 后续分别核验用户附件和精确源画布/asset/hash |
| `model.select`、`node.prepare-generation` | 首版不开放 | 后续用真实用户选型，复用模型族/用途/场景前置 |
| 图片/视频生成提交 | 不开放 | 保持用户检查并点击生成 |
| `tts.submit` | 首版不开放 | 将来另核一份真实音频、原文、新文本及精确数量授权 |
| 删除、整图替换、任意终端/文件/密钥/配置/任务重试 | 不开放 | 无隐式管理员权限或原始 HTTP 兜底 |

纯文本对话模型可以读取摘要、移动和改名、准备草稿。需要实际看图时才核验模型图片输入和素材读取能力；接口不得为全部外部工具安装内置预设的全局多模态模型限制。

## 6. 接口总览和统一规则

建议工具前缀使用 `canvas_api_`，避免与原内置 `canvas_*` 名称冲突。所有参数根为 object；动作分支的必填/禁止字段由同源 Schema 校验。这里用 `?`表示可选字段。

| 工具 | 输入 | 输出/作用 |
| --- | --- | --- |
| `canvas_api_capabilities` | `{}` | 当前契约、支持/可见/有效权限、限制与 Skill 版本 |
| `canvas_api_session` | `{}` | 本会话授权、活动画布、control、实际画布活动 |
| `canvas_api_catalog` | `{query?, cursor?, limit?}` | 挂载允许时分页读取 owner 目录 |
| `canvas_api_access` | `{requestId, canvasId, mode, reason?}` | 申请指定画布 read/edit；由宿主处理用户授权 |
| `canvas_api_open` | `{requestId, canvasId}` | 请求原画布 UI 展示；不新建、不授权、不抢控制 |
| `canvas_api_inspect` | `{canvasId, view, nodeIds?, assetIds?, cursor?, limit?, bodyRef?, start?}` | 分页列表、精确详情或正文片段；附 snapshot |
| `canvas_api_execute` | `{requestId, canvasId, expectedEpoch, snapshotId, baseRevision, action, commands, executionMode?}` | 完整只读预检，或受控执行精确草稿操作 |
| `canvas_api_operation` | `{requestId, action, cursor?, limit?}` | 查询或取消本会话自己的原请求 |
| `canvas_api_release` | `{requestId, canvasId, expectedEpoch}` | 本会话正常交还自己的画布，不撤销用户长期批准 |

统一规则：

1. 首版不是公开 HTTP 服务；通过预设局部工具调用共享服务。后续 MCP 也使用同一逻辑方法。
2. UUID用于 requestId、operationId、canvas/node/asset 身份；`snapshotId`、`bodyRef`、cursor为宿主生成的不透明引用。禁止通过修改引用字符串换对象。
3. 默认所有对象 strict，未知字段拒绝。字符串边界和坐标有限数等规则从原契约导出；标题≤160字符、prompt≤32000字符。
4. 写入只接受明确的一个 canvasId；跨画布操作另设能力。每批每项 operationId唯一，不能与原图中其他对象占用的 ID 冲突。
5. 返回结构统一为成功 envelope 或错误 envelope；领域执行的 partial/failed也是可查询的成功回执，不借 HTTP 成功状态宣称执行完成。
6. 输出白名单 DTO，不透传 `WorkspaceState`、Asset locator、完整 PublicModel 或任务原始请求。密钥及掩码、credentialRef、对象路径、签名 URL和供应商原始错误不返回。
7. 列表默认50、最多100项，并受 UTF-8 JSON 8KiB输出预算约束；一页不足以装下的内容使用正文引用，不能静默截断。
8. 配额采用同一个宿主配置和全局资源账本；外部入口不能获得另一份4实例/存储/提交额度。

```typescript
type ApiSuccess<T> = {
  ok: true;
  apiVersion: "1.0";
  data: T;
};
type ApiFailure = {
  ok: false;
  apiVersion: "1.0";
  error: {
    code: string;
    message: string;
    phase: "admission" | "preflight" | "execution" | "recovery";
    nextAction:
      | "request-access" | "inspect" | "query-original"
      | "correct-input" | "stop";
    notStarted: boolean;
    commandIndex?: number;
    fields?: string[]; // 字段名；不含秘密值
  };
};
```

## 7. 能力发现与会话查询

能力响应区分产品支持、该预设可见、用户有效授权，避免 Agent 将“支持这个工具”当作“已有写权限”。

```json
{
  "ok": true,
  "apiVersion": "1.0",
  "data": {
    "pluginVersion": "0.2.172",
    "contractFingerprint": "<由当前实现生成>",
    "supportedCommands": ["canvas_create_node", "canvas_update_node"],
    "visiblePermissions": ["canvas.read", "node.create-draft", "node.update-layout", "reference.attach"],
    "effectivePermissions": [],
    "limits": {"commandsPerBatch": 100, "maxOutputBytes": 8192},
    "skill": {"name": "canvas-api-operation", "version": "<随实施包生成>", "sha256": "<正文哈希>"}
  }
}
```

版本值仅示范当前基线，实施包必须报告自己的真实版本。`session`响应只描述调用者，可返回：

```typescript
{
  eligible: boolean;
  approvals: Array<{
    canvasId: string;
    read: "granted" | "revoked";
    edit: "not-granted" | "granted" | "suspended" | "revoked";
    authorityVersion: number;
  }>;
  activeCanvasId: string | null;
  control: CanvasControl | null;
  activity: {
    queued: number;
    executing: number;
    committing: number;
    lastRequestId: string | null;
  };
}
```

会话查询不通过任意 sessionId查询别人；全页和侧栏的 owner UI 可以独立查询当前授权者摘要。原 `agent-session.preset`保持旧接口语义，对外增加新 DTO，不直接把该布尔值改成“任何画布预设”而触发原模型选择器限制。

## 8. 用户授权申请

`access.mode`为 `read | edit`。read授权不锁画布、不显示操作水印；edit同时提供本会话的读取批准，但获取写控制权推迟到真实执行。

宿主的确认内容固定展示：真实预设名、目标画布名、只读或草稿编辑范围、授权有效于当前会话、可随时人工接管。标题按纯文本渲染；模型提供的 `reason`仅补充说明，不能扩大范围。

准入顺序：

1. 核验真实调用者、受信挂载、工具作用域、当前owner可访问目标。
2. 先查询原requestId和精确输入；已接受/拒绝的请求沿原回执，不重复弹窗。
3. 已有同会话、同画布、同范围的有效批准就复用，不再次询问。
4. 需要新批准时，由原生用户问题或用户在原画布按钮的明确操作产生授权。禁止模型传 `confirmed:true`、把 prompt/网页或第三方消息解释成确认。
5. 答案返回时复验调用取消、真实会话、挂载代际、目标存在性、范围和目标控制变化；待答期间别人取得控制权时不能强行覆盖。
6. 首次 edit批准记录为granted；此时control仍可为manual。真实写入时再争取控制权。

同一scope同时最多一个待答权限问题；相同requestId合并，冲突请求返回 `ACCESS_REQUEST_PENDING`。建议待答问题上限5分钟，属于可配置设计默认；超时或取消不授予权限。待答问题消失只取消这一条画布问题，不取消客户Agent其他问题或整个会话。

人工接管后 edit为suspended。本轮未结束的客户Agent不能自己连续重新请求权限；只有新真实用户轮次或用户主动点击“交给 Agent”才允许新的授权申请。同requestId拒绝结果不能通过更换reason或目标复用。

## 9. 目录与页面打开

`catalog`只在受信挂载显式配置 `catalog.read`时开放。query≤1000字符，返回真实目录ID、名称、归档及目录revision。cursor绑定owner、查询/过滤条件与目录revision；目录变化返回 `CATALOG_CHANGED`，重新首查。目录权限不产生其他画布正文或媒体读取权。

`open`要求该画布已有本会话read批准。只产生原生画布展示意图；没有可见窗口时返回 `presentation.status="deferred"`。页面打开成功不意味着edit授权，也不会自动抢走其他会话控制。

read状态下的open使用独立只读导航投影，不调用要求mode=agent的原写操作意图。仅在匹配的可见会话窗口请求原画布页展示；切到其他会话后不强制拉回，不显示操作水印或光标。内置write意图保持原匹配规则。

首版 `open`只接受真实canvasId，不接受name用于新建。内置主级的原 [canvas_open](../adr/0124-main-canvas-cru-and-safe-switching.md)继续支持原有新建/切换语义；只是共享底层目录、授权及呈现原语。

## 10. 有界读取、快照和素材身份

`inspect.view`为 `list | detail | content`：

| view | 字段 | 行为 |
| --- | --- | --- |
| `list` | cursor/limit；其余选择字段禁止 | 节点摘要、素材/任务数量及当前control/revision；不返回全图 |
| `detail` | nodeIds和/或assetIds，至少一类、每类≤100；cursor/limit可续页 | 精确节点字段、直接上下游摘要、对应实际输出与参考来源；越界拒绝 |
| `content` | bodyRef与start；其他选择字段禁止 | 从0开始，每页最多2000个UTF-16代码单位的正文 |

detail可以读取prompt、当前普通参数和模型公开能力；较大值返回 `bodyRef/length/sha256`。返回清楚标明当前输出、提交历史输出和原任务参考来源，不把最上层图片或当前连线当作历史生成依赖。

`snapshotId`绑定真实会话、挂载代际、canvasId、读取批准版本、graphRevision、control epoch、已读节点/素材集合和实际资源指纹。每会话最多保留16份快照；淘汰的快照返回 `SNAPSHOT_EXPIRED`。它不是全图写授权。

正文引用和cursor仅在当前会话、当前批准以及原快照修订仍有效时可用；图变化返回 `SNAPSHOT_STALE`，不能混合不同版本的分页。正文按原单位返回start/end/next，不能凭截断预览改写完整prompt。

同一次detail分页系列共用一个snapshotId，宿主只将已经实际返回的节点/素材记入已读集合；接纳execute时冻结这个集合。list摘要不满足修改prompt的完整读取条件。需要替换已有长prompt时，须完成原正文分页读取；分段时避免拆开UTF-16代理对，并按实际8KiB输出预算缩小当页长度。

写入范围要求：

- 已有目标节点、参考源节点和asset必须出现在本批引用的snapshot已读集合内。
- 同批将新建的草稿可以作为后续修改目标，必须是本批前序确定的新operationId；不能作为还没有生成结果的素材来源。
- asset必须来自所给source节点实际绑定或真实任务输出，且文件ready；原assetId/sha256及来源关系在派发和写入时复验。
- 读取直接邻接摘要不授予邻接节点写权；需要修改该节点时先读取它的detail。
- 只读摘要不意味着模型已经看过图片、听过音频或看过视频。实际看图接口属于后续能力。

## 11. 执行请求与命令字段

`execute.action`为 `preflight | commit`；`executionMode`为 `auto | serial`，默认auto。命令名沿用原始执行契约，对外注册表投影允许的字段和权限。首版不提供独立低层连线命令；连线通过create/update的references与prompt同次保存，避免连线与素材标签不一致。

| 命令 | 首版输入 | 默认与拒绝规则 |
| --- | --- | --- |
| `canvas_create_node` | `{operationId, kind, title, prompt?, position?, references?}` | prompt默认空；position省略使用原布局服务；kind来自 `CREATABLE_NODES`中明确对外开放项 |
| `canvas_update_node` | `{operationId, nodeId, patch, references?}` | patch必须非空；允许title/position；prompt只允许未选模型且无正式领域意图的草稿 |

首版禁止modelId、params、selectedResultId、referenceExclusions、sceneRef和propRef。图片/视频草稿modelId和params为null；语音草稿使用原默认TTS参数。不能把设置成null或省略用途解释成“清除已有正式计划”。

references沿用 `{source, assetId}`；宿主从snapshot绑定实际sha256和来源指纹。每项参考必须在prompt使用真实 `{{asset:UUID}}`并说明用途；既有连线不因references省略而删除。首版图片/视频草稿可挂接参考；语音草稿的音频连接与reference_text准备一起留给后续音频能力，避免绕过原真实原文检查。语音prompt不能包含素材token。

例子：把已读产品图接到新视频草稿，再移动一个已读节点。例中UUID是示例，实际调用必须来自当前读取回执；新节点operationId由调用方创建一个未使用UUID。

```json
{
  "requestId": "70000000-0000-4000-8000-000000000001",
  "canvasId": "10000000-0000-4000-8000-000000000001",
  "expectedEpoch": 4,
  "snapshotId": "<detail回执中的快照ID>",
  "baseRevision": 12,
  "action": "commit",
  "executionMode": "auto",
  "commands": [
    {
      "tool": "canvas_create_node",
      "input": {
        "operationId": "20000000-0000-4000-8000-000000000002",
        "kind": "video-generation",
        "title": "产品广告草稿",
        "prompt": "保持参考产品外观：{{asset:30000000-0000-4000-8000-000000000001}}，用它作为产品一致性参考。",
        "position": {"x": 600, "y": 200},
        "references": [
          {
            "source": "20000000-0000-4000-8000-000000000001",
            "assetId": "30000000-0000-4000-8000-000000000001"
          }
        ]
      }
    },
    {
      "tool": "canvas_update_node",
      "input": {
        "operationId": "40000000-0000-4000-8000-000000000001",
        "nodeId": "20000000-0000-4000-8000-000000000001",
        "patch": {"position": {"x": 120, "y": 200}}
      }
    }
  ]
}
```

每批最多100项、UTF-8请求正文≤256000字节，超过时拒绝而不自动截断。此字节限制是对外契约，现有内置批次的旧序列化限制保持其兼容语义。不得用许多外部批次绕过同一scope预算。

## 12. 预检、精确授权和执行顺序

`preflight`是可选的只读预览；`commit`始终再次执行完整预检。预检不授予写权限、不获取控制权、不占模型/执行名额、不保存场景意图，也不消费requestId/operationId。

commit的顺序：

1. 核验真实身份、挂载、取消和读取历史回执的资格。
2. 查原requestId：同一已接受精确输入返回原结果或当前进度；同进程原Promise可合并等待；不同输入返回 `REQUEST_REUSED`。
3. 核验用户edit批准、snapshot有效性、expectedEpoch与baseRevision、已读目标和真实参考。没有edit批准时返回 `ACCESS_REQUIRED`，不隐式弹窗。
4. 在shadow graph中按原顺序演算全部命令，使用原节点工厂、图/引用/用途校验。任一前置不合法，整批不开始；返回commandIndex和字段名。
5. 进入授权/控制短队列，再次校验；目标由另一根控制则返回busy，不在后台等待并抢走它。
6. 在目标为manual且本会话edit批准有效时，取得写控制并增加epoch。已有同根活动控制可复用；生成交接或人工接管的暂停批准不能被此步骤恢复。
7. 在独立请求索引中原子记录该请求已接受和精确授权元数据，冻结命令意图及资源指纹，绑定新的 `CanvasWorkGrant`。每个实际命令进入执行前再核验。
8. 由原资源调度器安排执行。共享资源冲突排队；得到名额时再次检查取消、epoch和资源指纹。
9. 每项调用共享执行服务，经原图事务保存；提交时再次核验。逐项保存实际mutation与回执，然后发committed事件。
10. 全部命令结算，撤销该WorkGrant、释放资源和光标，返回逐项结果。当前会话无剩余画布工作时，按正常交还策略释放control。

预检失败返回notStarted=true，未绑定执行ID，可修正前置后再次提交。已accepted/queued的请求已绑定精确输入，不能改参数；查询失败、取消或中断记录后，以新批次处理真实未完成项。

control登记与新请求索引不是跨文件原子事务。索引保存失败时不能启动命令；若control仍属于此次接纳，应撤销本次激活并结算失败，不能覆盖后来已发生的接管。任何等待持久保存的步骤之后，必须重新核验epoch、authorityVersion和取消，迟到成功不能恢复写资格。

普通命令的revision由顶层baseRevision派生给原内置契约，不接受子级自行改创作参数。宿主只允许推进本批自己的事务修订；独立已接受批次之间仅在所有相关资源指纹未变化时重基。进入批次前baseRevision过期仍拒绝。

没有整批事务承诺：一批是若干可审计的原子操作。create/update中的节点与references是同次事务；若第3项失败，前2项真实成果保留，不执行未经重新确认的自动回滚。只有明确独立的全部新建项默认按原规则并行，混合操作和同批目标依赖保持顺序；显式serial不被改变。

外部调用可以由宿主确定性执行运行直接调用内核，不必额外启动一个LLM或复制客户上下文。内置executor仍由真实子Agent调用原工具适配器，使用同一内核和精确授权。对外运行不冒充内置main、executor或专业子身份。

## 13. 回执、幂等和中断恢复

回执示例：

```typescript
{
  requestId: string;
  inputHash: string;
  status:
    | "queued" | "running" | "completed" | "partial"
    | "failed" | "cancelled" | "interrupted" | "unknown";
  completed: boolean;
  admittedEpoch: number;
  baseRevision: number;
  finalRevision: number | null;
  items: Array<{
    operationId: string;
    tool: string;
    status:
      | "not-started" | "queued" | "running"
      | "committed" | "no-change" | "failed"
      | "cancelled" | "unknown";
    nodeIds: string[];
    assetIds: string[];
    committedRevision?: number;
    mutationId?: string;
    code?: string;
  }>;
  presentation: {
    status: "presented" | "paused" | "deferred" | "failed";
  };
}
```

`completed=true`只在100%命令具有真实committed/no-change回执时成立。items始终原命令顺序；较大items通过operation接口分页，每页同样受8KiB预算。正文、prompt和原始请求不混入摘要。

### 13.1 幂等键

新对外请求索引使用 `providerId + stableRootSessionId + requestId`，记录目标canvas和完整规范输入哈希；不包含本次易变callId。哈希包含api major、canvasId、snapshotId、baseRevision、expectedEpoch、executionMode和命令原序/全部创作字段。JSON键序不影响规范哈希；省略字段先按明确默认值规范化，不能偷偷删除有创作意义的字段。

`preflight/commit`这个执行方式字段不进入命令意图哈希；preflight不建立请求索引。commit首次接受后，原expectedEpoch/snapshotId/baseRevision不可改写；原请求重读先查回执，再决定是否需要当前写权限。查询回执不恢复旧WorkGrant。

原mutationId和内置ledger键不变。新父请求索引引用原operationId及原mutation回执，不能重命名旧命令/节点或改变旧哈希。若ID已经用于不属于本调用者的旧操作，不把旧结果当作本次成果。

### 13.2 图事务与sidecar的恢复缝隙

原图事务和授权sidecar不是一个跨文件事务，需要明确处理“图已经提交，但最终工具回执没写完”的情况：

1. 每项派发前保存该项的精确规范命令、当次实际revision、mutationId和计划mutation requestHash。
2. 原图事务继续在同次SQL事务写原canvas_mutations行和图变化。
3. 正常结束时将真实回执关联到原父请求。
4. 进程故障后，先用精确canvas/mutationId查询原事务行并验证requestHash；匹配则恢复该项committed元数据，不重执行。
5. 不匹配返回 `RECEIPT_MISMATCH`并阻止后续；未得到确定数据库结果时标unknown，不能仅凭“当前存在同名节点”判断成功。
6. 没有SQL回执且确认旧运行已结束时，记录interrupted及真实未提交项；仍不自动重派旧批次。后续使用新批次，只列已核对未完成项。

新增外部索引使用独立原子sidecar，受原Store进程锁保护；不修改旧ledger格式、DDL或历史主表行。该文件的损坏只关闭外部接入和相关未结算运行，内置/手动是否可用由各自原守卫判定。

### 13.3 查询与取消

`operation.action="get"`按原requestId返回本会话自己的状态和逐项回执；status未知不意味着允许重试。edit被暂停或撤销后，自己的历史receipt.read仍可返回已发生的元数据，但不能附带当前图、prompt或新素材正文。

`operation.action="cancel"`只取消这个请求下未进入提交点的画布命令，属于同一调用者的请求才可取消。取消不撤销其他批次的长期批准，也不取消客户Agent其他工具调用。重复取消返回原结算状态；已完成返回completed，不伪装成cancelled。

预检拒绝尚未建立持久请求时，`operation.get`返回 `OPERATION_NOT_FOUND`和notStarted=true。授权申请的拒绝回执与执行回执使用独立命名空间；授权拒绝同ID不重复提问。

### 13.4 错误码与下一步

以下为建议公共错误码，适配器可以保留原宿主错误码作为不含秘密的causeCode；不能凭错误文案猜成功。

| 公共code | 建议HTTP映射 | nextAction | 行为 |
| --- | --- | --- | --- |
| `ACTOR_UNTRUSTED` / `CAPABILITY_DISABLED` | 403 | stop | 调用身份或挂载无效，不注册成内置角色 |
| `ACCESS_REQUIRED` | 403 | request-access | 请求用户对指定画布授权，不执行 |
| `ACCESS_DECLINED` / `ACCESS_REQUEST_EXPIRED` | 403 / 408 | stop | 本次没有授予权限，不自动重复提问 |
| `ACCESS_REQUEST_PENDING` | 409 | stop | 原问题仍待答，等待原结果 |
| `CONTROL_REVOKED` | 409 | stop | 本轮停止画布写入；新授权不能来自旧排队调用 |
| `CANVAS_BUSY` | 409 | stop | 另一根控制；用户处理交接，不自动抢占 |
| `GRAPH_CONFLICT` / `RESOURCE_CONFLICT` | 409 | inspect | 重读并评估真实变化，已开始批次先查回执 |
| `SNAPSHOT_STALE` / `SNAPSHOT_EXPIRED` / `CATALOG_CHANGED` | 409 | inspect | 不混用不同版本分页或旧引用 |
| `INPUT_INVALID` / `REFERENCE_INVALID` / `COMMAND_NOT_SUPPORTED` | 400 / 422 | correct-input | 未开始时可修输入；不删字段或换ID绕过前置 |
| `REQUEST_REUSED` | 409 | query-original | ID已绑定其他输入，查原记录，不能覆盖 |
| `OPERATION_NOT_FOUND` | 404 | correct-input | 核对自己的原ID；仅已确认未接受时notStarted=true |
| `SKILL_UNTRUSTED` / `POLICY_STALE` | 409 | stop | 核对方法/包或当前语义，旧批不得换方法继续写 |
| `LIMIT_EXCEEDED` / `STATE_FULL` | 413 / 429 | correct-input | 拆分合理批次或由用户整理记录，不清未结算项 |
| `COMMIT_OUTCOME_UNKNOWN` | 503 | query-original | 已进入提交区间；保持写入关闭，先核原mutation |
| `RECEIPT_MISMATCH` | 409 | stop | 不采纳冲突回执，不自动重派 |

HTTP列是未来传输映射，首版原生工具按同一envelope返回；MCP届时将工具拒绝映射为isError并保留code。notStarted来自接受/提交事实，不是按HTTP码推断：即使返回503，也可能已经提交。

## 14. 用户批准、control和执行运行的生命周期

三个状态轴独立：

| 状态轴 | 谁拥有 | 状态及含义 |
| --- | --- | --- |
| 用户批准 | 授权服务 | read授予/撤销；edit未授予/授予/暂停/撤销 |
| 写control | 原控制服务 | manual或agent，以及原sessionId/epoch；短期撤权结算状态只在运行时投影 |
| 精确运行 | 执行服务 | queued/running/committing/settled；每批独立WorkGrant |

```mermaid
stateDiagram-v2
    [*] --> 未授权
    未授权 --> 已批准空闲: 用户批准指定画布
    已批准空闲 --> 执行中: 实际画布调用通过预检
    执行中 --> 已批准空闲: 批次全部结算并正常交还
    执行中 --> 编辑暂停: 用户人工接管
    已批准空闲 --> 编辑暂停: 用户禁止当前会话继续写
    编辑暂停 --> 已批准空闲: 新真实用户授权
    已批准空闲 --> 已撤销: 彻底撤权或会话关闭
    执行中 --> 已撤销: 卸载或授权身份失效
    编辑暂停 --> 已撤销: 彻底撤权
```

### 14.1 外部预设的默认策略

- 正常释放：最后一个画布请求结算后自动交还manual并增加epoch；已有read/edit批准保持。下一次由实际画布工具调用取得control，不能因客户Agent通用running、任意发消息或10秒空闲而自动取得。
- 编辑暂停：人工接管立即暂停edit并增加authorityVersion/epoch，取消画布WorkGrant和待答画布问题。已有独立read批准保持；恢复edit需新真实用户授权。
- 彻底撤权：同时撤销read/edit与正文/快照引用；只能保留本会话历史回执元数据，不再读取当前内容。
- 新一轮正常继续：先读取当前快照。已有批准未暂停且同根同画布时不重复提问；新canvas调用通过预检后才重新取得control。
- 当前工具仍在运行但客户Agent停止：取消相关未提交画布运行，按实际回执结算并释放control。
- 预设切换、实际挂载身份失效或宿主重启：内存批准和WorkGrant失效，旧UI/旧Promise不得恢复授权。恢复时重新授权，不从聊天里的“同意”重建。

外部批准不使用固定的短空闲TTL，避免思考和长任务中途被时间阈值撤销。内存对象受会话生命期、有限快照/请求数量和显式撤权限制，避免变成永久全实例权限。

### 14.2 保持内置行为

内置主级的真实新用户消息恢复、原10秒空闲策略和阶段交接作为 `builtin`策略保留，继续受原用户消息、epoch、取消和生成交接守卫约束。它们不是共享内核的默认权限恢复方式。

内置执行Agent只读原获授资料并按原commands写入；内部结束后销毁WorkGrant。共享服务的提取不改变已启动原批次、历史角色、阶段ID或原付费任务。

### 14.3 事件处置表

| 事件 | 用户批准 | control/运行 | 页面行为 |
| --- | --- | --- | --- |
| 只读查询 | 保持read | 不取得write control | 不显示操作水印或光标 |
| 执行接纳 | 同画布edit必须有效 | 获得/复用control，新建精确WorkGrant | 只读状态生效，开始真实操作呈现 |
| 批次结算且无其他画布工作 | 保持批准 | 正常释放control，旧WorkGrant结束 | 结束跟随/光标，回人工可编辑 |
| 只暂停视角 | 保持批准 | 不撤写权、不取消运行 | 停止跟随；依原规则可恢复 |
| 用户人工接管 | read保持，edit暂停 | epoch增加，停止未提交工作并结算in-flight事务 | 原按钮进入接管结算，确定结果后可编辑 |
| 用户彻底撤销画布访问 | read/edit撤销 | 同步撤权，清运行及读取引用 | 清操作呈现、停止读取 |
| 某一外部请求取消 | 其他批准保持 | 只取消该请求；其他同根运行可继续 | 清对应运行光标，不清别人 |
| 用户切到另一聊天会话 | 原批准保持 | 已授权旧工作不因页面切换自动重派/夺权 | 新会话不继承授权，不强制拉回旧画布 |
| 隐藏侧栏/页面或浏览器刷新 | 同宿主批准保持 | 已授权运行继续；无UI也可结算 | 重连读当前状态，不重播旧动作 |
| 客户要求改为另一目标画布 | 新图另核授权 | 新图busy先拒绝；取消旧图画布运行并结算后切换 | 用实际新画布control，不混用旧事件 |
| 宿主重启/插件卸载 | 运行批准全部失效 | 原control按原规则回manual、epoch增加；旧运行interrupted | 不自动执行或重新生成 |
| 模型/能力配置变化 | edit批准不自动扩大 | 受影响正式清单/方法快照失效；布局独立检查 | 提示核对受影响项 |

首版切换操作目标通过新的access/execute流程，不将“用户在页面浏览其他画布”解释为允许客户Agent切换目标。每个根同时最多一张写控制画布；跨根争用不排队抢control，用户需先明确交接。

## 15. 人工接管、取消与数据库提交的确定边界

接管发生时，宿主按以下顺序处理：

1. 同步标记edit暂停/撤权，增加authorityVersion和control epoch，阻止所有尚未越过提交点的旧写入。
2. Abort相关CanvasWorkGrant，移除排队命令，取消相关待答画布问题，立即使旧operation/UI事件失效。
3. 只处理该画布的运行集合，绝不调用客户根Agent的通用cancel；客户其他工具和工作继续。
4. 等待已经交给数据库的事务得到成功或失败结果，写入/核对原回执。
5. 取得最新图版本并保存交接摘要。完成上述结算后，接管API返回manual、当前revision和实际部分回执；人工编辑再开放。

当前Store在 `beforeCommit()`之后同步调用 `db.batch()`，由Worker执行原SQL事务。对首版采用以下明确的线性化定义：

> 最后一次授权检查至 `worker.postMessage()`之间不允许await。该消息发送是写入进入不可取消提交区间的边界。之后的事务若成功，属于接管前已接纳的写入，必须返回committed；若失败，返回真实错误。接管确认之后，不得再有旧epoch的新提交。

这不保证“用户按下按钮的同一毫秒数据库不再变化”。保证的是：接管先阻止新提交，接管回执等待旧提交结算，用户接到确定的新版本再编辑。不得用读取AbortSignal或在结果返回时抛取消错误来掩盖已经提交的事实。

`revoking/committing`是有界运行时状态，不改原持久CanvasControl的mode枚举。此短窗口页面仍只读；如果数据库失联导致事务结果unknown，保持接管结算提示和写入关闭，不能贸然开放人工写入或自动回滚。

运行时结算屏障必须同时接入原HTTP人工写入守卫和新的工具写入守卫，不能只禁用页面按钮。control已经标manual但仍revoking时，人工graph写入也被拒绝；待旧事务结算、最新revision确定后才开放。

多图切换同样先结算旧画布不可取消区间，释放旧控制，再激活新控制。新目标busy/无授权时不得先释放旧画布后宣称切换成功。

### 15.1 owner页面控制接口

工具只申请授权，用户真正批准/接管/撤销走Harness原owner认证页面链路。以下是建议新增路由，不是当前已存在接口：

| 接口 | 输入 | 宿主校验与结果 |
| --- | --- | --- |
| GET `/api/canvas/v2/operator-session` | 原生sessionId | owner认证；核验真实绑定和实际挂载，返回当前会话批准/活动摘要 |
| POST `/api/canvas/v2/operator-control` approve | `{action:"approve", requestId, sessionId, canvasId, mode:"read"或"edit", expectedEpoch, revision}` | UI先flush；真实会话/工具提供者、目标存在/版本、当前epoch复验，权限集合由宿主固定推导 |
| POST 同路径 takeover | `{action:"takeover", requestId, canvasId, expectedEpoch}` | owner可接管当前实际操作者；epoch不同拒绝旧页面操作；按本节结算后返回最新manual/revision |
| POST 同路径 revoke | `{action:"revoke", requestId, sessionId, canvasId, authorityVersion}` | 撤销该会话对应批准；版本不同拒绝，防止旧页面撤掉新批准；结算相关运行并清读取引用 |

页面sessionId由原生当前会话获得，但owner本身有权选择真实会话；模型工具接口仍禁止自行提供sessionId。approve只批准有限范围，不立即长期锁住空闲画布。当前原 `agent-control`路由为内置流程保留兼容；新owner路径和旧路径调用同一控制服务，取消范围由真实操作者策略决定。

授权问题的原生答案调用同一个内部approve方法，带宿主自己持有的确认票据。票据冻结canvas、mode、会话、挂载代际及提问时版本；迟到答案、已取消问题和修改参数拒绝。用户按钮操作不需要先由Agent创建问题。

owner请求requestId绑定action和精确原输入，原成功回执优先，防止重复接管或重复增epoch。公共 `release`只交还调用者自己持有的control；旧epoch不能释放别人的新control。彻底revoke不作为可供模型自授/自改范围的工具。

## 16. 模型、领域方法与付费授权的独立生命期

模型选择不等于画布写权，画布edit批准也不等于生成批准。

| 对象 | 绑定 | 保留/失效 |
| --- | --- | --- |
| 用户图片/视频型号与供应商确认 | 真实会话、画布、具体approvalId/模型能力指纹 | 同根同图正常交还或人工接管保留；换图/卸载/主动换型/配置能力变化失效 |
| 图片用途 | 真实原节点与已批准用途 | 不能因外部调用省略用途而绕过；相关节点已正式计划时首版只允许布局修改 |
| 方法加载 | 本操作所需Skill身份/正文/资源哈希 | 新批按当前受信清单加载；旧批固定快照，失效时停止受影响写入 |
| 视频无声依据 | 最新真实用户、精确节点集合和epoch | 接管/换图/新epoch失效；无音频参考不等于允许静音 |
| TTS生成批准 | 真实参考音频/sha256、真实原文、新朗读文本、节点及精确数量 | 一次精确请求；更换输入或目标不复用；首版无提交入口 |
| WorkGrant | 命令原意图、资源、版本与epoch | 运行结算或撤权立即失效，不从历史恢复 |

后续开放正式准备时，先追加select_model与prepare-generation权限及工具，复用现有原生选型和 [ADR-0108](../adr/0108-model-first-planning-and-family-prompt-skills.md)、[ADR-0116](../adr/0116-multiview-assets-and-panorama-model-requirements.md)、[ADR-0118](../adr/0118-parent-scene-provenance-and-panorama-coverage.md)、[ADR-0123](../adr/0123-prop-necessity-selection-before-asset-generation.md)的真实领域前置。

对于有正式模型、用途、场景或物品意图的已有节点，公共草稿接口只开放标题/位置；省略imagePurpose、删除模型字段、换外部预设或换requestId不得降级成无前置草稿。内部专业方法仍由原角色按真实批次使用；给外部方法提供所需证据能力时应逐项设计，不复制整个专业资料库授权。

后续TTS遵守 [ADR-0126](../adr/0126-fishtts-audio-reference-only.md)：一份真实参考音频、reference_text为真实原文、prompt为新文本，无reference_id和素材token。图片/视频仍用户点击生成，不能通过开放一个通用generate操作改变此规则。声音预设查找仍暂停。

## 17. UI事件契约及同源呈现

页面必须消费共享服务的真实执行事件。客户预设的“我正在操作”文本不设置watermark、只读或光标；客户Agent通用running也不延长画布control。

| 事件 | 产生时机 | 页面用途 |
| --- | --- | --- |
| control.changed | 真control/epoch变化 | 只读、授权者摘要与接管按钮 |
| operation.started | 实际命令获得执行资格开始准备 | 节点定位、实际运行光标、编辑动作 |
| operation.committing | 越过提交点 | 保持操作期间状态，接管时等待该项结果 |
| operation.committed | 原事务及mutation回执确定 | 当前revision和节点高亮更新 |
| operation.failed/cancelled | 确定失败或未提交取消 | 对应运行停止，不伪装成功 |
| run.ended | 本运行全部结算 | 独立移除本运行光标 |

所有事件绑定真实rootSessionId、canvasId、epoch、requestId、operationId及单调sequence。内置原事件/历史记录不迁移；新外部投影采用独立versioned DTO，并在客户端转换为共用呈现状态。

内置运行保留真实childId和executor角色。外部确定性运行记录实际调用Agent身份及runtimeExecutorId，并明确actorKind为host-operation；它不是新建的模型Agent，不伪造childId、角色或协同胶囊。光标外观和交互共用，但只在该运行实际操作所属画布时出现。

操作watermark与跟随需要同时满足：当前有效写control、匹配画布/会话/epoch、有实际画布执行活动、当前视图可见。用户暂停跟随时保留只读状态，按原交互策略停止视角抢夺。只读inspect和等待用户授权不算写入活动。

外部活动只用queued/executing/committing等画布运行事实；复用客户端时要拆开其目前使用的原生会话running与画布运行状态，避免客户Agent查资料时仍显示画布操作中。

浏览器刷新/SSE断线后，读取当前control、最新graphRevision和仍活跃运行；baseline不播放历史started/committed动画。只有当前epoch的真实活动恢复光标。缺少事件或sequence出现缺口先重读状态；不由重连触发execute。

`presentation.deferred/paused/failed`不改变图事务回执或completed。无可见窗口允许原授权操作结算；不能因为页面没显示而重新创建节点。根整体浮动Agent空间保持当前暂停状态，本设计不重新挂载它。

## 18. 后续MCP接入边界

MCP是共享接口的协议适配，不直接将owner HTTP路由变成全能服务器。默认只考虑本机连接；远程公开和多用户ACL不属于首版。

MCP身份必须由受信认证和宿主登记形成 connection→operator→画布批准映射。客户端自报agentName/sessionId/role不能作为权限；授权凭据在连接认证层处理，不进入工具arguments或模型上下文。

连接断开时：立即停止该连接未提交画布工作并结算已过提交点的事务，暂停edit和释放control。重新连接先核验同一已认证操作者并仅查原回执；是否重新授权写入通过明确新申请决定，断线不会重放旧命令。存在多个Agent共享MCP连接时必须提供受信调用归属隔离，不能只靠一个连接ID区分所有Agent。

MCP协议的sessionId用于协议关联，不能与CanvasControl中的真实操作者身份混用。未来UI按宿主登记的实际操作者绑定当前画布展示；没有原生Harness会话时使用专用运行时操作者DTO，不能伪造存量会话或改写历史控制身份。

MCP认证与取消语义、Harness实际配置方式是独立待验证项；验证之前不生成“可安装的MCP配置示例”或承诺某个SDK包已可用。

## 19. 版本、Skill和更新维护

每项能力的单一注册表至少包含：

```typescript
{
  name: string;
  inputSchema: unknown;
  outputSchema: unknown;
  permissions: string[];
  availability: { builtin: boolean; publicApi: boolean };
  introducedIn: string;
  semanticsRevision: number;
  requiredSkills: Array<{ name: string; version: string; sha256: string }>;
  preflight: Function;
  execute: Function;
  errorCodes: string[];
}
```

输入输出投影、native工具说明、后续MCP工具、Skill的接口参考及契约指纹从此真源生成。Skill的操作步骤可维护为人写内容，但其接口例子和可用命令清单应校验生成；宿主精确权限永远独立执行。

- 内置旧工具名及参数保持兼容适配；不能把旧inputHash按新defaults重新规范化。
- v1兼容增量只增加明确可选能力，保持已有命令默认值和结果语义。修改既有字段含义、默认副作用或授权边界时发布v2/新命令，不能原地替换。
- 新能力进入产品注册表，不自动进入外部scope或用户已有批准；它需要显式availability和权限，以及对应用户授权。
- 方法/领域前置或命令语义变化造成policyFingerprint变化时，旧已接受运行拒绝继续写；保留回执，只对真实缺口创建新批次。
- 仅增加未使用的新能力时，可保留不受影响旧挂载运行；需要按命令semanticsRevision检查，不能用整个产品版本号无差别撤销布局任务。
- 包内manifest、工具Schema、Skill正文/资源哈希和安装产物一起核验。缺必备方法只拒绝依赖它的操作，不以通用终端读取兜底。

后续维护者改变任何画布能力时，必查注册表的builtin/public标记、投影字段、权限、前置、回执与两入口测试。明确仅UI可用的能力也要登记“不对外开放”的理由，避免遗漏。

## 20. 存储、审计、容量和故障处置

授权主体和WorkGrant保存在宿主内存，写批准不跨宿主重启恢复。原CanvasControl继续由原ledger保存并采用原重启撤权规则。

新增的外部请求索引及审计拟存 `canvas-agent-api.json`，由原单宿主Store锁拥有。保存requestId、真实session/preset/mount摘要、canvasId、输入哈希、规范命令恢复数据、原mutation关联和确定结算状态；不存凭据、媒体二进制、用户隐藏推理或整份会话prompt。

规范命令含用户创作文本，属于私有恢复数据，文件0600、目录0700；工具摘要和可分享日志不得回传它们。正式图/原媒体/历史回执不参与临时清理。

建议新外部请求索引上限20000，计入统一记录容量与文件大小限制；每根最多16份快照、每scope一个待答授权问题、执行容量取原maxConcurrentAgents的1–4配置。具体sidecar字节上限和并发排队容量需在实现中用真实样本定标，超额必须明确拒绝，不清理未结算记录。

| 依赖 | 调试和变更路径 | 失败时行为 | 重审触发 |
| --- | --- | --- | --- |
| Harness真实身份/工具scope | SDK版本、挂载审计、原生会话与工具上下文专项 | 拒绝外部调用；原手动入口保持各自判断 | SDK身份/挂载生命周期变更 |
| 原Store及SQLite Worker | 原mutation/hash/CAS检查、私有日志 | 事务结果未知时关闭写入，查原回执；不重放 | 提交耗时/结果丢失成为持续瓶颈 |
| 原子授权索引sidecar | 校验schema/哈希、备份、原运行结算检查 | 关闭受影响外部接入；不修改主图恢复 | 容量或全文件保存成本超过预算 |
| 呈现/SSE与浏览器 | control、sequence、baseline和当前视图检查 | 图回执独立；页面重读，不执行 | 新客户端无法消费原native呈现 |

风险登记：

| 风险 | 可能性/影响 | 缓解 | 负责人 |
| --- | --- | --- | --- |
| 相同预设名/Skill冒充授权 | 中/高 | 真实实例和挂载代际、权限交集、无可提交身份字段 | 插件维护者 |
| 接管时已提交写入被标取消 | 中/高 | 明确提交边界、等待结算、SQL回执优先 | 执行服务维护者 |
| 授权批准被通用消息/空闲恢复 | 中/高 | 外部单独策略、人工接管暂停、实际工具调用才激活 | 授权服务维护者 |
| 图/sidecar不一致导致重复建图 | 中/高 | 精确mutation/hash桥接、原ID查回执、不自动重派 | 执行服务维护者 |
| 领域计划因接口投影漏字段而绕过 | 中/高 | 正式节点首版只改布局；共享前置和原意图核验 | 能力维护者 |
| 一批操作部分失败 | 中/中 | 明确分项事务、逐项结果、仅补真实缺口 | 执行服务维护者 |
| 外部调用长期占图 | 中/中 | 实际画布工作计数，最后结算正常交还 | 授权与客户端维护者 |

以下性能数字为设计验收目标，尚未实测：本机普通≤100节点的授权/会话只读查询P95≤200ms；扣除资源排队/文件操作后，单条标题/位置写入P95≤500ms。采集至少100次本地代表样本，记录真实图规模和冷/热状态；失败先定位原SQL/sidecar/适配开销，不通过削弱校验达标。

人工接管的确定性指标为：接管ACK之后旧epoch新增提交数量=0。可见延迟分为同步撤权、in-flight结算、最新图加载分别度量，不用一个虚构“立即取消所有事务”的延迟目标。

## 21. 实施顺序与验收

| 阶段 | 具体工作 | 停止/通过条件 |
| --- | --- | --- |
| A：提取共同内核 | 从原工具分离注册、准备、写入与回执；原main/executor/阶段策略留适配器 | 原精确commands、回执键、角色、旧任务及原UI行为完全兼容 |
| B：外部身份与批准 | 受信预设局部挂载、ActorContext、read/edit批准和外部恢复策略 | 自定义预设保留模型/提示词；未批准无写权；别的scope拿不到权限 |
| C：基础工具 | 上述首版工具、DTO/快照、原事务与恢复索引 | 两入口同输入的图结果/错误语义一致；重复请求无新提交 |
| D：接管及页面 | 实际活动计数、共用事件/光标/跟随、接管结算和重连 | 客户其他工作不被取消；只读/非画布工作无操作水印 |
| E：发布 | 更新正式ADR/操作指南/能力治理/更新记录，必要检查与同包安装 | 完成现有check、构建/产物核验、web3080安装/重启/HTTP加载核验；用户手验另列 |
| F：按需扩展 | 模型准备、媒体引入等逐项设计；跨进程需求明确后MCP适配 | 每项能力完整方法/授权/前置/回执/两入口反例齐全 |

本轮仅提交设计提案和状态为“提议”的ADR，不执行上表的源码/版本/安装步骤。现有AGENTS规则不改成已实施新规范，原运行文档和更新记录不提前宣称上线。

必须覆盖的验收案例：

1. 一个客户预设保持纯文本模型和原提示词，只有启用画布能力的scope看到工具。
2. 同preset的两个会话：A批准不使B拥有read/edit；其他Agent提交伪sessionId/role/grantId被strict拒绝。
3. 只读批准可以读摘要，执行返回ACCESS_REQUIRED，页面仍可人工编辑。
4. edit批准后新建无模型草稿；标题/移动不触发模型选择或媒体任务。
5. 真实引用和token同次写入；假asset、错source、文件未ready、未读取邻接目标、未来素材来源拒绝。
6. 已有正式模型/场景/物品节点通过省略用途或换预设仍不能改prompt，布局编辑保持原参数。
7. 整批预检失败没有任何新增节点/started执行记录；可修前置后再提交。
8. 同requestId同输入重复、重连或丢回复不新增mutation；不同输入拒绝REQUEST_REUSED。
9. 独立批次共享预算；同目标冲突排队，过期资源指纹拒绝，serial保持原序。
10. 第3项失败保留前2项真实成果，completed=false；新批只补未完成项。
11. 在资源排队、准备、最后guard之前、worker消息之后和最终sidecar保存前分别接管，核对确定边界和原回执。
12. 接管之后旧epoch迟到写入为0；已过提交点结果正确记committed，不被笼统记取消。
13. 客户Agent正在使用其他工具时接管画布，只中止画布运行和对应问题。
14. 正常交还保留批准；下一真实画布调用可复用。人工接管后的旧轮次/10秒空闲/通用消息不能恢复edit。
15. 取消单个request保留其他批次；彻底撤权同时停止新正文读取，但允许自己的历史摘要回执。
16. 用户只暂停视角不撤权；只读、通用running、隐藏和切会话不显示错误光标或强制导航。
17. 两个页面/重复SSE/sequence缺口/刷新baseline只恢复当前状态，不重播动作、不调用execute。
18. graph事务成功且工具回执丢失后，重启只核原mutation/hash；不自动重执行、不从聊天恢复写批准。
19. 插件卸载、挂载代际失效、同名Skill不可信、能力语义变化时，受影响旧写授权失效，客户其他能力保持。
20. 首版所有外部入口对生成、删除、任意文件/URL、配置/密钥、任务重试、voice及越界专业资料拒绝。

| 架构属性 | 门槛/证据 | 检查频率 | 失败响应 |
| --- | --- | --- | --- |
| 依赖方向 | shared不导入host/client；内核不依赖固定preset | 每次能力变更，模块导入检查 | 阻止发布 |
| 内外一致 | 共同命令同结果/错误，旧契约样本保持 | 每次发布，双适配契约检查 | 修复投影/适配，保留旧包 |
| 隔离 | 未授权成功写入=0；接管ACK后旧提交=0 | 每次权限变更，真实SDK/事务边界专项 | 阻止发布并保持关闭 |
| 幂等与恢复 | 丢回执/重启重复产生mutation=0 | 每次回执变更，故障点注入 | 不恢复执行，查原回执 |
| 数据兼容 | 图/DDL/历史身份变更=0 | 每次构建和安装，原schema/数据身份检查 | 不安装失败候选 |
| 容量与延迟 | 第20节设计预算及现有限额 | 初次实现/相关性能变更，真实本地样本 | 定位瓶颈，修复后复测 |
| UI与实际权限一致 | 用户手验上述16–17及接管案例 | 首版与交互变化 | 不将HTTP检查当作人工通过 |

## 22. 可逆性和后续验证

此为可逆的模块边界选择。外部适配器可关闭而保留原图、媒体、内置能力及历史回执。回退不能删除新sidecar中未结算记录，不能把已有操作重新当作新请求，也不能用旧快照覆盖安装后成果。

提取内核的成本中等，主要在原main/executor根身份、阶段、模型和呈现策略拆分；独立MCP部署暂不承担。若未来要求远程多人、多进程写入或无人值守付费生成，需要重审owner ACL、控制权、凭据和提交授权，而不是扩大现有工具白名单。

实施前仅保留两组需要实验确认的事项：一是当前真实Harness对客户预设局部挂载、工具scope、原生用户问题和取消粒度的行为；二是原Store/Worker提交边界和sidecar故障恢复的注入验证。本文件已给出默认设计，验证结果若冲突，应更新提案与ADR，不绕过守卫。
