import { useRef, type ChangeEvent } from 'react'
import { Button } from '@/components/ui/Button.tsx'
import { Icon } from '@/components/ui/Icon.tsx'
import { usePermission } from '@/hooks/usePermission.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'

export function AddPdfButton() {
  const doc = useDocumentStore((state) => state.document)
  const enqueueImport = useSectionsStore((state) => state.enqueueImport)
  const importing = useSectionsStore((state) => state.importing)
  const canAssemble = usePermission('assemble')
  const picker = useRef<HTMLInputElement>(null)

  if (doc.phase !== 'ready') return null

  async function onPick(event: ChangeEvent<HTMLInputElement>) {
    const selected = [...(event.target.files ?? [])]
    event.target.value = ''
    if (selected.length === 0) return
    const loaded = await Promise.all(
      selected.map(async (file) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })),
    )
    await enqueueImport(loaded)
  }

  return (
    <>
      <Button
        className="max-md:px-2"
        disabled={!canAssemble || importing}
        aria-label="Add PDF"
        title="Add one or more PDFs to this session"
        onClick={() => picker.current?.click()}
      >
        <Icon name="file-add" />
        <span className="max-md:hidden">{importing ? 'Adding…' : 'Add PDF'}</span>
      </Button>
      <input ref={picker} type="file" accept="application/pdf" multiple onChange={(e) => void onPick(e)} hidden />
    </>
  )
}
