import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseCatalog } from '@/services/fontCatalog.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import { FAILED_FONT_WARNING, OFFLINE_FONT_WARNING, useFontStore } from '@/stores/fontStore.ts'
import { useToastStore } from '@/stores/toastStore.ts'
import type { PageFont } from '@/types/protocol.ts'
import { FakeEnginePort } from '@tests/fakes/FakeEnginePort.ts'

const download = vi.hoisted(() => vi.fn(async (url: string) => new TextEncoder().encode(url)))

vi.mock('@/services/fontCatalog.ts', async (importOriginal) => {
  const catalog = await importOriginal<{ parseCatalog: typeof parseCatalog }>()
  const families = catalog.parseCatalog({ fontsource: [], fontshare: [['cabinet-grotesk', 'Cabinet Grotesk', 'sans', [[700, false, 'bold']]]] })
  return { ...catalog, catalogFamilies: async () => families, downloadFont: download }
})

const cabinet: PageFont = {
  name: 'F1',
  font: 'Cabinet Grotesk Bold',
  baseFont: 'AAAAAA+false',
  embedded: true,
  family: 'sans',
  bold: true,
  italic: false,
  weight: 700,
}

let port: FakeEnginePort
let memory: Map<string, string>
const refresh = vi.fn(async () => {})

beforeEach(() => {
  port = FakeEnginePort.attach()
  memory = new Map()
  vi.stubGlobal('localStorage', { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => void memory.set(key, value) })
  vi.stubGlobal('navigator', { onLine: true })
  download.mockReset()
  download.mockImplementation(async (url: string) => new TextEncoder().encode(url))
  refresh.mockClear()
  useToastStore.getState().clear('fonts')
  useDocumentStore.setState({ document: { phase: 'empty' } })
  useEditingStore.setState({ refresh, active: null, fonts: [] })
  useFontStore.setState({ downloads: 'unknown', asking: false })
})

const fonts = () => useFontStore.getState()
const show = (shown: PageFont[]) => useEditingStore.setState({ fonts: shown })

describe('fontStore', () => {
  it('answers at once when downloads are allowed', async () => {
    useFontStore.setState({ downloads: 'allowed' })
    expect(await fonts().request()).toBe(true)
    expect(fonts().asking).toBe(false)
  })

  it('asks again on request even after a refusal and waits for the answer', async () => {
    useFontStore.setState({ downloads: 'refused' })
    const answer = fonts().request()
    expect(fonts()).toMatchObject({ downloads: 'refused', asking: true })
    fonts().answer(true)
    expect(await answer).toBe(true)
    expect(memory.get('tintenfisch.fontDownloads')).toBe('allowed')
  })

  it('stays offline when downloads were refused', async () => {
    useFontStore.setState({ downloads: 'refused' })
    show([cabinet])
    await Promise.resolve()
    expect(fonts().asking).toBe(false)
    expect(download).not.toHaveBeenCalled()
  })

  it('automatically downloads both embedded and non-embedded fonts without prompting when unknown', async () => {
    useEditingStore.setState({
      active: {
        pageId: '3-0',
        frame: { x: 0, y: 0, width: 10, height: 10, angle: 0 },
        caret: null,
        selection: [],
        look: { font: null, size: 12, bold: false, italic: false, color: [0, 0, 0] },
      },
    })
    show([cabinet, { ...cabinet, name: 'F2', baseFont: 'Helvetica-Unref', embedded: false }])
    await vi.waitFor(() => expect(port.requests).toHaveLength(2))
    expect(fonts().asking).toBe(false)
    expect(download).toHaveBeenCalledWith('https://cdn.fontshare.com/wf/bold.ttf')
    const keys = port.requests.map((r) => (r as { key: string }).key).sort()
    expect(keys).toEqual(['AAAAAA+false', 'Helvetica-Unref'])
    for (const req of port.requests) {
      port.answer({ id: req.id, ok: true, result: undefined, revision: '' })
    }
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce())
    show([cabinet])
    await Promise.resolve()
    expect(download).toHaveBeenCalledTimes(2)
  })

  it('loads a chosen catalog font once in the weight closest to the text', async () => {
    useFontStore.setState({ downloads: 'allowed' })
    const [family] = parseCatalog({ fontsource: [['inter', 'Inter', 'sans-serif', [400, 700], false, false]], fontshare: [] })
    const choosing = fonts().catalogFont(family, 700, false)
    await vi.waitFor(() => expect(port.requests.at(-1)).toMatchObject({ kind: 'registerFontReplacement', key: 'fontsource:inter:700:normal' }))
    await port.answerNext(undefined)
    expect(await choosing).toEqual({ kind: 'catalog', key: 'fontsource:inter:700:normal', source: 'fontsource', id: 'inter', family: 'Inter', weight: 700, italic: false })
    expect(download).toHaveBeenCalledWith('https://cdn.jsdelivr.net/fontsource/fonts/inter@latest/latin-700-normal.ttf')
    const requests = port.requests.length
    await fonts().catalogFont(family, 700, false)
    expect(port.requests).toHaveLength(requests)
  })

  it('shows a warning toast when offline on document load and retries once online', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    useDocumentStore.setState({
      document: {
        phase: 'ready',
        name: 'sample.pdf',
        session: 1,
        pages: [{ id: '3-0', width: 600, height: 800, rotate: 0 }],
        version: '1.7',
        byteLength: 100,
        objectCount: 10,
        pageCount: 1,
        repaired: false,
        xfa: 'absent',
      },
    })
    await vi.waitFor(() => expect(useToastStore.getState().toasts.fonts).toBe(OFFLINE_FONT_WARNING))
    expect(download).not.toHaveBeenCalled()

    // Back online, but CDN fetch fails -> shows failed download warning without marking font tried.
    vi.stubGlobal('navigator', { onLine: true })
    download.mockRejectedValueOnce(new Error('network down'))
    const retrying = fonts().preloadDocumentFonts()
    await vi.waitFor(() => expect(port.requests.at(-1)).toMatchObject({ kind: 'pageFonts', pageId: '3-0' }))
    await port.answerNext([{ ...cabinet, baseFont: 'BBBBBB+CabinetRetry' }])
    await retrying
    expect(useToastStore.getState().toasts.fonts).toBe(FAILED_FONT_WARNING)

    // Subsequent retry succeeds and clears the warning toast.
    download.mockImplementation(async (url: string) => new TextEncoder().encode(url))
    const succeeding = fonts().preloadDocumentFonts()
    await vi.waitFor(() => expect(port.requests.at(-1)).toMatchObject({ kind: 'pageFonts', pageId: '3-0' }))
    await port.answerNext([{ ...cabinet, baseFont: 'BBBBBB+CabinetRetry' }])
    await vi.waitFor(() => expect(port.requests.at(-1)).toMatchObject({ kind: 'registerFontReplacement', key: 'BBBBBB+CabinetRetry' }))
    await port.answerNext(undefined)
    await succeeding
    expect(useToastStore.getState().toasts.fonts).toBeUndefined()
  })

  it('registers available font subsets even if a secondary subset URL fails, and falls back to alternate candidates', async () => {
    useFontStore.setState({ downloads: 'allowed' })
    const [roboto] = parseCatalog({ fontsource: [['roboto', 'Roboto', 'sans-serif', [400], false, true]], fontshare: [] })
    download.mockImplementationOnce(async (url: string) => new TextEncoder().encode(url))
    download.mockRejectedValueOnce(new Error('404 latin-ext'))
    const choosing = fonts().catalogFont(roboto, 400, false)
    await vi.waitFor(() => expect(port.requests.at(-1)).toMatchObject({ kind: 'registerFontReplacement', key: 'fontsource:roboto:400:normal' }))
    await port.answerNext(undefined)
    expect(await choosing).toMatchObject({ family: 'Roboto', weight: 400 })
  })
})
