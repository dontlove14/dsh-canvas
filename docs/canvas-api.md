# 客户 Agent 接入画布

文档类型：接口与操作指南；负责人：项目维护者 / 开发执行者；最近核对：2026-12-07。

适用插件0.2.180，接口版本`1.0`。客户在同一个Harness实例中给自己的根预设挂载画布能力，继续使用原来的身份、模型和其他工具。MCP跨进程接入留待后续。

## 挂载

在客户已有`@deepseek-ai/dsh-agent-preset`的`config.plugins`列表追加以下条目，保留原列表：

```yaml
- id: customer-canvas-api
  name: dsh-canvas/canvas-api-preset
  config:
    catalogRead: false
```

基础`dsh-canvas`插件须已安装并启用。`catalogRead`默认false；需要客户Agent自行查询本地owner的画布目录时显式设为true。此配置只开放目录元数据，读取画布正文仍须用户批准。不要将能力挂在全局或内置`canvas-*`角色中；不需要修改客户的全局工具restrict。客户已有restrict若排除这些工具，需要维护者在本预设的策略中允许明确的九个工具。

更改预设组合后重新选择客户预设，使Harness挂载新组合。旧挂载/会话批准不复用。仅把Skill文本放进提示词无法取得画布权限；真实根实例、scope、工具定义、Skill版本与正文hash均由宿主核对。

## 权限与页面行为

用户打开需要协同的画布后，当前挂载画布能力的会话自动只读，不必先点击“交给 Agent”。Agent需要编辑且edit未批准时，主动调用`canvas_api_access`的mode="edit"并说明原因，聊天会显示原生“画布授权”卡片；点击“允许”后自动获得本版有限编辑权限，无需再点顶部按钮。顶部“交给 Agent”仍可直接批准。拒绝或取消不授予编辑，普通聊天文字不替代卡片答案。

自动读取只限真实打开且已载入的画布，绑定owner、会话、实例、挂载及选择ID；关闭/换图立即撤回报告，失联5秒失效。明确撤销后同一次打开状态的心跳不恢复。单独批准的read/edit沿原生命周期保持，关闭界面不撤销显式批准；重启、卸载或切换预设失效。详见[ADR-0129](adr/0129-opened-canvas-read-and-native-edit-cards.md)。

### 聊天中的 # 快捷引用

0.2.179起，实际挂载画布能力的客户根预设也支持输入 `#`，共用无限画布预设的分类、节点、当前素材和历史结果菜单，输入框显示“# 画布资源引用”。仅安装基础插件或使用同名预设不会开放入口。

客户菜单只显示本会话当前打开或显式批准read的画布及其非空分类，不要求额外开启catalogRead。没有打开画布时提示“请先打开需要协同的画布”；空图显示“没有可引用的节点或素材”，失权和加载失败也有稳定提示，点击提示不插入文本。引用可选空节点，素材引用固定assetId；发送前沿原保存流程与宿主重新核验。切换预设、撤权、卸载或迟到响应会清理旧候选，失效引用发送失败时保留草稿。

`#`只选择对象，不取得control或edit，也不代替精确操作预检。客户Agent收到标记后沿canvasId/nodeId/assetId调用 `canvas_api_inspect` detail，再根据用户动作处理；原生`@`工作区文件与`/`命令保持独立，客户画布授权不开放旧file引用。

| 状态 | 页面与操作 |
| --- | --- |
| 只读批准 | 手动编辑正常，Agent读取不显示操作水印 |
| 已批准、无画布运行 | “人工手动 · Agent 已授权”，可继续手动编辑 |
| 实际排队/执行 | 原画布只读，按真实操作显示水印、跟随、高亮及各宿主实例光标 |
| 正常结算 | 自动交还画布，保留批准；客户的其他业务可以继续 |
| 人工接管 | 同步增加epoch、暂停edit、取消画布运行/待答问题；不取消客户整个Agent |
| 撤销授权 | 同时撤销read/edit、快照和导航请求；原执行回执仍可查询 |

客户的通用running、发消息和10秒空闲不恢复画布写权。人工接管后可主动点击“交给 Agent”，或在新的真实用户轮次发起并回答原生授权问题。页面恢复、重连、读取回执都不执行旧命令。浏览器视觉与实际交互由用户验收。

### 会话状态的含义

`canvas_api_session.approvals`中的具体`canvasId`决定访问是否已获批准：`read=granted`可读取，且`edit=granted`可做本版草稿操作。已有有效批准直接复用，缺少所需权限才申请。正常结算后无需重新授权或手动打开GUI即可继续读取和执行已批准的草稿操作。

`activeOperationCanvasId`仅表示本会话正在排队、执行或提交的首个画布批次；没有活动批次时为`null`。`activeCanvasId`保留为同值兼容别名。二者不表示授权目标，也不报告GUI可见画布；不能把`null`解释为“授权挂账”或“GUI没有打开”。需要展示画布时调用`canvas_api_open`，呈现`deferred`不影响有效批准和实际提交结果。

`openedCanvas`是0.2.180兼容新增的真实打开画布摘要（canvasId/name），Agent据此取得当前目标，不要求开启目录权限。没有打开且目标无批准时，提示用户打开需要协同的画布。自动read也投影进approvals；仍按目标read/edit判断，不能依据openedCanvas自行取得edit。批准edit后重新inspect，关闭/重开前的自动read快照不可继续分页。

`canvas_api_capabilities.sessionStateSemantics`返回上述字段解释并纳入契约指纹。`effectivePermissions`是会话能力摘要：任一当前挂载的画布有read批准时包含`canvas.read`和`canvas.present`；同时有edit批准才包含草稿写权限；`catalog.read`独立按`catalogRead`挂载返回。摘要不能代替指定目标的批准、epoch、快照或资源校验。接管后read保留而edit暂停，撤销后不再列出该画布的读写能力；其他已批准画布仍按各自记录判断。

0.2.178是接口`1.0`的兼容追加，旧字段和调用输入保持。升级重启后批准需重新获得；新对话或重新选择预设可加载新的随包方法。

## 工具与输入

每个工具只接受下表定义的字段，不接受调用者自行填写身份、owner、凭据、SQL或文件路径。完整字段定义以[共享契约](../src/shared/canvasApi/contracts.ts)为准。

| 工具 | 输入 | 输出用途 |
| --- | --- | --- |
| canvas_api_capabilities | `{}` | 插件版本、契约指纹、命令、可见/有效权限摘要、sessionStateSemantics、限额、Skill身份 |
| canvas_api_session | `{}` | 本会话批准、openedCanvas真实目标、activeOperationCanvasId及旧别名、活动数量和当前control |
| canvas_api_catalog | query默认空、cursor可选、limit默认50 | 目录真实ID、名称、分类、revision；需catalogRead |
| canvas_api_access | requestId、canvasId、mode为read/edit、reason可选 | 主动显示聊天授权卡片，真实用户点击允许后自动批准；拒绝/取消保持不授权 |
| canvas_api_open | requestId、canvasId | 请求当前会话的可见窗口打开；不取得写权 |
| canvas_api_inspect | canvasId、view、对应字段、limit/cursor | 有界快照、节点/素材详情或正文页 |
| canvas_api_execute | requestId、canvasId、expectedEpoch、snapshotId、baseRevision、action、commands、executionMode | 预检结果或逐项执行回执 |
| canvas_api_operation | 原requestId、action为get/cancel、cursor/limit可选 | 查询或取消本会话原批，不重放 |
| canvas_api_release | requestId、canvasId、expectedEpoch | 无活动/不明提交时正常交还control，保留批准 |

`inspect.view=list`读取节点摘要，不授予修改目标/参考权限。`detail`指定nodeIds和/或assetIds，目标、source和asset必须从同一快照读取；每组最多100项。返回`detail.bodyRef`时需完整读取该详情才有修改资格。prompt为正文引用时，替换原提示词前还须完整读取prompt正文。

`content`只接受bodyRef和start，从0开始，沿end/next顺序读取；每页最多2000字符并受8KiB总输出约束，不允许跳过未读正文。快照绑定原授权版本、epoch和图revision；变化后重新读取。游标不跨会话/查询/快照复用。

每会话最多32份画布批准和16份读取快照，session总输出保持8KiB内；正文和游标摘要各有32MiB宿主容量限制，旧游标可淘汰。实际限额由capabilities返回，不在客户Skill中扩大。

`execute.action=preflight`只检查，不写入或消费操作ID。`commit`重新预检整批，接纳时冻结授权版本、精确命令与相关节点/素材指纹、真实原文件hash；排队、准备和最终Worker提交前复验。非相关资源变化可以重基；相关资源变化明确拒绝。最多100项、请求正文256000字节。

`executionMode`默认auto：独立新建自动分给最多4个真实宿主实例，与内置执行共用并发和资源额度。serial、单项和混合更新按顺序执行。各实例只执行自己的确定清单，回执保持原命令顺序，不由客户Agent自行指定光标或执行者身份。

## 两类命令

`commands`每项为`{tool,input}`。UUID由调用者为新操作生成；已有画布、节点和素材ID必须使用宿主真实回执。

| tool | input |
| --- | --- |
| canvas_create_node | operationId、kind为image-generation/video-generation/tts-generation、title、prompt默认空、position可选、references可选 |
| canvas_update_node | operationId、nodeId、patch仅title/position/prompt且非空、references可选 |

正式模型/参数、既有任务、场景意图或已准备语音参考的节点只允许标题/位置编辑。语音可创建文字草稿，不开放音频参考/原文准备。图片/视频引用必须是已读取且真实ready的原文件，`references:[{source,assetId}]`和包含`{{asset:实际UUID}}`的prompt同次保存，并说明用途。不提供生成、删除、整图替换、跨图复制、重试、成果认可或任意媒体读取能力。

## 最小调用流程

以下JavaScript运行于客户Agent的工具调用适配层。`callTool(name,args)`由Harness调用本预设工具，不是公网HTTP接口：

```js
async function renameCanvasNode(callTool, canvasId, nodeId, title) {
  const uuid = () => crypto.randomUUID()
  const capabilities = await callTool('canvas_api_capabilities', {})
  if (!capabilities.ok) return capabilities
  const session = await callTool('canvas_api_session', {})
  if (!session.ok) return session
  const approval = session.data.approvals.find((item) => item.canvasId === canvasId)
  if (approval?.read !== 'granted' || approval.edit !== 'granted') {
    const access = await callTool('canvas_api_access', {
      requestId: uuid(), canvasId, mode: 'edit', reason: '修改用户指定节点名称',
    })
    if (!access.ok || access.data.read !== 'granted' || access.data.edit !== 'granted') return access
  }
  const read = await callTool('canvas_api_inspect', { canvasId, view: 'detail', nodeIds: [nodeId] })
  if (!read.ok) return read
  const snapshot = read.data
  const detail = snapshot.items[0].detail
  if (detail) {
    let start = 0
    while (start !== null) {
      const body = await callTool('canvas_api_inspect', { canvasId, view: 'content', bodyRef: detail.bodyRef, start })
      if (!body.ok) return body
      start = body.data.next
    }
  }
  return callTool('canvas_api_execute', {
    requestId: uuid(), canvasId, snapshotId: snapshot.snapshotId,
    baseRevision: snapshot.graphRevision, expectedEpoch: snapshot.epoch,
    action: 'commit', commands: [{
      tool: 'canvas_update_node', input: { operationId: uuid(), nodeId, patch: { title } },
    }],
  })
}
```

## 回执、错误与恢复

成功结构为`{ok:true,apiVersion:"1.0",data}`；协议错误为`{ok:false,apiVersion:"1.0",error:{code,message,phase,nextAction,notStarted,commandIndex?}}`。工具不以HTTP状态判断执行事实。执行接纳后返回原批receipt，逐项含operationId、status、nodeIds、assetIds、mutationId及committedRevision；大的items通过next分页。预检失败才标notStarted=true。

完整批次所有项为committed/no-change，completed=true。partial、failed、cancelled、interrupted和unknown保留实际成功项与错误码；presentation的presented/paused/deferred/failed独立于提交结果。只有真实可见页面ACK才称presented；缺页面、取消或呈现故障不抹去已经committed的事实。

| code | 后续处理 |
| --- | --- |
| ACCESS_REQUIRED | 申请明确画布授权 |
| CONTROL_REVOKED / ACTOR_UNTRUSTED | 停止旧运行，按真实用户恢复授权 |
| SNAPSHOT_EXPIRED / SNAPSHOT_STALE / GRAPH_CONFLICT / RESOURCE_CONFLICT | 重新读取实际状态，用新批处理真实缺口 |
| REQUEST_REUSED | 原ID输入已冻结，查询原回执；不能换字段重放 |
| COMMIT_OUTCOME_UNKNOWN / RECEIPT_MISMATCH | 写入保持关闭，仅查询原mutation并核对；不能新起替代批 |
| INPUT_INVALID / REFERENCE_INVALID / COMMAND_NOT_SUPPORTED | 纠正未接纳输入或按支持范围处理 |
| CAPABILITY_DISABLED / STATE_FULL / LIMIT_EXCEEDED | 按宿主限额或记录状态停止，联系维护者核对 |

相同requestId和相同原输入只返回同一回执；不同输入拒绝。运行中相同调用合并等待，问题与owner操作也按原ID合并。接纳后的请求不能自动重派；真实缺口必须经过当前快照和新授权。重启按原SQL mutation/hash核对新sidecar中的中断批，不重新执行。数据库查询失败保留unknown，不能当作“没有提交”。

Worker已提交但回执丢失时，核对原mutation后只读重载SQL缓存，确保后续读取能看见实际节点；重载失败继续保持写入关闭，不用重放来修复缓存。

只在当前会话查询自己的receipt，即使read/edit已撤销仍可读取已接受的原批；挂载身份已失效则不可跨会话借用。`canvas-api-operations.json`损坏/写入失败时关闭新能力，先备份并核对，不能删除记录或画布来恢复。原图/DDL/历史任务与素材身份不变。

## 同步维护

同源原命令投影见[contracts](../src/shared/canvasApi/contracts.ts)，共享准备/提交见[kernel](../src/host/canvasApi/kernel.ts)，局部身份/授权见[service](../src/host/canvasApi/service.ts)，内置与外部能力登记见[capabilities](../src/host/agent/capabilities.ts)。每次能力变化同时维护字段投影、政策、随包Skill、原生SDK与事务反例测试、包内manifest和本指南，不因新增内置字段自动公开。

检查入口：`npm run check`、双构建的`scripts/verify-artifact.mjs`、[权限与故障测试](../tests/canvasApi.test.ts)、[页面驱动测试](../tests/canvasPresentation.test.ts)、[手动验收576–582及594–597](manual-tests.md)。MCP、远程ACL、无人值守生成或默认权限扩张需要单独决策与新的授权契约。
