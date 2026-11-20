---
name: canvas-fish-voice-discovery
description: Organize authorized audio reference candidates for FishTTS. The stable skill name no longer enables website voice ID discovery.
---
# 音频参考候选

voice 子 Agent 暂时禁用，本方法仅保留目录与历史兼容，不可派发、加载或执行新任务。

当前 ModelLink FishTTS 仅参考音频生成，不支持音色 ID。保留 Skill 名称兼容历史目录，fish_voice_search/fish_voice_read 不再注册或授权。

输入：主级明确获授的 nodeIds/assetIds、用途及已有真实原文。只用受限 canvas_inspect 和获授来源/成果整理音频，不访问官网、不下载样音、不猜 ID 或音频内容。

逐份核对真实 assetId、音频类型与用途；reference_text 只能来自用户或获授真实文本，没有原文就列缺口，不声称已听过/自动转写。候选不是已选声源，选择归主级与用户。

保存 audio-plan，content 为 JSON：
{"references":[{"assetId":"实际获授音频UUID","reference_text":"有来源的参考原话（未知则省略）","suitability":"用途依据"}],"limitation":"尚未试听与真实缺口"}

references 中每个 ID 同时记入 draft.assetIds，宿主核范围、音频类型和重复。无音频用 references=[]，说明请用户上传并补原文，不找官网 ID。加载 canvas-fish-voice-evidence 复核；不写画布、不生成、不新增权限。

交付与检查：暂停期间没有新交付，历史成果仅按原文件读取；恢复前必须重新检查角色、方法、来源与宿主精确权限，不以此文件恢复运行。
