import { useEffect } from 'react'
import { useCommentsStore } from '@/stores/commentsStore.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import { useFormsStore } from '@/stores/formsStore.ts'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { useObjectSelectionStore } from '@/stores/objectSelectionStore.ts'
import { useTextMatchStore } from '@/stores/textMatchStore.ts'
import { useVectorsStore } from '@/stores/vectorsStore.ts'
import { useLinksStore } from '@/stores/linksStore.ts'
import { usePrintStore } from '@/stores/printStore.ts'
import { useSelectionStore } from '@/stores/selectionStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'

const NOT_TYPED = ['checkbox', 'radio', 'button', 'submit', 'file', 'range', 'color']

function isEditable(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
}

function typesText(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return !('editInput' in target.dataset)
  return target instanceof HTMLInputElement && !NOT_TYPED.includes(target.type)
}

function removeSelected(event: KeyboardEvent, remove: () => Promise<void>) {
  if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault()
    void remove()
  }
}

export function clearAllSelections(): boolean {
  const editing = useEditingStore.getState()
  const textMatch = useTextMatchStore.getState()
  const selection = useSelectionStore.getState()
  const comments = useCommentsStore.getState()
  const forms = useFormsStore.getState()
  const images = useImagesStore.getState()
  const objectSelection = useObjectSelectionStore.getState()
  const vectors = useVectorsStore.getState()
  const links = useLinksStore.getState()

  const hasEditing = Boolean(editing.session() || editing.active)
  const hasTextMatch = Boolean(
    textMatch.source ||
      textMatch.matches.length > 0 ||
      textMatch.selectedKeys.length > 0 ||
      textMatch.pickedBlocks.length > 0 ||
      textMatch.renaming ||
      textMatch.liveSync,
  )
  const hasImages = Boolean(
    images.selected || images.focused || images.selectedMany.length > 0 || images.allMatchingSelected || images.matching.length > 0,
  )
  const hasVectors = Boolean(vectors.selectedCount() > 0 || vectors.matches.length > 0 || vectors.matchQuery !== null)
  const hasObjectMatch = Boolean(objectSelection.matchQuery || objectSelection.matches.length > 0)
  const hadAny = Boolean(
    hasEditing ||
      hasTextMatch ||
      selection.selection ||
      comments.selected ||
      forms.selected ||
      hasImages ||
      hasVectors ||
      hasObjectMatch ||
      links.selected ||
      links.draft,
  )

  if (textMatch.liveSync) {
    void textMatch.cancelLiveSync()
    textMatch.clear()
  } else {
    if (editing.session()) void editing.commit()
    if (hasTextMatch || textMatch.probe) textMatch.clear()
  }
  if (selection.selection) selection.clear()
  if (comments.selected) comments.select(null)
  if (forms.selected) forms.select(null)
  if (hasImages) images.clearSelection()
  if (hasVectors) vectors.clearSelection()
  if (hasObjectMatch) objectSelection.closeMatchPopover()
  if (links.selected) links.select(null)
  if (links.draft) links.closeDraft()

  return hadAny
}

function press(event: KeyboardEvent) {
  const command = event.metaKey || event.ctrlKey
  const key = event.key.toLowerCase()
  const reverting = command && (key === 'z' || (key === 'y' && !event.shiftKey))
  if (reverting && !typesText(event.target)) {
    event.preventDefault()
    const editing = useEditingStore.getState()
    void (key === 'y' || event.shiftKey ? editing.redo() : editing.undo())
  }
  if (command && key === 'p') {
    event.preventDefault()
    usePrintStore.getState().openDialog()
  }
  if (event.key === 'Escape') {
    const onEditInput = event.target instanceof HTMLElement && 'editInput' in event.target.dataset
    const keepsEdit = event.target instanceof Element && Boolean(event.target.closest('[data-keeps-edit]'))
    if (isEditable(event.target) && !onEditInput && !keepsEdit) return
    event.preventDefault()
    const cleared = clearAllSelections()
    if (!cleared) useWorkspaceStore.getState().leaveTool()
    return
  }
  if (isEditable(event.target)) return
  const comments = useCommentsStore.getState()
  if (comments.placing && !command && (event.key.length === 1 || event.key === 'Backspace')) {
    event.preventDefault()
    comments.keep(event.key)
    return
  }
  const workspace = useWorkspaceStore.getState()
  const { tool } = workspace
  const forms = useFormsStore.getState()
  const images = useImagesStore.getState()
  const textMatch = useTextMatchStore.getState()
  const objectSelection = useObjectSelectionStore.getState()
  const arrowDelta = (ev: KeyboardEvent): [number, number] | null => {
    if (!ev.key.startsWith('Arrow')) return null
    const step = ev.shiftKey ? 10 : 1
    const map: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }
    return map[ev.key] ?? null
  }
  if ((tool === 'objects' || objectSelection.hasMixedSelection()) && !useEditingStore.getState().session() && !isEditable(event.target)) {
    if (tool === 'objects' && command && key === 'a') {
      event.preventDefault()
      void objectSelection.selectAllAcrossDocument()
      return
    }
    const counts = objectSelection.counts()
    if (counts.total > 0) {
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        void objectSelection.deleteSelected()
        return
      }
      const move = arrowDelta(event)
      if (move) {
        event.preventDefault()
        void objectSelection.moveSelected(move[0], move[1])
        return
      }
    }
  }
  if (tool === 'edit' && images.selectedCount() > 1 && !useEditingStore.getState().session() && !isEditable(event.target)) {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      void images.removeSelected()
      return
    }
    const move = arrowDelta(event)
    if (move) {
      event.preventDefault()
      void images.nudgeSelected(move[0], move[1])
      return
    }
  }
  const onEditInput = event.target instanceof HTMLElement && 'editInput' in event.target.dataset
  if (tool === 'edit' && event.key === 'F2' && (!isEditable(event.target) || onEditInput)) {
    const active = useEditingStore.getState().active
    if (active) {
      event.preventDefault()
      void textMatch.startRename()
      return
    }
  }
  if (tool === 'edit' && textMatch.pickedBlocks.length > 0 && !useEditingStore.getState().session() && !isEditable(event.target)) {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      void textMatch.deleteSelected()
      return
    }
    if (event.key.startsWith('Arrow')) {
      const step = event.shiftKey ? 10 : 1
      const delta: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      }
      const move = delta[event.key]
      if (move) {
        event.preventDefault()
        void textMatch.applyOffset(move[0], move[1])
        return
      }
    }
  }
  const vectors = useVectorsStore.getState()
  if (tool === 'shapes' && !isEditable(event.target)) {
    if (command && key === 'a') {
      event.preventDefault()
      void vectors.selectAllAcrossDocument()
      return
    }
    if (vectors.selectedCount() > 0 && event.key.startsWith('Arrow')) {
      const step = event.shiftKey ? 10 : 1
      const delta: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      }
      const move = delta[event.key]
      if (move) {
        event.preventDefault()
        void vectors.nudgeSelected(move[0], move[1])
        return
      }
    }
  }
  const links = useLinksStore.getState()
  if (comments.selected) removeSelected(event, comments.removeSelected)
  if (tool === 'form' && forms.selected) removeSelected(event, forms.deleteSelected)
  if (images.selected) removeSelected(event, images.removeSelected)
  if (tool === 'shapes' && vectors.selectedCount() > 0) removeSelected(event, vectors.removeSelected)
  if (tool === 'link' && links.selected && !links.draft) removeSelected(event, links.removeSelected)
}

function copy(event: ClipboardEvent) {
  const text = useSelectionStore.getState().selection?.text ?? ''
  if (!text || isEditable(event.target)) return
  event.clipboardData?.setData('text/plain', text)
  event.preventDefault()
}

export function useKeyboardShortcuts() {
  useEffect(() => {
    document.addEventListener('keydown', press)
    document.addEventListener('copy', copy)
    return () => {
      document.removeEventListener('keydown', press)
      document.removeEventListener('copy', copy)
    }
  }, [])
}
