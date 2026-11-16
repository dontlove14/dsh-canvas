import { z } from 'zod'
import { IdSchema, WorkspaceIdSchema, type Asset } from './contracts'
import { HashSchema } from './v2'

export interface ImportMediaItem {
  canvasId: string; nodeId: string; nodeTitle: string; sha256: string; asset: Asset
}
export const MediaImportSchema = z.object({
  requestId: IdSchema,
  items: z.array(z.object({ canvasId: WorkspaceIdSchema, assetId: IdSchema, sha256: HashSchema }).strict()).min(1).max(100),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
}).strict()
export type MediaImportInput = z.infer<typeof MediaImportSchema>
export interface MediaImportResult { requestId: string; nodeIds: string[]; assetIds: string[] }
