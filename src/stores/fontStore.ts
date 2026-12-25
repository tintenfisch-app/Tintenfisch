import { create } from 'zustand'
import { FontMatcher } from '@/lib/FontMatcher.ts'
import { engine } from '@/services/EngineClient.ts'
import { catalogFamilies, downloadFont, type CatalogFamily, type CatalogStyle } from '@/services/fontCatalog.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import { useToastStore } from '@/stores/toastStore.ts'
import type { FontChoice, PageFont } from '@/types/protocol.ts'

export type FontDownloads = 'unknown' | 'allowed' | 'refused'

const KEY = 'tintenfisch.fontDownloads'
export const OFFLINE_FONT_WARNING = "No internet connection — some full fonts aren't available. Missing letters will use fallback fonts."
export const FAILED_FONT_WARNING = "Some fonts could not be downloaded and won't be available offline."

interface FontStore {
  downloads: FontDownloads
  asking: boolean
  request(): Promise<boolean>
  promptIfUnknown(): Promise<boolean>
  askOnce(): void
  review(): void
  answer(allowed: boolean): void
  preloadDocumentFonts(): Promise<void>
  supply(): Promise<void>
  catalogFont(family: CatalogFamily, weight: number, italic: boolean): Promise<FontChoice | null>
}

function remembered(): FontDownloads {
  try {
    const stored = localStorage.getItem(KEY)
    return stored === 'allowed' || stored === 'refused' ? stored : 'unknown'
  } catch {
    return 'unknown'
  }
}

function remember(downloads: FontDownloads) {
  try {
    localStorage.setItem(KEY, downloads)
  } catch (error) {
    if (!(error instanceof DOMException) && !(error instanceof ReferenceError)) throw error
  }
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

async function register(key: string, style: CatalogStyle) {
  const settled = await Promise.allSettled(style.urls.map((url) => downloadFont(url)))
  const loaded = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  if (loaded.length === 0) {
    const firstErr = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    throw firstErr?.reason ?? new Error(`failed to download font for ${key}`)
  }
  for (const bytes of loaded) {
    await engine.request({ kind: 'registerFontReplacement', key, bytes })
  }
}

export const useFontStore = create<FontStore>()((set, get) => {
  const tried = new Set<string>()
  const inFlight = new Set<string>()
  const loaded = new Set<string>()
  let matcher: Promise<FontMatcher> | null = null
  let preloadSequence = 0

  const supplyOne = async (fonts: FontMatcher, font: PageFont): Promise<'ok' | 'none' | 'failed'> => {
    const candidates = fonts.matchCandidates(font)
    if (candidates.length === 0) {
      tried.add(font.baseFont)
      return 'none'
    }
    for (const match of candidates) {
      try {
        await register(font.baseFont, match.style)
        tried.add(font.baseFont)
        return 'ok'
      } catch {
        // Try alternate catalog source (e.g. Fontsource when Fontshare fails) or similar fallback.
      }
    }
    return 'failed'
  }

  const ensureFonts = async (candidates: readonly PageFont[]) => {
    if (get().downloads === 'refused') return
    const unique = new Map<string, PageFont>()
    for (const font of candidates) {
      if (!font.baseFont || tried.has(font.baseFont) || inFlight.has(font.baseFont) || unique.has(font.baseFont)) continue
      unique.set(font.baseFont, font)
    }
    const wanted = [...unique.values()]
    if (wanted.length === 0) return
    if (isOffline()) {
      useToastStore.getState().show('fonts', OFFLINE_FONT_WARNING)
      return
    }
    wanted.forEach((font) => inFlight.add(font.baseFont))
    try {
      let fonts: FontMatcher
      try {
        matcher ??= catalogFamilies().then((families) => new FontMatcher(families))
        fonts = await matcher
      } catch {
        matcher = null
        useToastStore.getState().show('fonts', isOffline() ? OFFLINE_FONT_WARNING : FAILED_FONT_WARNING)
        return
      }
      const results = await Promise.all(wanted.map((font) => supplyOne(fonts, font)))
      const anyFailed = results.includes('failed')
      const anyOk = results.includes('ok')
      if (anyFailed) {
        useToastStore.getState().show('fonts', isOffline() ? OFFLINE_FONT_WARNING : FAILED_FONT_WARNING)
      } else if (anyOk) {
        useToastStore.getState().clear('fonts')
      }
      if (anyOk && useEditingStore.getState().active !== null) {
        await useEditingStore.getState().refresh()
      }
    } finally {
      wanted.forEach((font) => inFlight.delete(font.baseFont))
    }
  }

  return {
    downloads: remembered(),
    asking: false,

    request() {
      if (get().downloads === 'allowed') return Promise.resolve(true)
      get().review()
      return new Promise((resolve) => {
        const stop = useFontStore.subscribe(({ asking, downloads }) => {
          if (asking) return
          stop()
          resolve(downloads === 'allowed')
        })
      })
    },

    askOnce() {
      if (get().downloads === 'unknown') get().review()
    },

    promptIfUnknown() {
      const { downloads } = get()
      if (downloads !== 'unknown') return Promise.resolve(downloads === 'allowed')
      return get().request()
    },

    review() {
      if (!get().asking) set({ asking: true })
    },

    answer(allowed) {
      const downloads = allowed ? 'allowed' : 'refused'
      remember(downloads)
      set({ downloads, asking: false })
      if (!allowed) useToastStore.getState().clear('fonts')
    },

    async preloadDocumentFonts() {
      const seq = ++preloadSequence
      if (get().downloads === 'refused') return
      const doc = useDocumentStore.getState().document
      if (doc.phase !== 'ready') return
      if (isOffline()) {
        useToastStore.getState().show('fonts', OFFLINE_FONT_WARNING)
        return
      }
      const unique = new Map<string, PageFont>()
      for (const page of doc.pages) {
        try {
          const pageFonts = await engine.request({ kind: 'pageFonts', pageId: page.id })
          if (seq !== preloadSequence) return
          for (const font of pageFonts) {
            if (!unique.has(font.baseFont)) unique.set(font.baseFont, font)
          }
        } catch {
          return
        }
      }
      await ensureFonts([...unique.values()])
    },

    async supply() {
      await ensureFonts(useEditingStore.getState().fonts)
    },

    async catalogFont(family, weight, italic) {
      const style = FontMatcher.styleOf(family, weight, italic)
      if (!style || !(await get().request())) return null
      const key = `${family.source}:${family.id}:${style.weight}:${style.italic ? 'italic' : 'normal'}`
      if (!loaded.has(key)) {
        await register(key, style)
        loaded.add(key)
      }
      return { kind: 'catalog', key, source: family.source, id: family.id, family: family.family, weight: style.weight, italic: style.italic }
    },
  }
})

useEditingStore.subscribe(({ fonts }, previous) => {
  if (fonts !== previous.fonts) void useFontStore.getState().supply()
})

useFontStore.subscribe(({ downloads, asking }, previous) => {
  if (downloads !== previous.downloads || asking !== previous.asking) {
    if (downloads === 'allowed') void useFontStore.getState().preloadDocumentFonts()
    void useFontStore.getState().supply()
  }
})

onDocumentReplaced((ready) => {
  if (ready) void useFontStore.getState().preloadDocumentFonts()
  else useToastStore.getState().clear('fonts')
})
