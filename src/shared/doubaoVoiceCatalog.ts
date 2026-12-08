import { z } from 'zod'

export const DOUBAO_VOICE_SOURCE = 'https://docs.volcengine.com/docs/doubao-voice/tone-list-3?lang=zh'
export const DOUBAO_VOICE_FAMILIES = [
  { value: 'tts-2.0', label: '语音合成 2.0' },
  { value: 's2s-legacy', label: 'S2S-O / SC-2.0' },
  { value: 'tts-1.0', label: '语音合成 1.0' },
] as const
export const DoubaoVoiceEntrySchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  voiceType: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,200}$/, 'voice_type 只允许字母、数字、下划线和连字符，最长 200 字符'),
  modelFamily: z.enum(['tts-2.0', 's2s-legacy', 'tts-1.0']),
}).strict()
export const DoubaoVoiceCatalogSchema = z.object({
  revision: z.number().int().nonnegative(),
  voices: z.array(DoubaoVoiceEntrySchema).max(2000),
}).strict().superRefine(({ voices }, ctx) => {
  const ids = new Set<string>(), types = new Set<string>()
  voices.forEach((voice, index) => {
    const key = JSON.stringify([voice.modelFamily, voice.voiceType, voice.name])
    if (ids.has(voice.id) || types.has(key)) ctx.addIssue({ code: 'custom', path: ['voices', index], message: '音色名称与 voice_type 记录重复' })
    ids.add(voice.id); types.add(key)
  })
})
export type DoubaoVoiceEntry = z.infer<typeof DoubaoVoiceEntrySchema>
export type DoubaoVoiceCatalog = z.infer<typeof DoubaoVoiceCatalogSchema>

/** Only the TTS 2.0 catalogue is linked by Seed Audio's speaker:// documentation. */
export function seedAudioVoiceOptions(voices: readonly DoubaoVoiceEntry[]) {
  const names = new Map<string, string[]>()
  for (const voice of voices) if (voice.modelFamily === 'tts-2.0') {
    const aliases = names.get(voice.voiceType) ?? []
    if (!aliases.includes(voice.name)) aliases.push(voice.name)
    names.set(voice.voiceType, aliases)
  }
  return [...names].map(([value, aliases]) => ({ value, label: aliases.join(' / ') }))
}
