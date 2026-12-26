import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { DocumentLibrary } from '@/services/DocumentLibrary.ts'

function createLibrary() {
  let clock = 1000
  const library = new DocumentLibrary(new IDBFactory(), () => clock)
  return { library, tick: () => (clock += 1000) }
}

describe('DocumentLibrary', () => {
  it('keeps added files with their bytes and lists the last opened first', async () => {
    const { library, tick } = createLibrary()
    const first = await library.add('first.pdf', new Uint8Array([1, 2, 3]))
    tick()
    const second = await library.add('second.pdf', new Uint8Array([4]))
    expect((await library.list()).map((file) => file.name)).toEqual(['second.pdf', 'first.pdf'])
    tick()
    const opened = await library.open(first.id)
    expect(opened?.bytes).toEqual(new Uint8Array([1, 2, 3]))
    expect((await library.list()).map((file) => file.id)).toEqual([first.id, second.id])
  })

  it('replaces the bytes of a file and notes when and how large', async () => {
    const { library, tick } = createLibrary()
    const file = await library.add('report.pdf', new Uint8Array([1]))
    tick()
    const replaced = await library.replace(file.id, new Uint8Array([1, 2, 3, 4]), file.modified)
    const [stored] = await library.list()
    expect(stored).toMatchObject({ size: 4, modified: 2000, opened: 1000 })
    expect(replaced).toEqual(stored)
    expect((await library.open(file.id))?.bytes).toEqual(new Uint8Array([1, 2, 3, 4]))
  })

  it('forgets removed files and answers unknown ones with nothing', async () => {
    const { library } = createLibrary()
    const file = await library.add('gone.pdf', new Uint8Array([1]))
    await library.remove(file.id)
    expect(await library.list()).toEqual([])
    expect(await library.open(file.id)).toBeNull()
    await expect(library.replace(file.id, new Uint8Array([2]), file.modified)).rejects.toThrow('no longer stored')
  })

  it('refuses to overwrite a version newer than the one the caller started from', async () => {
    const { library } = createLibrary()
    const file = await library.add('shared.pdf', new Uint8Array([1]))
    const first = await library.replace(file.id, new Uint8Array([2]), file.modified)
    expect(first?.modified).toBeGreaterThan(file.modified)
    expect(await library.replace(file.id, new Uint8Array([3]), file.modified)).toBeNull()
    expect((await library.open(file.id))?.bytes).toEqual(new Uint8Array([2]))
    expect(await library.replace(file.id, new Uint8Array([4]), first?.modified ?? 0)).toMatchObject({ size: 1 })
  })

  it('stores immutable originals, history, and deduplicated blobs and clears them on remove', async () => {
    const { library, tick } = createLibrary()
    const file = await library.add('doc.pdf', new Uint8Array([1, 2, 3]))
    expect(await library.getOriginal(file.id)).toEqual(new Uint8Array([1, 2, 3]))
    expect(await library.getHistory(file.id)).toBeNull()

    tick()
    const history = {
      version: 2 as const,
      headId: null,
      branches: { main: { id: 'main', name: 'Main', colorIndex: 0, tipId: null } },
      nodes: {},
      fonts: [],
      nextBranchNumber: 2,
    }
    const replaced = await library.replace(file.id, new Uint8Array([9, 9]), file.modified, {
      history,
      blobs: [
        { hash: 'abc', bytes: new Uint8Array([7, 8]) },
        { hash: 'abc', bytes: new Uint8Array([7, 8]) },
      ],
    })
    expect(replaced).not.toBeNull()
    expect(await library.getOriginal(file.id)).toEqual(new Uint8Array([1, 2, 3]))
    expect(await library.getHistory(file.id)).toEqual(history)
    expect((await library.getBlobs(['abc'])).get('abc')).toEqual(new Uint8Array([7, 8]))

    tick()
    const reset = await library.resetBaseline(file.id, new Uint8Array([5, 5]), history)
    expect(reset).not.toBeNull()
    expect(await library.getOriginal(file.id)).toEqual(new Uint8Array([5, 5]))
    expect((await library.open(file.id))?.bytes).toEqual(new Uint8Array([5, 5]))

    await library.remove(file.id)
    expect(await library.getOriginal(file.id)).toBeNull()
    expect(await library.getHistory(file.id)).toBeNull()
  })

  it('upgrades a v1 database cleanly and falls back to contents for original', async () => {
    const factory = new IDBFactory()
    await new Promise<void>((resolve, reject) => {
      const opening = factory.open('tintenfisch-files', 1)
      opening.onupgradeneeded = () => {
        opening.result.createObjectStore('files', { keyPath: 'id' })
        opening.result.createObjectStore('contents')
      }
      opening.onsuccess = () => {
        const db = opening.result
        const tx = db.transaction(['files', 'contents'], 'readwrite')
        tx.objectStore('files').put({ id: 'legacy', name: 'legacy.pdf', size: 2, opened: 1, modified: 1 })
        tx.objectStore('contents').put(new Uint8Array([4, 5]), 'legacy')
        tx.oncomplete = () => {
          db.close()
          resolve()
        }
        tx.onerror = () => reject(tx.error)
      }
      opening.onerror = () => reject(opening.error)
    })

    const library = new DocumentLibrary(factory)
    expect(await library.getOriginal('legacy')).toEqual(new Uint8Array([4, 5]))
    expect(await library.getHistory('legacy')).toBeNull()
  })
})
