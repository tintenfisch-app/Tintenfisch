import type { ChangeEvent } from 'react'
import { useOpenFiles } from '@/hooks/useOpenFile.ts'
import { buttonClass } from '@/components/ui/controlStyles.ts'

export function OpenDocumentButton() {
  const openFiles = useOpenFiles()

  async function openSelectedFiles(event: ChangeEvent<HTMLInputElement>) {
    const selected = [...(event.target.files ?? [])]
    event.target.value = ''
    if (selected.length === 0) return
    const loaded = await Promise.all(
      selected.map(async (file) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })),
    )
    await openFiles(loaded)
  }

  return (
    <label className={buttonClass('primary')}>
      Select PDF(s)
      <input type="file" accept="application/pdf" multiple onChange={openSelectedFiles} hidden />
    </label>
  )
}
