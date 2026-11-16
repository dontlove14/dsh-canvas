// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MediaImportDialog, MediaImportMenu } from '../src/client/MediaImportDialog'
import { CanvasApi } from '../src/client/api'
import type { ImportMediaItem } from '../src/shared/mediaImports'
import { CanvasTextSelectionProvider } from '../src/client/canvasTextSelection'

const roots: Root[] = []
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.assign(HTMLDialogElement.prototype, { showModal() {}, close() {} })
  sessionStorage.clear()
})
afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function mount(element: ReactNode) {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host); roots.push(root)
  await act(async () => root.render(element))
  return { host, root }
}
async function click(text: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === text)!
  expect(button).toBeTruthy()
  await act(async () => button.click())
}
function fixture() {
  const api = new CanvasApi()
  vi.spyOn(api, 'catalog').mockResolvedValue({ folders: [{ id: 'folder', name: '作品', revision: 0, hash: '' }],
    canvases: [
      { id: 'target', name: '当前', folderId: null, revision: 0, hash: '', moving: false },
      { id: 'a', name: '画布甲', folderId: 'folder', revision: 0, hash: '', moving: false },
      { id: 'b', name: '画布乙', folderId: null, revision: 0, hash: '', moving: false },
    ] })
  const items = (canvasId: string): ImportMediaItem[] => [0, 1].map((index) => ({ canvasId, nodeId: `${canvasId}-${index}`, nodeTitle: `${canvasId}音频${index}`, sha256: 'a'.repeat(64),
    asset: { id: crypto.randomUUID(), kind: 'audio', mime: 'audio/wav', filename: `声音${index}.wav`, bytes: 100, createdAt: 1, taskId: null, duration: 13 } }))
  const a = items('a'), b = items('b')
  vi.spyOn(api, 'importMediaChoices').mockImplementation(async (source) => ({ items: source === 'a' ? a : b }))
  const imported = vi.spyOn(api, 'importMedia').mockImplementation(async (_canvas, input) => ({ requestId: input.requestId, nodeIds: ['new-node'], assetIds: ['new-asset'] }))
  const prepare = vi.fn(async () => ({ x: 40, y: 70 })), onImported = vi.fn(async () => {}), onClose = vi.fn()
  const dialog = <CanvasTextSelectionProvider><MediaImportDialog api={api} destination="target" prepare={prepare} onImported={onImported} onClose={onClose} /></CanvasTextSelectionProvider>
  return { api, imported, a, b, dialog, prepare, onImported, onClose }
}
it('opens the material menu upward with the fixed custom upload option last', async () => {
  const upload = vi.fn(), canvas = vi.fn()
  const { host } = await mount(<MediaImportMenu disabled={false} onUpload={upload} onCanvas={canvas} />)
  await click('上传素材 ⌃')
  expect(host.querySelector('[role="menu"]')?.className).toContain('top')
  expect([...host.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(['从画布引入', '自定义上传'])
  await click('自定义上传'); expect(upload).toHaveBeenCalledOnce()
})
it('keeps multi-selection across folder/canvas navigation and removes badges from the card selection', async () => {
  const f = fixture(); await mount(f.dialog)
  expect(document.querySelector('.dc-media-import-body')?.parentElement?.className).toContain('dc-canvas-text-scope')
  await click('作品1 个画布'); await click('画布甲')
  const cards = () => [...document.querySelectorAll<HTMLButtonElement>('.dc-import-card')]
  await act(async () => { cards()[0].click(); cards()[1].click() })
  expect(document.querySelectorAll('.dc-import-badge')).toHaveLength(2)
  expect(document.querySelector('.dc-import-badge small')?.textContent).toBe('作品 / 画布甲 / a音频0')
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="取消引入 a音频0"]')!.click())
  expect(cards()[0].getAttribute('aria-pressed')).toBe('false')
  await click('全部画布'); await click('未归档')
  expect([...document.querySelectorAll<HTMLButtonElement>('.dc-import-project')].find((button) => button.textContent?.includes('当前'))?.disabled).toBe(true)
  await click('画布乙'); await act(async () => cards()[0].click())
  expect(document.querySelectorAll('.dc-import-badge')).toHaveLength(2)
  await click('引入（2）')
  expect(f.imported).toHaveBeenCalledWith('target', expect.objectContaining({ position: { x: 40, y: 70 }, items: [
    { canvasId: 'a', assetId: f.a[1].asset.id, sha256: f.a[1].sha256 }, { canvasId: 'b', assetId: f.b[0].asset.id, sha256: f.b[0].sha256 },
  ] }))
  expect(f.onClose).toHaveBeenCalledOnce(); expect(f.onImported).toHaveBeenCalledOnce()
})
it('preserves selection and the same request after lost acknowledgement, including reopening the dialog', async () => {
  const f = fixture(), { root } = await mount(f.dialog)
  f.imported.mockRejectedValueOnce(new Error('连接中断'))
  await click('作品1 个画布'); await click('画布甲')
  await act(async () => document.querySelector<HTMLButtonElement>('.dc-import-card')!.click())
  await click('引入（1）')
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('连接中断')
  const original = f.imported.mock.calls[0][1]
  expect(f.onClose).not.toHaveBeenCalled()
  act(() => root.unmount()); roots.splice(roots.indexOf(root), 1)
  await mount(f.dialog)
  expect(document.querySelectorAll('.dc-import-badge')).toHaveLength(1)
  await click('引入（1）')
  expect(f.imported.mock.calls[1][1]).toEqual(original)
  expect(sessionStorage.length).toBe(0)
})
