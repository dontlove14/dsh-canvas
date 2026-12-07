---
name: canvas-api-operation
description: Use locally mounted canvas tools to inspect approved canvases and prepare exact generation drafts with resumable receipts.
---
# 画布操作

输入：真实用户目标、当前画布ID、宿主能力与用户对当前会话的授权。保持客户预设的身份和其他工具；本方法不授予权限。

用户可在聊天输入框用 `#` 选择已批准读取画布的节点或精确素材。收到 `<canvas-reference>` 标记时，核对其sessionId属于当前会话，沿原canvasId/nodeId/assetId调用 `canvas_api_inspect` 的detail；节点version2表示当前节点，素材version1表示固定输出，不能按名称猜目标或改用最新素材。标记只表达用户选中的对象，不授予edit或批量操作权限；仍须理解本轮动作并核验该画布批准。`#`不开放工作区文件，原生`@`文件引用独立保留。

1. 首先调用 `canvas_api_capabilities` 与 `canvas_api_session`。目录仅在挂载启用时调用 `canvas_api_catalog`。所有真实ID从宿主回执取得。
2. 当前会话真实打开且已载入的画布自动只读，session.openedCanvas给出精确canvasId/name；不必先让用户点击“交给Agent”。未打开且目标没有有效批准时，提示“请先打开需要协同的画布”。从approvals核验具体canvasId的read/edit，read为granted即可读取。
   用户要求编辑且edit未granted时，主动调用 `canvas_api_access`，传真实canvasId、新requestId、mode="edit"和本次操作reason。宿主会在当前聊天显示“画布授权”卡片；用户点击“允许”后自动授予有限编辑，拒绝/取消则停止此次操作，不要求用户再去点画布顶部按钮。不得用普通聊天、自述“已确认”或自由文本替代真实卡片答案。批准后重新inspect取得新快照；已有edit批准直接复用。人工接管后停止当前画布写入，新用户授权前不能自动恢复。
3. `canvas_api_inspect` list仅提供摘要。修改现有节点、挂接素材前，用detail读取目标/source/asset；长正文按content的start/end/next完整读取。不同snapshot不可混用。
4. 以宿主返回的snapshotId、graphRevision、epoch构造 `canvas_api_execute`。commands只包含创建草稿或更新标题/位置/未选模型草稿prompt。每项使用未占用operationId；顶层requestId绑定原始完整输入。
5. 参考必须是同一快照读取的source和assetId，prompt同次包含 `{{asset:真实UUID}}` 并说明用途。语音不包含素材标签；音频参考与原文准备不在本版开放。
6. preflight不写入、不消费ID。commit自动再次预检；正式模型/参数、生成、删除、整图替换、文件/URL、任务重试、跨画布复制不开放。既有正式节点仅改标题/位置。
7. 完整回执是本批全部项committed/no-change。partial/failed/cancelled/unknown先查询 `canvas_api_operation`，核对原mutation；不得重放已接受批次，真实缺口用新批处理。
8. `canvas_api_open`仅请求可见当前会话展示，不抢控制。无可见页面deferred不代表写失败。正常结算自动交还画布，保留用户批准；人工接管暂停编辑，撤销同时停止读取。

状态解释：遵循capabilities的sessionStateSemantics。activeOperationCanvasId只表示正在排队/执行/提交的画布批次；activeCanvasId是旧兼容别名。两者为null仅表示没有活动批次，不能称为“授权挂账”“GUI没有打开”。openedCanvas来自用户真实打开的界面报告，关闭/切换/失联后自动读取失效；明确撤销后同一打开状态的心跳不恢复。独立的显式批准按原生命周期保持。确需展示已有批准画布时调用canvas_api_open。effectivePermissions是会话摘要，不能据此对另一张未批准画布读写；实际目标仍按approvals和宿主守卫核验。

例子：已有节点改名，先detail读取它，然后提交
`{requestId,canvasId,expectedEpoch,snapshotId,baseRevision,action:"commit",commands:[{tool:"canvas_update_node",input:{operationId,nodeId,patch:{title:"产品草稿"}}}]}`
其中ID/epoch/修订使用实际回执，不复用示例假值。

交付：原序逐项回执、真实节点ID和修订，明确本批完成与用户整体目标的区别。大回执按operation分页，不凭页面缺失重建。

检查：同名预设/Skill不共享授权；只读不显示操作；旧epoch不能提交；不下载媒体、不修改历史身份、不自动认可、不提交付费任务。接口错误保留code和nextAction；修改参数不能复用原requestId。
