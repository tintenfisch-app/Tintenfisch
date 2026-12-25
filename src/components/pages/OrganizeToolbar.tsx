import { useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { FileDownload } from '@/services/FileDownload.ts'
import { IconButton } from '@/components/ui/IconButton.tsx'
import { usePagesStore } from '@/stores/pagesStore.ts'
import { useThemesStore } from '@/stores/themesStore.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useViewportStore } from '@/stores/viewportStore.ts'
import { usePermission } from '@/hooks/usePermission.ts'
import type { ThemeRole } from '@/types/protocol.ts'
import { Button } from '@/components/ui/Button.tsx'
import { Input } from '@/components/ui/Field.tsx'
import { Notice } from '@/components/ui/Text.tsx'

const TEMPLATE_ROLES: { role: ThemeRole; label: string }[] = [
  { role: 'cover', label: 'Cover' },
  { role: 'divider', label: 'Divider' },
  { role: 'content', label: 'Content' },
  { role: 'closing', label: 'Closing' },
]

export function OrganizeToolbar() {
  const organize = usePagesStore()
  const themes = useThemesStore()
  const viewport = useViewportStore()
  const doc = useDocumentStore((s) => s.document)
  const { selection, notice, lockedInsert } = organize
  const [password, setPassword] = useState('')
  const [showTemplates, setShowTemplates] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const nothingSelected = selection.size === 0
  const organizing = usePermission('assemble')
  const canModify = usePermission('modifyContent')

  async function insertFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) await organize.insertFile(file.name, new Uint8Array(await file.arrayBuffer()))
  }

  async function extract() {
    const extracted = await organize.extract()
    if (extracted) await FileDownload.offer(extracted.name, extracted.bytes)
  }

  function unlock(event: FormEvent) {
    event.preventDefault()
    void organize.unlockInsert(password)
    setPassword('')
  }

  async function insertTemplate(role: ThemeRole) {
    if (doc.phase !== 'ready') return
    const order = doc.pages.map((p) => p.id)
    const lastSelected = selection.inOrder(order).at(-1)
    const refPage = doc.pages.find((p) => p.id === lastSelected) ?? doc.pages[0]
    const before = lastSelected ? (order[order.indexOf(lastSelected) + 1] ?? null) : null
    const insertedId = await themes.insertThemedPage(role, before, refPage?.width ?? 595, refPage?.height ?? 842)
    setShowTemplates(false)
    if (insertedId) viewport.focusPage(insertedId)
  }

  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-separator pb-3" role="toolbar" aria-label="Organize pages">
      <IconButton icon="rotate-ccw" label="Rotate left" disabled={nothingSelected || !organizing} onClick={() => void organize.rotate(-1)} />
      <IconButton icon="rotate-cw" label="Rotate right" disabled={nothingSelected || !organizing} onClick={() => void organize.rotate(1)} />
      <IconButton icon="delete" label="Delete pages" disabled={nothingSelected || !organizing} onClick={() => void organize.deleteSelected()} />
      <IconButton icon="export" label="Extract pages" disabled={nothingSelected} onClick={() => void extract()} />
      <span className="mx-1 h-5 w-px bg-separator" />
      <IconButton icon="file-add" label="Insert blank page" disabled={!organizing} onClick={() => void organize.insertBlank()} />
      <IconButton
        icon="mask"
        label="New themed page"
        look={showTemplates ? 'toggled' : null}
        pressed={showTemplates}
        disabled={!organizing || !canModify}
        onClick={() => setShowTemplates((open) => !open)}
      />
      <IconButton icon="import" label="Insert from file" disabled={!organizing} onClick={() => picker.current?.click()} />
      <input ref={picker} type="file" accept="application/pdf" onChange={insertFile} hidden />
      {showTemplates && (
        <div className="mt-2 flex w-full flex-wrap items-center gap-1.5" role="group" aria-label="Themed page templates">
          {TEMPLATE_ROLES.map(({ role, label }) => (
            <Button key={role} disabled={themes.busy} onClick={() => void insertTemplate(role)}>
              {label}
            </Button>
          ))}
        </div>
      )}
      {lockedInsert && (
        <form className="mt-2 flex w-full flex-wrap items-center gap-2" onSubmit={unlock}>
          <span className="w-full text-ink-strong">{lockedInsert.wrongPassword ? 'Wrong password' : `${lockedInsert.name} is protected`}</span>
          <Input type="password" className="flex-1" value={password} onChange={(event) => setPassword(event.target.value)} aria-label="Password" autoFocus />
          <Button onClick={() => organize.cancelInsert()}>
            Cancel
          </Button>
          <Button type="submit" look="primary">
            Insert
          </Button>
        </form>
      )}
      {notice && (
        <Notice className="w-full">{notice}</Notice>
      )}
    </div>
  )
}
