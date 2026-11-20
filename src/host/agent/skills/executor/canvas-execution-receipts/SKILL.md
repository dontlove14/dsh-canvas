---
name: canvas-execution-receipts
description: Reconcile exact operation receipts and blocked execution. Use after writes or interruption, not replaying unknown batches.
---
# 执行回执核对

输入：原commands、稳定operationId与实际工具/宿主回执。按原命令顺序整理tool、operationId、实际nodeId/taskId、revision和缺失项。

跨画布导入回执含requestId、nodeIds、assetIds、referenceReady；nodeIds/assetIds按原items顺序对应，均为目标新身份。只有原copy请求完成且全部对象与节点保存后才referenceReady=true；仅有准备文件不算成功。阶段/呈现核所有nodeIds，下一批引用按对应新ID。丢失Agent回复可读取原稳定操作的copy回执，不重复复制；已启动/失败/中断批次仍不自动重派，SOURCE_CHANGED、REQUEST_REUSED、GRAPH_CONFLICT与撤权按实际错误报告。

宿主返回failures记录实际拒绝的tool/operationId/code，不含提示词或供应商原始错误。主级必须同时核对这些记录和工具报错，不能只信summary。AGENT_EXECUTION_SCOPE是清单/目标/授权校验，AGENT_SCENE_PLAN_REQUIRED是缺计划/绑定，AGENT_SCENE_COVERAGE_REQUIRED是父图缺区，AGENT_SCENE_SOURCE_INVALID是用途/来源不匹配；只有实际成功回执才证明写入。未到达业务校验时不能声称“所有参数合规”。此前失败后已有真实成功回执仍按成功项保留，不为清空failures重派。

completed只在全部命令取得实际回执时成立；结构化自述仅建议。未知/失败/中断批次先查询原key/input和原任务，不新建ID重派、不重提付费生成。

例：三项操作有两条回执，交blocked并列第三项缺口；不能因为图中似乎有节点就声称第三项已提交。任务已接受但返回中断时读取原任务身份，不重复生成。

交付structured_output的status/summary与真实回执；专业成果artifactId和批次taskId分开，不将任务ID当新成果ID，不生成同内容文档来冒充交接。

检查实际参数/引用、命令顺序、版本、原ID和取消状态。重连/后台恢复只观察已有状态，不重放点击或旧动作；成功项保持，缺失项由主级核对决定后续。
