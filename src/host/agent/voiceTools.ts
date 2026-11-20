import { z } from 'zod'
import { CanvasError } from '../store'
import type { CreativeDraft } from '../../shared/agent'
import type { Asset } from '../../shared/contracts'

const ReferenceDocument = z.object({
  references: z.array(z.object({
    assetId: z.string().uuid(),
    reference_text: z.string().trim().min(1).max(32000).optional(),
    suitability: z.string().min(1).max(1000),
  }).strict()).max(8),
  limitation: z.string().min(1).max(2000),
}).strict()

/** ADR-0126: voice plans use scoped audio, never website voice IDs. */
export function validateVoiceDraft(draft: Pick<CreativeDraft, 'kind' | 'content' | 'assetIds'>, assets: readonly Asset[]) {
  if (draft.kind !== 'audio-plan') throw new CanvasError('音色参考成果使用 audio-plan', 400, 'FISH_EVIDENCE_REQUIRED')
  let parsed: z.infer<typeof ReferenceDocument>
  try { parsed = ReferenceDocument.parse(JSON.parse(draft.content)) }
  catch { throw new CanvasError('音色成果须为 JSON：references 含真实 assetId、可用原文 reference_text 和 suitability；limitation 说明未试听或缺口', 400, 'FISH_EVIDENCE_REQUIRED') }
  const seen = new Set<string>()
  for (const reference of parsed.references) {
    if (seen.has(reference.assetId) || !draft.assetIds.includes(reference.assetId) ||
      !assets.some((asset) => asset.id === reference.assetId && asset.kind === 'audio'))
      throw new CanvasError('音色参考必须是本批获授并记录在成果中的真实音频', 403, 'FISH_EVIDENCE_REQUIRED')
    seen.add(reference.assetId)
  }
  return parsed
}
