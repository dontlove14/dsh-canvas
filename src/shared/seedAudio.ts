import { z } from 'zod'
import type { Asset } from './contracts'

export const SEED_AUDIO_MODEL = 'doubao-seed-audio-1-5-261128'
export const SEED_AUDIO_BASE = 'https://ark.cn-beijing.volces.com/api/v3'
export const SEED_AUDIO_TIMEOUT_MS = 1_200_000
export const AUDIO_SERVICES = [{ value: 'fish', label: 'FishTTS · Model Link' }, { value: 'seed-audio', label: 'Doubao Seed Audio 1.5 · ByteDance' }] as const
export const SEED_AUDIO_PURPOSES = [
  { value: 'speech', label: '单人配音', action: '生成配音' },
  { value: 'drama', label: '多人剧情', action: '生成剧情音频' },
  { value: 'video-sound', label: '视频配声', action: '生成配声' },
  { value: 'separate', label: '音频分轨', action: '开始分轨' },
  { value: 'dub', label: '视频翻配', action: '生成翻配' },
] as const
export const SEED_AUDIO_LANGUAGES = [
  ['zh', '中文'], ['en', '英语'], ['ja', '日语'], ['ko', '韩语'], ['de', '德语'], ['fr', '法语'],
  ['pt-BR', '葡萄牙语（巴西）'], ['th', '泰语'], ['id', '印度尼西亚语'], ['vi', '越南语'],
  ['ms', '马来语'], ['fil', '菲律宾语'], ['it', '意大利语'], ['ru', '俄语'], ['nl', '荷兰语'],
  ['pl', '波兰语'], ['tr', '土耳其语'], ['sv', '瑞典语'], ['es-ES', '西班牙语（西班牙）'],
  ['es-MX', '西班牙语（墨西哥）'], ['ar', '阿拉伯语'], ['pt-PT', '葡萄牙语（葡萄牙）'],
  ['fi', '芬兰语'], ['da', '丹麦语'], ['no', '挪威语'], ['cs', '捷克语'], ['hu', '匈牙利语'],
  ['el', '希腊语'], ['ro', '罗马尼亚语'], ['hi', '印地语'],
] as const
const Uuid = z.string().uuid()
export const SeedVoiceSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('description'), description: z.string().max(2000) }).strict(),
  z.object({ source: z.literal('speaker'), speakerId: z.string().regex(/^[a-zA-Z0-9_-]{0,200}$/) }).strict(),
  z.object({ source: z.literal('audio'), assetId: Uuid }).strict(),
  z.object({ source: z.literal('registered'), recordId: Uuid }).strict(),
])
export const SeedAudioParamsSchema = z.object({
  purpose: z.enum(['speech', 'drama', 'video-sound', 'separate', 'dub']),
  characters: z.array(z.object({ name: z.string().max(80), voice: SeedVoiceSchema }).strict()).max(20),
  performance: z.string().max(3000),
  background: z.string().max(3000),
  targetSeconds: z.number().int().min(1).max(360).optional(),
  tracks: z.array(z.string().trim().max(1000)).max(6),
  speechRate: z.number().int().min(-50).max(100),
  loudnessRate: z.number().int().min(-50).max(100),
  pitchRate: z.number().int().min(-12).max(12),
  format: z.enum(['wav', 'mp3', 'ogg_opus']),
  sampleRate: z.union([z.literal(8000), z.literal(16000), z.literal(24000), z.literal(32000), z.literal(44100), z.literal(48000)]),
  video: z.boolean(),
  subtitles: z.array(z.enum(['srt', 'jsonl'])).max(2),
  sourceSubtitles: z.array(z.enum(['srt', 'jsonl'])).max(2),
  targetLanguage: z.string().refine((v) => SEED_AUDIO_LANGUAGES.some(([code]) => code === v), '不支持该目标语言'),
  dubbingMode: z.enum(['translate', 'subtitle']),
  subtitleId: Uuid.optional(),
  glossaries: z.array(z.object({ source: z.string().max(50), target: z.string().max(50).optional() }).strict()).max(20),
  enhancement: z.enum(['off', 'low', 'medium', 'high']),
}).strict().refine((v) => v.format !== 'ogg_opus' || v.sampleRate === 48000, 'Ogg Opus 仅支持48 kHz')
export type SeedAudioParams = z.infer<typeof SeedAudioParamsSchema>
export function defaultSeedAudioParams(): SeedAudioParams {
  return { purpose: 'speech', characters: [{ name: '旁白', voice: { source: 'description', description: '' } }],
    performance: '', background: '', tracks: ['人声', '背景音乐', '音效'], speechRate: 0, loudnessRate: 0, pitchRate: 0,
    format: 'wav', sampleRate: 44100, video: false, subtitles: [], sourceSubtitles: [],
    targetLanguage: 'en', dubbingMode: 'translate', glossaries: [], enhancement: 'off' }
}
/** New submissions use fixed outputs; historical nodes and task snapshots remain readable. */
export function fixedSeedAudioOutputParams(params: SeedAudioParams): SeedAudioParams {
  return { ...params, format: 'wav', subtitles: [], sourceSubtitles: [] }
}
export const SeedAudioSettingsInputSchema = z.object({
  revision: z.number().int().nonnegative(),
  api_base: z.literal(SEED_AUDIO_BASE),
  model_id: z.literal(SEED_AUDIO_MODEL),
  endpoint_id: z.string().regex(/^ep-[a-zA-Z0-9-]+$/).optional(),
  api_key: z.string().max(4096).optional(),
}).strict()
export type SeedAudioSettingsInput = z.infer<typeof SeedAudioSettingsInputSchema>
export interface PublicSeedAudioSettings {
  revision: number; id?: string; api_base: string; model_id: string; endpoint_id?: string
  configured: boolean; has_api_key: boolean; api_key_mask: string
}
export interface SeedVoiceRecord {
  id: string; name: string; assetId: string; sha256: string; serviceId: string; credentialRef?: string
  fileId?: string; status: 'active' | 'processing' | 'failed' | 'unknown' | 'expired'
  expiresAt?: number; createdAt: number; requestId: string; error?: string
}
export interface SeedAudioResults {
  tracks: Array<{ assetId: string; description?: string; type?: string }>
  usageMs?: number
  files: Array<{ id: string; canvasId: string; filename: string; role: 'generated' | 'source' | 'input'; ready?: boolean }>
}
export const SeedAudioInputSchema = z.object({
  assetId: Uuid.optional(), voiceUrl: z.string().regex(/^(speaker:\/\/[a-zA-Z0-9_-]+|file:\/\/file-v-[a-zA-Z0-9-]+)$/).optional(),
  recordId: Uuid.optional(),
}).strict().refine((v) => !!v.assetId !== !!v.voiceUrl, '音频输入必须绑定唯一来源')
export type SeedAudioInput = z.infer<typeof SeedAudioInputSchema>
export function seedAudioReferenceLimit(kind: Asset['kind'], separate = false): number {
  return (kind === 'video' ? 200 : kind === 'image' ? 20 : separate ? 90 : 15) * 1024 * 1024
}
export function validateSeedAudioReferences(params: SeedAudioParams, references: readonly Pick<Asset, 'kind' | 'id'>[], complete = true): void {
  const images = references.filter((a) => a.kind === 'image'), videos = references.filter((a) => a.kind === 'video'), audios = references.filter((a) => a.kind === 'audio')
  const voices = new Set((['separate', 'dub'].includes(params.purpose) ? [] : params.characters).flatMap(({ voice }) => voice.source === 'speaker' ? [`speaker:${voice.speakerId}`]
    : voice.source === 'registered' ? [`registered:${voice.recordId}`] : []))
  if (images.length > 1 || videos.length > 1 || audios.length + voices.size > 6) throw new Error('最多6份声音参考、1份视频或1张图片')
  if (images.length && (videos.length || audios.length || voices.size)) throw new Error('图片参考不能与声音或视频参考混用')
  if (params.purpose === 'separate' && (images.length || videos.length || audios.length > 1 || complete && audios.length !== 1))
    throw new Error('音频分轨需要且只能连接一份真实音频')
  if (params.purpose === 'dub' && (images.length || audios.length || videos.length > 1 || complete && videos.length !== 1))
    throw new Error('视频翻配需要且只能连接一份视频')
  if (complete && params.purpose === 'video-sound' && videos.length !== 1) throw new Error('视频配声需要连接一份原视频')
  if (!['separate', 'dub'].includes(params.purpose)) for (const { voice } of params.characters) {
    if (complete && voice.source === 'audio' && !audios.some((a) => a.id === voice.assetId)) throw new Error('角色参考音频必须连接到当前节点')
  }
  if (complete && params.video && params.purpose !== 'separate' && videos.length !== 1) throw new Error('输出配音视频需要连接原视频')
}
export function validateSeedAudioMedia(params: SeedAudioParams, assets: readonly (Asset & { frameRate?: number })[]): void {
  validateSeedAudioReferences(params, assets)
  for (const a of assets) {
    if (a.bytes > seedAudioReferenceLimit(a.kind, params.purpose === 'separate')) throw new Error('参考文件超过该用途大小限制')
    if (a.kind === 'audio' && (!['audio/wav', 'audio/mpeg'].includes(a.mime) || !a.duration || a.duration < 2 || a.duration > (params.purpose === 'separate' ? 360 : 30)))
      throw new Error(params.purpose === 'separate' ? '分轨音频需为2至360秒的 WAV/MP3' : '参考音频需为2至30秒的 WAV/MP3')
    if (a.kind === 'video') {
      const w = a.width ?? 0, h = a.height ?? 0, fps = a.frameRate ?? 0
      if (!['video/mp4', 'video/quicktime'].includes(a.mime) || !a.duration || a.duration < 4 || a.duration > 360
        || w < 300 || h < 300 || w > 6000 || h > 6000 || w / h < .4 || w / h > 2.5
        || w * h < 172800 || w * h > 2086876 || fps < 12 || fps > 60)
        throw new Error('视频需为4至360秒 MP4/MOV、12至60 FPS，尺寸和总像素需符合 Seed Audio 限制')
    }
    if (a.kind === 'image' && !['image/png', 'image/jpeg', 'image/webp'].includes(a.mime)) throw new Error('参考图片需为 PNG/JPEG/WebP')
  }
}
export function compileSeedAudio(text: string, params: SeedAudioParams, references: readonly Asset[],
  voices: readonly SeedVoiceRecord[] = []): { prompt: string; audioInputs: SeedAudioInput[] } {
  params = SeedAudioParamsSchema.parse(params)
  validateSeedAudioReferences(params, references)
  if (params.purpose === 'dub') {
    if (params.dubbingMode === 'subtitle' && !params.subtitleId) throw new Error('请上传真实目标语言 SRT 字幕')
    if (params.dubbingMode === 'translate' && params.glossaries.some((v) => !v.source.trim())) throw new Error('请填写术语原文或移除空项')
    return { prompt: '', audioInputs: [] }
  }
  if (params.purpose === 'separate') {
    const tracks = params.tracks.filter((v) => v.trim())
    if (!tracks.length) throw new Error('请填写至少一条目标音轨')
    const prompt = `将输入音频分离为${tracks.length}条音轨，分别保留：\n${tracks.map((v, i) => `${i + 1}. ${v}`).join('\n')}${text.trim() ? `\n补充要求：${text.trim()}` : ''}`
    if ([...prompt].length > 10000) throw new Error('完整分轨脚本超过10,000字符')
    return { prompt, audioInputs: [{ assetId: references[0].id }] }
  }
  if (!text.trim()) throw new Error('请填写具体台词；此模型不支持纯音乐生成')
  if (!params.characters.length || params.characters.some((v) => !v.name.trim()) || new Set(params.characters.map((v) => v.name.trim())).size !== params.characters.length)
    throw new Error('请填写不重复的角色名称')
  if (params.purpose === 'speech' && params.characters.length !== 1) throw new Error('单人配音只使用一位角色，请移除多余角色或选择多人剧情')
  if (params.characters.some(({ voice }) => voice.source === 'speaker' && !voice.speakerId)) throw new Error('请选择真实官方音色 ID')
  const audioInputs: SeedAudioInput[] = []
  const inputIndex = (input: SeedAudioInput) => {
    const existing = audioInputs.findIndex((v) => v.assetId === input.assetId && v.voiceUrl === input.voiceUrl)
    if (existing >= 0) return existing + 1
    audioInputs.push(input); return audioInputs.length
  }
  const roles = params.characters.map(({ name, voice }) => {
    if (voice.source === 'description') return `${name}：${voice.description.trim() || '自然清晰的声音'}`
    if (voice.source === 'audio') return `${name}使用@音频${inputIndex({ assetId: voice.assetId })}的声音`
    if (voice.source === 'speaker') return `${name}使用@音频${inputIndex({ voiceUrl: `speaker://${voice.speakerId}` })}的声音`
    const record = voices.find((r) => r.id === voice.recordId)
    if (!record?.fileId || record.status !== 'active' || record.expiresAt && record.expiresAt <= Date.now())
      throw new Error('注册音色不可用或已过期，请核对原记录')
    return `${name}使用@音频${inputIndex({ voiceUrl: `file://${record.fileId}`, recordId: record.id })}的声音`
  })
  for (const a of references.filter((a) => a.kind === 'audio')) inputIndex({ assetId: a.id })
  if (audioInputs.length > 6) throw new Error('最多使用6份声音参考')
  const script = text.replace(/\{\{asset:([a-f0-9-]+)\}\}/gi, (_marker, id: string) => {
    const a = references.find((a) => a.id === id)
    if (!a) throw new Error('脚本引用的素材未连接')
    return a.kind === 'audio' ? `@音频${inputIndex({ assetId: id })}` : a.kind === 'video' ? '输入视频画面' : '输入人物图片'
  })
  if (/@(?:音频|audio)\d+/i.test(text)) throw new Error('请使用角色声音来源或真实素材引用，由系统编排音频编号')
  const prompt = [
    params.purpose === 'speech' ? '生成单人配音。只朗读台词，不朗读声音设定和表演说明。' : '生成剧情音频，按角色和时间要求表演具体台词，不朗读制作说明。',
    params.targetSeconds ? `目标时长约${params.targetSeconds}秒。` : '',
    roles.join('\n'), params.performance ? `表演要求：${params.performance}` : '',
    params.background.trim() ? `背景声音：${params.background}` : '仅保留干净人声，不添加背景音乐、环境声或额外音效。',
    `台词与声音脚本：\n${script}`,
  ].filter(Boolean).join('\n')
  if ([...prompt].length > 10000) throw new Error('完整声音脚本超过10,000字符，请缩短台词或补充说明')
  return { prompt, audioInputs }
}
export function validateSrt(text: string, duration?: number): void {
  if (!text.trim() || text.length > 1_000_000) throw new Error('SRT 字幕为空或超过1 MB')
  const blocks = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/)
  let previous = 0
  for (const block of blocks) {
    const lines = block.split('\n')
    const match = /^(\d{2}):(\d{2}):(\d{2}),(\d{3}) --> (\d{2}):(\d{2}):(\d{2}),(\d{3})$/.exec(lines[1] ?? '')
    if (!/^\d+$/.test(lines[0]) || !match || !lines.slice(2).join('').trim()) throw new Error('SRT 格式无效：每条需包含序号、时间轴和文字')
    if ([match[2], match[3], match[6], match[7]].some((v) => Number(v) >= 60))
      throw new Error('SRT 格式无效：分钟和秒数必须小于60')
    const time = (offset: number) => Number(match[offset]) * 3600 + Number(match[offset + 1]) * 60 + Number(match[offset + 2]) + Number(match[offset + 3]) / 1000
    const start = time(1), end = time(5)
    if (start < previous || end <= start || duration && end > duration + .1) throw new Error('SRT 时间轴乱序或超出视频时长')
    previous = end
  }
}
