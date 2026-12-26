import { beforeEach, describe, expect, it } from 'vitest'
import { engine } from '@/services/EngineClient.ts'
import { executeMcpTool } from '@/services/McpBridge.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { FakeEnginePort } from '@tests/fakes/FakeEnginePort.ts'

async function openReadyDocument(port: FakeEnginePort) {
  const opening = useDocumentStore.getState().open('sample.pdf', new Uint8Array([1, 2, 3]))
  await port.answerNext(
    { status: 'opened', version: '1.7', byteLength: 3, objectCount: 5, pageCount: 1, repaired: false, xfa: 'absent' },
    '1.0',
  )
  await port.answerNext([{ id: '1-0', width: 595, height: 842, rotate: 0 }], '1.0')
  await opening
}

describe('McpBridge', () => {
  let port: FakeEnginePort

  beforeEach(() => {
    port = new FakeEnginePort()
    engine.connect(port)
    useDocumentStore.getState().close()
  })

  it('rejects tool calls when no document is ready', async () => {
    await expect(executeMcpTool('list_pages', {})).rejects.toThrow('No PDF document is currently ready')
  })

  it('returns document info and pages', async () => {
    await openReadyDocument(port)
    const info = await executeMcpTool('get_document_info', {})
    expect(info).toMatchObject({
      name: 'sample.pdf',
      pageCount: 1,
      pages: [{ id: '1-0', width: 595, height: 842, rotate: 0 }],
    })
  })

  it('fetches page text paragraphs', async () => {
    await openReadyDocument(port)
    const call = executeMcpTool('get_page_text', { pageId: '1-0' })
    const paragraphs = [{ pageId: '1-0', lines: [0], text: 'Hello world' }]
    await port.answerNext(paragraphs, '1.0')
    expect(await call).toEqual({ pageId: '1-0', paragraphs })
  })

  it('executes replace_text and marks dirty pages changed', async () => {
    await openReadyDocument(port)
    const beforeChanges = useDocumentStore.getState().changes
    const call = executeMcpTool('replace_text', {
      targets: [{ pageId: '1-0', lines: [0] }],
      mode: 'substring',
      find: 'Hello',
      to: 'Hi',
    })
    expect(port.requests.at(-1)).toMatchObject({
      kind: 'editTextMatches',
      request: {
        targets: [{ pageId: '1-0', lines: [0], replacementText: null }],
        replace: { mode: { kind: 'substring', find: 'Hello', to: 'Hi', caseSensitive: false }, anchor: 'auto' },
      },
    })
    await port.answerNext({ dirtyPages: ['1-0'] }, '2.0')
    expect(await call).toEqual({ ok: true, dirtyPages: ['1-0'] })
    expect(useDocumentStore.getState().changes).toBe(beforeChanges + 1)
    expect(useDocumentStore.getState().pageRevisions['1-0']).toBe(1)
  })

  it('rotates pages and updates document store pages', async () => {
    await openReadyDocument(port)
    const rotated = [{ id: '1-0', width: 842, height: 595, rotate: 90 }]
    const call = executeMcpTool('rotate_pages', { pageIds: ['1-0'], quarterTurns: 1 })
    await port.answerNext({ pages: rotated, dirtyPages: ['1-0'] }, '2.0')
    expect(await call).toEqual({ ok: true, pages: rotated, dirtyPages: ['1-0'] })
    const doc = useDocumentStore.getState().document
    expect(doc.phase === 'ready' && doc.pages).toEqual(rotated)
  })
})
