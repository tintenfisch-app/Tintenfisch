import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/Button.tsx'
import { Dialog, DialogActions } from '@/components/ui/Dialog.tsx'
import { Input } from '@/components/ui/Field.tsx'
import { Notice } from '@/components/ui/Text.tsx'
import { useSectionsStore } from '@/stores/sectionsStore.ts'

export function ImportQueueDialog() {
  const { prompt, submitLockedPassword, resolveMismatch, skipCurrentPrompt } = useSectionsStore()
  const [password, setPassword] = useState('')
  if (!prompt) return null

  if (prompt.kind === 'locked') {
    const submit = (event: FormEvent) => {
      event.preventDefault()
      const pw = password
      setPassword('')
      void submitLockedPassword(pw)
    }

    return (
      <Dialog title="Password required" titleId="import-locked-title" role="alertdialog">
        <form className="flex flex-col gap-3" onSubmit={submit}>
          <p className="m-0 text-sm text-ink-body">
            <strong className="font-bold text-ink-strong">{prompt.name}</strong> is password-protected. Enter its password to include it in this session, or skip it to continue importing the rest.
          </p>
          {prompt.wrongPassword && <Notice role="alert">Incorrect password. Please try again.</Notice>}
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            aria-label="Password"
            autoFocus
          />
          <DialogActions>
            <Button onClick={() => { setPassword(''); void skipCurrentPrompt() }}>
              Skip
            </Button>
            <Button type="submit" look="primary">
              Unlock &amp; add
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    )
  }

  return (
    <Dialog title="Embedded history mismatch" titleId="import-mismatch-title" role="alertdialog">
      <div className="flex flex-col gap-3">
        <p className="m-0 text-sm text-ink-body">
          <strong className="font-bold text-ink-strong">{prompt.name}</strong> contains Tintenfisch edit history{prompt.lastModified ? ` (saved ${prompt.lastModified})` : ''}, but the visible PDF was modified outside Tintenfisch.
        </p>
        <p className="m-0 text-sm text-ink-muted">
          Choose whether to load its embedded history, keep the visible PDF and start a fresh history, or skip this file.
        </p>
        <DialogActions>
          <Button onClick={() => void resolveMismatch('skip')}>Skip</Button>
          <Button onClick={() => void resolveMismatch('visible')}>Keep visible PDF</Button>
          <Button look="primary" autoFocus onClick={() => void resolveMismatch('embedded')}>
            Load embedded history
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  )
}
