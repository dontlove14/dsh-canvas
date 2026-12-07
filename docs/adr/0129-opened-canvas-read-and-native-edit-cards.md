# ADR-0129：打开画布自动只读与原生编辑授权卡片

文档类型：架构决策记录；负责人：项目维护者 / 开发执行者；最近核对：2026-12-07。

状态：已采纳
记录日期：2026-12-07

实施版本：0.2.180；补充[ADR-0127](0127-shared-canvas-api-and-scoped-external-operators.md)与[引用规则](0085-node-and-media-chat-references.md)，不变更图、DDL、历史身份和收费生成。

## 背景与驱动因素

1. 未打开画布或没有授权时，原生菜单收到空候选自动关闭，同一#又触发请求，导致卡片闪烁。
2. 用户要求打开需要协同的画布即可让当前有画布能力的Agent读取；编辑时Agent在聊天发授权卡片，用户确认后自动授予权限。
3. 自动读取必须绑定真实界面与当前会话，不能由Agent填写canvasId或读取候选自行扩大权限。

## 决策

复用已认证owner的agent-presence端点，可选openedCanvas报告真实载入的画布ID、选择ID和单调sequence。当前界面为每次会话/画布选择建立新ID，每秒续期；发送消息与准备引用前等待报告。宿主核验owner画布、真实根Agent、局部挂载、实例及异步报告身份，拒绝迟到顺序；5秒没有有效报告时自动读取失效。多个窗口各自报告，候选GET与工具输入无授权副作用。

自动read与显式批准合并到同源approvals摘要，edit始终保持not-granted。session的openedCanvas只报告实际打开的ID/name，activeOperationCanvasId仍仅表示运行批次。读取快照与#分页指纹包含选择ID，关闭后重开不能复用旧游标。显式read/edit批准保持原生命周期，关闭界面不撤销用户单独授予的权限。明确撤销自动read时抑制当前选择，续期不恢复，新真实选择或原生重新批准才可继续。卸载/切预设/实例替换保持原失效守卫。

编辑缺权时，随包方法与工具说明要求主动调用原canvas_api_access，精确canvasId、requestId、mode="edit"、reason由实际目标构造。原生“画布授权”卡片的唯一允许选项才批准；拒绝、取消、超时和待答期间关闭自动read画布不授予edit。批准后重新inspect，正常执行仍走原WorkGrant/control与同步事务守卫；卡片本身不夺控制或创建节点。

#无打开画布显示“请先打开需要协同的画布”；空集合、权限不可用与加载失败使用稳定提示候选，无value且点击不插入。预设投影同值通知不重新订阅或刷新；原生@、/、冻结、取消和精确文本位置保持。

## 备选方案

| 方案 | 结果 |
| --- | --- |
| 仍要求先点顶部交给Agent | 不满足打开即可读及聊天卡片要求 |
| 候选GET按currentCanvasId授予读取 | 模型/请求输入可自行扩权，拒绝 |
| owner真实打开报告＋原生编辑卡片 | 采用，界面身份与写授权独立核验 |

## 后果

正面：未交编辑权限也能引用；空态不循环闪烁；聊天可完成有限编辑授权，继续复用原执行内核。

负面：后台或失联超过5秒后自动读取会消失，需要恢复可见界面；显式批准独立保持。窗口报告有容量上限，超限拒绝而不扩大范围。

## 可逆性与重审条件

可移除可选打开报告回退显式read批准，九工具输入保持兼容。跨客户端/远程接入、无人值守授权或增加正式生成须单独决策。

## 验证与证据

- [owner报告与读取守卫](../../src/host/canvasApi/service.ts)、[选择绑定快照](../../src/host/canvasApi/snapshots.ts)、[界面报告](../../src/client/presentation.ts)。
- [菜单提示及同值通知](../../src/client/chatReferenceTrigger.ts)、[随包方法](../../src/host/canvasApi/skills/canvas-api-operation/SKILL.md)。
- [权限回归](../../tests/canvasApi.test.ts)、[原生菜单回归](../../tests/chatReferenceTrigger.test.tsx)、[界面回归](../../tests/canvasPresentation.test.ts)覆盖无权限写入、跨会话、关闭重开、撤销、失联、迟到、卡片允许/拒绝。
- [手验602–607](../manual-tests.md)由用户在web3080验收；完整check、双构建、包内身份、安装与加载核验后交付，自动化不代替人工结果。
