---
name: canvas-fish-voice-evidence
description: Verify scoped audio reference provenance before handoff, not playback, transcription or website ID claims.
---
# 参考音频证据

voice 子 Agent 暂时禁用，本方法仅保留历史兼容，不可派发或执行新任务。

输入：本批获授真实音频 assetId、现有原文与用途。逐条核对实际音频及 draft.assetIds，禁止用官网 ID、旧标题或描述代替素材。

audio-plan content 使用 references 数组，每项 assetId、可选 reference_text、suitability；limitation 非空。未知原文省略并声明缺口，references=[] 可用于缺声源，不编造候选。宿主拒绝未获授、非音频、重复或未记入成果的 ID。

例：用户提供的音频及原文可作为候选，明确“尚未试听”；仅凭文件名不能断言低沉男声、无噪、兼容质量或已经转写。旧 Fish 官网候选文档仅为历史，不可作为当前可生成声源。

只交主级协调选择，一次 TTS 必须一份真实音频和真实原文，prompt 是新朗读文字；不下载样音、不自动合成、不改历史认可。

交付与检查：当前暂停，不产生新交付；保留历史文件，恢复须重新检查实际能力、来源授权和工具权限。
