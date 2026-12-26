import type { BackgroundFit, ThemeBlend, ThemeRole } from '@/types/protocol.ts'

export interface SavedThemePreset {
  id: string
  name: string
  kind: 'customImage' | 'builtinPreset'
  createdAt: number
  /** For builtinPreset */
  themeId?: string
  variantId?: string
  role?: ThemeRole
  texture?: boolean
  /** For customImage (stored as PNG/JPEG bytes so WASM embeds directly) */
  bytes?: Uint8Array
  fit?: BackgroundFit
  /** Small data URL preview for fast gallery display */
  previewUrl?: string
  opacity: number
  blend: ThemeBlend
}

const DATABASE = 'tintenfisch-themes'
const PRESETS = 'presets'

function settled<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}

export class ThemeLibrary {
  readonly #database: Promise<IDBDatabase>

  constructor(factory: IDBFactory = indexedDB) {
    const opening = factory.open(DATABASE, 1)
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore(PRESETS, { keyPath: 'id' })
    }
    this.#database = settled(opening)
  }

  async list(): Promise<SavedThemePreset[]> {
    const database = await this.#database
    const transaction = database.transaction(PRESETS, 'readonly')
    const store = transaction.objectStore(PRESETS)
    const items = (await settled(store.getAll() as IDBRequest<SavedThemePreset[]>)) ?? []
    return items.sort((a, b) => b.createdAt - a.createdAt)
  }

  async save(preset: Omit<SavedThemePreset, 'id' | 'createdAt'>): Promise<SavedThemePreset> {
    const saved: SavedThemePreset = {
      ...preset,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
    }
    const database = await this.#database
    const transaction = database.transaction(PRESETS, 'readwrite')
    transaction.objectStore(PRESETS).put(saved)
    await finished(transaction)
    return saved
  }

  async update(preset: SavedThemePreset): Promise<SavedThemePreset> {
    const database = await this.#database
    const transaction = database.transaction(PRESETS, 'readwrite')
    transaction.objectStore(PRESETS).put(preset)
    await finished(transaction)
    return preset
  }

  async remove(id: string): Promise<void> {
    const database = await this.#database
    const transaction = database.transaction(PRESETS, 'readwrite')
    transaction.objectStore(PRESETS).delete(id)
    await finished(transaction)
  }
}

let shared: ThemeLibrary | null = null

export function themeLibrary(): ThemeLibrary {
  if (!shared) shared = new ThemeLibrary()
  return shared
}
