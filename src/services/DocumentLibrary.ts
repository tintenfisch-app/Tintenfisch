import { normalizeHistory, type StoredHistory } from '@/lib/historyCodec.ts'

export interface StoredFile {
  id: string
  name: string
  size: number
  opened: number
  modified: number
}

export interface HistoryBlob {
  hash: string
  bytes: Uint8Array
}

export interface HistorySave {
  history: StoredHistory
  blobs: readonly HistoryBlob[]
}

interface Stores {
  transaction: IDBTransaction
  files: IDBObjectStore
  contents: IDBObjectStore
  originals: IDBObjectStore
  history: IDBObjectStore
  blobs: IDBObjectStore
  sections: IDBObjectStore
}

const DATABASE = 'tintenfisch-files'
const VERSION = 3
const FILES = 'files'
const CONTENTS = 'contents'
const ORIGINALS = 'originals'
const HISTORY = 'history'
const BLOBS = 'blobs'
const SECTIONS = 'sections'
const ALL_STORES = [FILES, CONTENTS, ORIGINALS, HISTORY, BLOBS, SECTIONS]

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

export class DocumentLibrary {
  readonly #database: Promise<IDBDatabase>
  readonly #now: () => number

  constructor(factory: IDBFactory, now: () => number = Date.now) {
    this.#now = now
    const opening = factory.open(DATABASE, VERSION)
    opening.onupgradeneeded = () => {
      const database = opening.result
      for (const name of ALL_STORES) {
        if (!database.objectStoreNames.contains(name)) database.createObjectStore(name, name === FILES ? { keyPath: 'id' } : undefined)
      }
    }
    this.#database = settled(opening)
  }

  async list(): Promise<StoredFile[]> {
    const files = await this.#read((stores) => settled(stores.files.getAll() as IDBRequest<StoredFile[]>))
    return files.sort((left, right) => right.opened - left.opened)
  }

  async add(name: string, bytes: Uint8Array): Promise<StoredFile> {
    const now = this.#now()
    const file: StoredFile = { id: crypto.randomUUID(), name, size: bytes.byteLength, opened: now, modified: now }
    await this.#write((stores) => {
      stores.files.put(file)
      stores.contents.put(bytes.slice(), file.id)
      stores.originals.put(bytes.slice(), file.id)
    })
    return file
  }

  async open(id: string): Promise<{ file: StoredFile; bytes: Uint8Array } | null> {
    const [file, bytes] = await this.#read((stores) =>
      Promise.all([settled(stores.files.get(id) as IDBRequest<StoredFile | undefined>), settled(stores.contents.get(id) as IDBRequest<Uint8Array | undefined>)]),
    )
    if (!file || !bytes) return null
    const opened = { ...file, opened: this.#now() }
    await this.#write((stores) => stores.files.put(opened))
    return { file: opened, bytes }
  }

  async getOriginal(id: string): Promise<Uint8Array | null> {
    const [original, current] = await this.#read((stores) =>
      Promise.all([
        settled(stores.originals.get(id) as IDBRequest<Uint8Array | undefined>),
        settled(stores.contents.get(id) as IDBRequest<Uint8Array | undefined>),
      ]),
    )
    if (original) return original.slice()
    return current ? current.slice() : null
  }

  async getHistory(id: string): Promise<StoredHistory | null> {
    const stored = await this.#read((stores) => settled(stores.history.get(id) as IDBRequest<unknown>))
    return stored ? normalizeHistory(stored) : null
  }

  async getSections(id: string): Promise<unknown | null> {
    const stored = await this.#read((stores) => settled(stores.sections.get(id) as IDBRequest<unknown>))
    return stored ?? null
  }

  async saveSections(id: string, payload: unknown, blobs: readonly HistoryBlob[] = []): Promise<void> {
    await this.#write((stores) => {
      for (const blob of blobs) stores.blobs.put(blob.bytes.slice(), blob.hash)
      stores.sections.put(payload, id)
    })
  }

  async hydrateFromPieceInfo(id: string, original: Uint8Array, history: StoredHistory, blobs: readonly HistoryBlob[]): Promise<void> {
    await this.#write((stores) => {
      stores.originals.put(original.slice(), id)
      for (const blob of blobs) stores.blobs.put(blob.bytes.slice(), blob.hash)
      stores.history.put(history, id)
    })
  }

  async getBlobs(hashes: readonly string[]): Promise<Map<string, Uint8Array>> {
    const unique = [...new Set(hashes)]
    if (unique.length === 0) return new Map()
    const entries = await this.#read((stores) =>
      Promise.all(
        unique.map(async (hash) => [hash, await settled(stores.blobs.get(hash) as IDBRequest<Uint8Array | undefined>)] as const),
      ),
    )
    const found = new Map<string, Uint8Array>()
    for (const [hash, bytes] of entries) {
      if (bytes) found.set(hash, bytes.slice())
    }
    return found
  }

  async saveHistory(id: string, history: StoredHistory, blobs: readonly HistoryBlob[] = []): Promise<void> {
    await this.#write((stores) => {
      for (const blob of blobs) stores.blobs.put(blob.bytes.slice(), blob.hash)
      stores.history.put(history, id)
    })
  }

  async resetBaseline(id: string, bytes: Uint8Array, history: StoredHistory, basedOn?: number): Promise<StoredFile | null> {
    const { transaction, files, contents, originals, history: historyStore } = await this.#stores('readwrite')
    const stored = await settled(files.get(id) as IDBRequest<StoredFile | undefined>)
    if (!stored) throw new Error('the document is no longer stored')
    if (basedOn !== undefined && stored.modified !== basedOn) return null
    const file = { ...stored, size: bytes.byteLength, modified: Math.max(this.#now(), stored.modified + 1) }
    files.put(file)
    contents.put(bytes.slice(), id)
    originals.put(bytes.slice(), id)
    historyStore.put(history, id)
    await finished(transaction)
    return file
  }

  async replace(id: string, bytes: Uint8Array, basedOn: number, historySave?: HistorySave): Promise<StoredFile | null> {
    const { transaction, files, contents, history: historyStore, blobs } = await this.#stores('readwrite')
    const stored = await settled(files.get(id) as IDBRequest<StoredFile | undefined>)
    if (!stored) throw new Error('the document is no longer stored')
    if (stored.modified !== basedOn) return null
    const file = { ...stored, size: bytes.byteLength, modified: Math.max(this.#now(), stored.modified + 1) }
    files.put(file)
    contents.put(bytes.slice(), id)
    if (historySave) {
      for (const blob of historySave.blobs) blobs.put(blob.bytes.slice(), blob.hash)
      historyStore.put(historySave.history, id)
    }
    await finished(transaction)
    return file
  }

  async remove(id: string): Promise<void> {
    await this.#write((stores) => {
      stores.files.delete(id)
      stores.contents.delete(id)
      stores.originals.delete(id)
      stores.history.delete(id)
      stores.sections.delete(id)
    })
  }

  async #read<T>(work: (stores: Stores) => Promise<T>): Promise<T> {
    return work(await this.#stores('readonly'))
  }

  async #write(work: (stores: Stores) => void): Promise<void> {
    const stores = await this.#stores('readwrite')
    work(stores)
    await finished(stores.transaction)
  }

  async #stores(mode: IDBTransactionMode): Promise<Stores> {
    const transaction = (await this.#database).transaction(ALL_STORES, mode)
    return {
      transaction,
      files: transaction.objectStore(FILES),
      contents: transaction.objectStore(CONTENTS),
      originals: transaction.objectStore(ORIGINALS),
      history: transaction.objectStore(HISTORY),
      blobs: transaction.objectStore(BLOBS),
      sections: transaction.objectStore(SECTIONS),
    }
  }
}

export const documentLibrary = new DocumentLibrary(indexedDB)
