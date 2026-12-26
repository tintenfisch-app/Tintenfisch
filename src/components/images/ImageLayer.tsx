import { useEffect, useRef, type ChangeEvent, type MouseEvent } from 'react'
import { ImageBox } from '@/components/images/ImageBox.tsx'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { snapPointToThemeMargins } from '@/stores/themesStore.ts'
import { IMPORTABLE_IMAGE_TYPES, prepareImportedImage } from '@/services/imageCompressor.ts'

export const PICTURE_TYPES = IMPORTABLE_IMAGE_TYPES

export function ImageLayer({ pageId, cssScale }: { pageId: string; cssScale: number }) {
  const images = useImagesStore()
  const load = useImagesStore((state) => state.load)
  const workspace = useWorkspaceStore()
  const { tool } = workspace
  const { pages, selected, selectedMany, allMatchingSelected } = images
  const revision = useDocumentStore((state) => state.pageRevisions[pageId] ?? 0)
  const picker = useRef<HTMLInputElement>(null)
  const target = useRef<[number, number] | null>(null)
  const shown = tool === 'edit' || tool === 'addImage' || tool === 'objects'
  const showFrames = tool === 'edit' || tool === 'addImage'

  useEffect(() => {
    if (shown) void load(pageId)
  }, [load, pageId, revision, shown])

  if (!shown) return null
  if (!showFrames) return null
  const frames = pages[pageId] ?? []

  function place(event: MouseEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const rawX = (event.clientX - bounds.left) / cssScale
    const rawY = (event.clientY - bounds.top) / cssScale
    const doc = useDocumentStore.getState().document
    const page = doc.phase === 'ready' ? doc.pages.find((p) => p.id === pageId) : undefined
    const snapped = page ? snapPointToThemeMargins(pageId, rawX, rawY, page.width, page.height) : { x: rawX, y: rawY }
    target.current = [snapped.x, snapped.y]
    picker.current?.click()
  }

  async function picked(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    const point = target.current
    if (!file || !point) return
    const prepared = await prepareImportedImage(file)
    await images.insert(pageId, prepared.pdfBytes, point[0], point[1])
    workspace.choose('edit')
  }

  const placing = tool === 'addImage'
  return (
    <div className={`absolute inset-0 ${placing ? 'pointer-events-auto cursor-copy' : 'pointer-events-none'}`} onMouseDown={placing ? place : undefined}>
      {frames.map((frame, index) => {
        const choice = { pageId, index }
        const chosen = images.isSelected(choice)
        const multi = selectedMany.length > 1 || allMatchingSelected
        const primary = selected?.pageId === pageId && selected.index === index && !multi
        return <ImageBox key={index} frame={frame} choice={choice} selected={chosen && !placing} editable={primary && !placing} multiMovable={chosen && multi && !placing} cssScale={cssScale} />
      })}
      {placing && <input ref={picker} type="file" accept={PICTURE_TYPES} hidden onChange={(event) => void picked(event)} />}
    </div>
  )
}
