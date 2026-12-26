import { useEffect, useState } from 'react'
import { Icon } from '@/components/ui/Icon.tsx'
import { useOpenFiles } from '@/hooks/useOpenFile.ts'
import { useToastStore } from '@/stores/toastStore.ts'

const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false

const isPdf = (file: File) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')

export function FileDropZone() {
  const openFiles = useOpenFiles()
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    let depth = 0
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      depth += 1
      setDragging(true)
    }
    const over = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const drop = async (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      depth = 0
      setDragging(false)
      const dropped = [...(event.dataTransfer?.files ?? [])]
      const pdfs = dropped.filter(isPdf)
      if (pdfs.length > 0) {
        const loaded = await Promise.all(
          pdfs.map(async (file) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })),
        )
        await openFiles(loaded)
      } else if (dropped.length > 0) {
        useToastStore.getState().show('library', 'Only PDF files can be opened.')
      }
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [openFiles])

  if (!dragging) return null
  return (
    <div className="pointer-events-none fixed inset-0 z-60 grid place-items-center bg-[rgb(2_101_220/0.08)] p-6 shadow-[inset_0_0_0_3px_var(--color-primary)]" aria-hidden="true">
      <div className="flex items-center gap-2.5 rounded-pill bg-primary px-6 py-3.5 text-base font-bold text-white shadow-dialog">
        <Icon name="import" />
        Drop PDF(s) to open them
      </div>
    </div>
  )
}
