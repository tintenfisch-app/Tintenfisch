import { useNavigate } from '@tanstack/react-router'
import { useCallback } from 'react'
import { useLibraryStore } from '@/stores/libraryStore.ts'

export function useOpenFile(): (name: string, bytes: Uint8Array) => Promise<void> {
  const navigate = useNavigate()
  return useCallback(
    async (name: string, bytes: Uint8Array) => {
      const id = await useLibraryStore.getState().openNew(name, bytes)
      if (id) await navigate({ to: '/documents/$documentId', params: { documentId: id } })
      else if (useLibraryStore.getState().current === null) await navigate({ to: '/' })
    },
    [navigate],
  )
}

export function useOpenFiles(): (files: Array<{ name: string; bytes: Uint8Array }>) => Promise<void> {
  const navigate = useNavigate()
  return useCallback(
    async (files: Array<{ name: string; bytes: Uint8Array }>) => {
      if (files.length === 0) return
      const id =
        files.length === 1
          ? await useLibraryStore.getState().openNew(files[0].name, files[0].bytes)
          : await useLibraryStore.getState().openBatch(files)
      if (id) await navigate({ to: '/documents/$documentId', params: { documentId: id } })
      else if (useLibraryStore.getState().current === null) await navigate({ to: '/' })
    },
    [navigate],
  )
}
