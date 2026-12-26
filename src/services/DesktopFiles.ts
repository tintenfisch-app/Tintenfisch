import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export class DesktopFiles {
  static watch(openBatch: (files: Array<{ name: string; bytes: Uint8Array }>) => Promise<void>): () => void {
    if (!isTauri()) return () => {}
    const openPending = async () => {
      const files: Array<{ name: string; bytes: Uint8Array }> = []
      for (const path of await invoke<string[]>('opened_files')) {
        const bytes = await invoke<ArrayBuffer>('read_opened_file', { path }).catch(() => null)
        if (bytes) files.push({ name: path.split(/[\\/]/).pop() ?? path, bytes: new Uint8Array(bytes) })
      }
      if (files.length > 0) await openBatch(files)
    }
    const unlisten = listen('opened-files', () => void openPending())
    void openPending()
    return () => void unlisten.then((stop) => stop())
  }
}
