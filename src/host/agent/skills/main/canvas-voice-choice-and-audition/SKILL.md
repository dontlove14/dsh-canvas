---
name: canvas-voice-choice-and-audition
description: Coordinate model-specific voice choice and real audio auditions. Not website auditions or disabling native video sound.
---
# 参考音频选择与真实试听

## 适用与输入

需要固定角色声音或真实试听时使用。先canvas_select_model(kind=audio)确认服务；Fish按本方法的单音频/原文分支，Doubao加载canvas-seed-audio-prompt并核实际description/speaker/audio/registered来源，不能把Fish限制套给Doubao。输入为获授文本、真实声源、角色用途、数量与用户授权。

## 工作步骤

1. 核对已有声音决定。已有音频/文本/数量授权直接复用，不重复确认；只有音色 ID 时说明不再支持，请用户补一份音频及其中实际说出的文字。不委派官网查找，不从官网下载或转发样音，不试用旧 ID。
2. 音色查找 voice 子 Agent 暂时禁用，不派发。有多份获授音频且确需比较时，由主级协调选择、audio 整理实际声源及已有原文。候选不是已选择，元数据不是听觉证据；不能猜声音质量、单人/无噪或转写。
3. 写角色、适用镜头和稳定判据，区分声音身份与单句情绪。记录用户实际试听反馈，单句表演交 audio；不把音色描述当作参考音频原文。
4. 准备精确规格：references 只有一份实际音频边；params 使用 type=tts、reference_text、speed、volume，不填 reference_id。reference_text 为参考原话，prompt 为本次新朗读文本，无媒体 token。无已有真实原文时列缺口，不能用新台词补填或声称已转写。
5. 主级核对本轮声音/文本/数量授权，通过精确清单交 executor 和原音频队列。Doubao须对已准备节点用canvas_confirm_audio原生卡确认用途、输入、输出与每节点一次任务；allowTts不独立授予分轨/翻配。多份对比逐条指定参考与数量，不能扩大授权或自动选第一份生成。
6. 核原 taskId/assetId 后用 canvas_show_audio 展示；只跟踪原任务，不自动播放或重生成。失败核原记录，不重派旧批。技术成功与用户听觉认可分开。

## 交付与检查

交付实际声音决定、角色映射、source/assetId、参考原文/新朗读文本、授权条数、原任务和结果身份、未试听与缺口。复杂比较按需读取[工作表](references/voice-choice-workbook.md)。

Fish一份音频为必需，旧 ID 不能代替音频；无声源、原文或授权只阻塞相关项，不自动复刻。Doubao描述音色不要求凭空补音频/转写，官方ID仅按真实目录，注册由用户显式操作；不恢复voice角色或新开放查询/注册工具。视频不支持音频参考时跳过该输入；支持时区分角色音色与本镜台词，不让多人共用一份声音。缺音色/音频参考或独立 TTS 均不关闭视频原生声音，静音仍需精确用户授权。
