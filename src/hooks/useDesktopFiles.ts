import { useEffect } from 'react'
import { useOpenFiles } from '@/hooks/useOpenFile.ts'
import { DesktopFiles } from '@/services/DesktopFiles.ts'

export function useDesktopFiles() {
  const openFiles = useOpenFiles()
  useEffect(() => DesktopFiles.watch(openFiles), [openFiles])
}
