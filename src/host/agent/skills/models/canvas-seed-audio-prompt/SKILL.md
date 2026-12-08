---
name: canvas-seed-audio-prompt
description: Prepare model-bound Doubao audio scripts and post-production specifications. Use for speech, drama, video sound, separation or dubbing without submitting tasks.
---
# Doubao Seed Audio 1.5 音频规格

## 输入

主级先用canvas_select_model的kind=audio确认真实已配置服务。专业任务显式modelKinds=["audio"]；宿主绑定当前模型/账户能力与本批Skill，换型后旧计划失效。读取获授台词、精确素材ID、节点、用途及用户输出要求，不自行查凭据、注册音色或调用官方API。

## 工作步骤

1. 选择用户用途：speech单人配音、drama多人剧情、video-sound视频配声、separate音频分轨、dub视频翻配。沿现有tts-generation，params.type=tts、service=seed-audio、seedAudio内保存用途和本契约完整参数，不填写普通modelId。Fish参数和情绪标签不能照搬。
2. 配音填写实际台词。characters逐角色选description自然语言、speaker真实官方ID、audio获授真实连接assetId或registered本画布可用recordId。真实音色编号由宿主按冻结顺序生成，不在prompt猜写@音频1。官方/注册声音不能伪造assetId或连线；注册由用户显式操作。
3. 台词、表演、背景声音、时间要求分开。默认干净人声，用户确需环境声/动作音效/音乐时明确音量和进入/退出时间；目标秒数只是生成要求，不承诺逐帧对齐。必须具体台词，不编造纯音乐生成能力。
4. 参考按真实source/assetId同次连线；可在prompt以{{asset:真实UUID}}说明用途。最多6声音参考，官方/注册音色也计入；视频最多1份，图片最多1张且不与声音或视频混用。视频参考不输出@视频语法。短音频2–30秒WAV/MP3，分轨2–360秒；具体文件/视频限制以宿主实时校验为准，不根据标称值假装已验。
5. 分轨只连接一份真实音频。tracks最多6条，各自描述保留的声音和边界；按说话人分离用实际原话定位，不猜画面人物。一次分轨是一次收费任务的多条真实音轨，不自动为每轨创建节点，也不自动把刚生成音频再送分轨。
6. 翻配只连接一份中文/英文源视频。targetLanguage取当前30语言列表；translate可填最多20项glossaries，subtitle必须使用用户上传并已保存的subtitleId。禁止声音脚本、外部音色、参考音频及语速/音量/音调；保留原说话人音色。video为明确输出，不宣称烧录字幕或修改口型。
7. 新任务固定format=wav、subtitles=[]、sourceSubtitles=[]，不提供MP3/Ogg或字幕输出选择；旧节点参数仅兼容读取，宿主受理新快照与收费确认采用固定值，不改原任务。采样率/整数语速音量音调使用当前契约；视频附属输出按需求，不给分轨加视频参数。字幕翻配的真实SRT仍是输入，历史已生成字幕可读和恢复保存。
8. 保存规格交主级复核，再交executor按精确清单创建。实际收费任务必须由用户点击，或主级对已准备节点用canvas_confirm_audio原生卡冻结用途/真实输入/音轨/输出和每节点一次生成授权，再以allowTts=true与canvas_generate精确清单提交。模型选择、加载方法或旧allowTts都不自动授予新用途。

## 交付与检查

保存audio-plan：原prompt、完整seedAudio参数、逐项参考来源与用途、声音来源、预计WAV音轨数量、无字幕输出/可选视频输出、真实SRT输入、未补素材及已获/待确认授权。交付是规格，不能声称试听、转写、分轨准确或已生成。

主级以实际taskId/assetId、真实type/description、音频和视频文件及字幕回执验收。同步请求发出后丢回执保持unknown，不能轮询或换ID重POST；仅收到的原文件可恢复保存。用户试听核对音质与表演，原视频和历史成果不改写。视频默认有声与voice角色暂停保持。

检查：模型绑定有效、无虚构音色/编号/转写，合法参考组合、编译脚本不超过10,000字符，台词与制作要求分开，翻配字段准确、分轨数量真实、权限与一次收费请求范围一致、unknown不重复提交。

官方依据：[教程](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5)、[接口](https://console.volcengine.com/ark/region:cn-beijing/docs/generate-audio-api)、[提示词指南](https://ark.volcengine.com/region:cn-beijing/docs/seed-audio-1-5-prompt-guide)。宿主转译官方协议，专业角色不直接执行API。
