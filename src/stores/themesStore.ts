import { create } from 'zustand'
import { CancelledError, engine } from '@/services/EngineClient.ts'
import { themeLibrary, type SavedThemePreset } from '@/services/ThemeLibrary.ts'
import { prepareBackgroundImage } from '@/services/themeMedia.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { useProtectionStore } from '@/stores/protectionStore.ts'
import type {
  BackgroundFit,
  DocumentThemeState,
  PageThemeInfo,
  ThemeBlend,
  ThemeDefinition,
  ThemeMargins,
  ThemeRole,
  ThemeScope,
} from '@/types/protocol.ts'

interface ThemesStore {
  catalog: ThemeDefinition[]
  state: DocumentThemeState | null
  savedPresets: SavedThemePreset[]
  selectedThemeId: string
  selectedVariantId: string
  scope: ThemeScope
  opacity: number
  blend: ThemeBlend
  texture: boolean
  customFit: BackgroundFit
  removeWhiteBackdrop: boolean
  showMarginGuides: boolean
  snapToMargins: boolean
  inheritThemeOnBlankPage: boolean
  busy: boolean
  notice: string | null

  load(): Promise<void>
  refresh(): Promise<void>
  selectDraft(themeId: string, variantId?: string): void
  setScope(scope: ThemeScope): void
  setOpacity(opacity: number): void
  setBlend(blend: ThemeBlend): void
  setTexture(texture: boolean): void
  setCustomFit(fit: BackgroundFit): void
  setRemoveWhiteBackdrop(remove: boolean): void
  setShowMarginGuides(show: boolean): void
  setSnapToMargins(snap: boolean): void
  setInheritThemeOnBlankPage(inherit: boolean): void

  apply(currentPageId: string | null, overrides?: { themeId?: string; variantId?: string; scope?: ThemeScope; role?: ThemeRole }): Promise<void>
  setPageRole(pageId: string, role: ThemeRole, opts?: { hidden?: boolean; opacity?: number; blend?: ThemeBlend; texture?: boolean }): Promise<void>
  uploadCustomBackground(file: File, currentPageId: string | null): Promise<void>
  applySavedPreset(preset: SavedThemePreset, currentPageId: string | null): Promise<void>
  saveCurrentAsPreset(name: string): Promise<void>
  deleteSavedPreset(id: string): Promise<void>
  remove(pageIds: string[] | null): Promise<void>
  insertThemedPage(role: ThemeRole, before: string | null, width: number, height: number): Promise<string | null>
  restylePage(pageId: string): Promise<void>
  marginsForPage(pageId: string): ThemeMargins | null
  pageInfo(pageId: string): PageThemeInfo | null
  reset(): void
}

const EMPTY_STATE: DocumentThemeState = { defaultTheme: null, pages: [] }

export const useThemesStore = create<ThemesStore>()((set, get) => {
  const fail = (error: unknown) => {
    if (!(error instanceof CancelledError)) set({ notice: (error as Error).message })
  }

  const withMutation = async (work: () => Promise<void>, permission: 'modifyContent' | 'assemble' = 'modifyContent') => {
    if (!useProtectionStore.getState().permits(permission)) return
    set({ busy: true, notice: null })
    try {
      await work()
    } catch (error) {
      fail(error)
    } finally {
      set({ busy: false })
    }
  }

  const commitThemeReply = (dirtyPages: string[], state: DocumentThemeState) => {
    const documents = useDocumentStore.getState()
    if (dirtyPages.length > 0) documents.touchPages(dirtyPages)
    documents.markChanged()
    const def = state.defaultTheme
    set({
      state,
      ...(def && !def.isCustom
        ? {
            selectedThemeId: def.themeId,
            selectedVariantId: def.variantId,
            opacity: def.opacity,
            blend: def.blend,
            texture: def.texture,
          }
        : {}),
    })
  }

  return {
    catalog: [],
    state: null,
    savedPresets: [],
    selectedThemeId: 'flow-wave',
    selectedVariantId: 'teal',
    scope: 'firstPageCover',
    opacity: 1,
    blend: 'behind',
    texture: true,
    customFit: 'cover',
    removeWhiteBackdrop: true,
    showMarginGuides: false,
    snapToMargins: true,
    inheritThemeOnBlankPage: true,
    busy: false,
    notice: null,

    async load() {
      try {
        const [catalog, savedPresets] = await Promise.all([
          engine.request({ kind: 'themeCatalog' }),
          themeLibrary().list().catch(() => [] as SavedThemePreset[]),
        ])
        set({ catalog, savedPresets })
        if (useDocumentStore.getState().document.phase === 'ready') {
          await get().refresh()
        }
      } catch (error) {
        fail(error)
      }
    },

    async refresh() {
      if (useDocumentStore.getState().document.phase !== 'ready') return
      try {
        const state = await engine.request({ kind: 'documentTheme' })
        const def = state.defaultTheme
        set({
          state,
          ...(def && !def.isCustom
            ? {
                selectedThemeId: def.themeId,
                selectedVariantId: def.variantId,
                opacity: def.opacity,
                blend: def.blend,
                texture: def.texture,
                scope: def.firstPageCover ? 'firstPageCover' : 'all',
              }
            : def
              ? { opacity: def.opacity, blend: def.blend }
              : {}),
        })
      } catch (error) {
        fail(error)
      }
    },

    selectDraft(themeId, variantId) {
      const def = get().catalog.find((t) => t.id === themeId)
      const resolvedVariant = variantId ?? def?.defaultVariant ?? get().selectedVariantId
      set({
        selectedThemeId: themeId,
        selectedVariantId: resolvedVariant,
        ...(def ? { texture: def.hasTexture } : {}),
      })
    },

    setScope: (scope) => set({ scope }),
    setOpacity: (opacity) => set({ opacity: Math.min(1, Math.max(0.1, opacity)) }),
    setBlend: (blend) => set({ blend }),
    setTexture: (texture) => set({ texture }),
    setCustomFit: (customFit) => set({ customFit }),
    setRemoveWhiteBackdrop: (removeWhiteBackdrop) => set({ removeWhiteBackdrop }),
    setShowMarginGuides: (showMarginGuides) => set({ showMarginGuides }),
    setSnapToMargins: (snapToMargins) => set({ snapToMargins }),
    setInheritThemeOnBlankPage: (inheritThemeOnBlankPage) => set({ inheritThemeOnBlankPage }),

    async apply(currentPageId, overrides) {
      await withMutation(async () => {
        const s = get()
        const scope = overrides?.scope ?? s.scope
        const pageIds = scope === 'pages' && currentPageId ? [currentPageId] : undefined
        if (scope === 'pages' && !pageIds) throw new Error('Select a page first.')
        const reply = await engine.request({
          kind: 'applyTheme',
          request: {
            themeId: overrides?.themeId ?? s.selectedThemeId,
            variantId: overrides?.variantId ?? s.selectedVariantId,
            scope,
            pageIds,
            role: overrides?.role,
            opacity: s.opacity,
            blend: s.blend,
            texture: s.texture,
            removeWhiteBackdrop: s.removeWhiteBackdrop,
          },
        })
        commitThemeReply(reply.dirtyPages, reply.state)
      })
    },

    async setPageRole(pageId, role, opts) {
      await withMutation(async () => {
        const reply = await engine.request({
          kind: 'setPageThemeRole',
          request: {
            pageId,
            role,
            hidden: opts?.hidden,
            opacity: opts?.opacity,
            blend: opts?.blend,
            texture: opts?.texture,
          },
        })
        commitThemeReply(reply.dirtyPages, reply.state)
      })
    },

    async uploadCustomBackground(file, currentPageId) {
      await withMutation(async () => {
        const prepared = await prepareBackgroundImage(file)
        const s = get()
        const pageIds = s.scope === 'pages' && currentPageId ? [currentPageId] : null
        const reply = await engine.request({
          kind: 'setCustomBackground',
          name: prepared.name,
          bytes: prepared.bytes.slice(),
          fit: s.customFit,
          scope: s.scope === 'firstPageCover' ? 'all' : s.scope,
          pageIds,
          opacity: s.opacity,
          blend: s.blend,
          removeWhiteBackdrop: s.removeWhiteBackdrop,
        })
        commitThemeReply(reply.dirtyPages, reply.state)

        // Persist in local IndexedDB "My Themes" library for cross-document reuse
        try {
          const saved = await themeLibrary().save({
            name: file.name.replace(/\.[^.]+$/, ''),
            kind: 'customImage',
            bytes: prepared.bytes,
            fit: s.customFit,
            previewUrl: prepared.previewUrl,
            opacity: s.opacity,
            blend: s.blend,
          })
          set({ savedPresets: [saved, ...get().savedPresets] })
        } catch {
          // Non-fatal: PDF already has the embedded background
        }
      })
    },

    async applySavedPreset(preset, currentPageId) {
      await withMutation(async () => {
        const s = get()
        if (preset.kind === 'customImage' && preset.bytes) {
          const pageIds = s.scope === 'pages' && currentPageId ? [currentPageId] : null
          const reply = await engine.request({
            kind: 'setCustomBackground',
            name: `${preset.name}.png`,
            bytes: preset.bytes.slice(),
            fit: preset.fit ?? s.customFit,
            scope: s.scope === 'firstPageCover' ? 'all' : s.scope,
            pageIds,
            opacity: preset.opacity,
            blend: preset.blend,
            removeWhiteBackdrop: s.removeWhiteBackdrop,
          })
          commitThemeReply(reply.dirtyPages, reply.state)
        } else if (preset.kind === 'builtinPreset' && preset.themeId) {
          const pageIds = s.scope === 'pages' && currentPageId ? [currentPageId] : undefined
          const reply = await engine.request({
            kind: 'applyTheme',
            request: {
              themeId: preset.themeId,
              variantId: preset.variantId ?? '',
              scope: s.scope,
              pageIds,
              role: preset.role,
              opacity: preset.opacity,
              blend: preset.blend,
              texture: preset.texture ?? false,
              removeWhiteBackdrop: s.removeWhiteBackdrop,
            },
          })
          commitThemeReply(reply.dirtyPages, reply.state)
        }
      })
    },

    async saveCurrentAsPreset(name) {
      const s = get()
      const def = s.catalog.find((t) => t.id === s.selectedThemeId)
      const variant = def?.variants.find((v) => v.id === s.selectedVariantId)
      const label = name.trim() || `${def?.name ?? s.selectedThemeId} · ${variant?.name ?? s.selectedVariantId}`
      try {
        const saved = await themeLibrary().save({
          name: label,
          kind: 'builtinPreset',
          themeId: s.selectedThemeId,
          variantId: s.selectedVariantId,
          texture: s.texture,
          opacity: s.opacity,
          blend: s.blend,
        })
        set({ savedPresets: [saved, ...s.savedPresets], notice: null })
      } catch (error) {
        fail(error)
      }
    },

    async deleteSavedPreset(id) {
      try {
        await themeLibrary().remove(id)
        set({ savedPresets: get().savedPresets.filter((p) => p.id !== id) })
      } catch (error) {
        fail(error)
      }
    },

    async remove(pageIds) {
      await withMutation(async () => {
        const reply = await engine.request({ kind: 'removeTheme', pageIds })
        commitThemeReply(reply.dirtyPages, reply.state)
      })
    },

    async insertThemedPage(role, before, width, height) {
      let insertedId: string | null = null
      await withMutation(async () => {
        const s = get()
        const reply = await engine.request({
          kind: 'insertThemedPage',
          before,
          width,
          height,
          role,
          themeId: s.selectedThemeId,
          variantId: s.selectedVariantId,
        })
        const documents = useDocumentStore.getState()
        documents.replacePages(reply.pagesChange.pages)
        documents.markChanged()
        set({ state: reply.state })
        insertedId = reply.insertedPageId
      }, 'assemble')
      return insertedId
    },

    async restylePage(pageId) {
      await withMutation(async () => {
        const reply = await engine.request({ kind: 'restylePageWithTheme', pageId })
        const documents = useDocumentStore.getState()
        if (reply.dirtyPages.length > 0) documents.touchPages(reply.dirtyPages)
        documents.markChanged()
      })
    },

    marginsForPage(pageId) {
      const s = get()
      const info = s.state?.pages.find((p) => p.pageId === pageId)
      const defId = info?.effectiveThemeId ?? s.state?.defaultTheme?.themeId
      const def = defId ? s.catalog.find((t) => t.id === defId) : undefined
      if (!def) return s.state?.defaultTheme?.margins ?? null
      return info?.role === 'cover' || info?.role === 'divider' || info?.role === 'closing' ? def.coverMargins : def.margins
    },

    pageInfo(pageId) {
      return get().state?.pages.find((p) => p.pageId === pageId) ?? null
    },

    reset() {
      set({ state: EMPTY_STATE, notice: null })
    },
  }
})

/** Snap a point in PDF display space (points) to the page's active theme safe margins if within threshold. */
export function snapPointToThemeMargins(
  pageId: string,
  x: number,
  y: number,
  pageWidth: number,
  pageHeight: number,
  threshold = 12,
): { x: number; y: number } {
  const store = useThemesStore.getState()
  if (!store.snapToMargins) return { x, y }
  const margins = store.marginsForPage(pageId)
  if (!margins) return { x, y }
  let sx = x
  let sy = y
  const right = pageWidth - margins.right
  const bottom = pageHeight - margins.bottom
  if (Math.abs(x - margins.left) <= threshold) sx = margins.left
  else if (Math.abs(x - right) <= threshold) sx = right
  if (Math.abs(y - margins.top) <= threshold) sy = margins.top
  else if (Math.abs(y - bottom) <= threshold) sy = bottom
  return { x: sx, y: sy }
}

onDocumentReplaced((ready) => {
  if (ready) {
    void useThemesStore.getState().load()
  } else {
    useThemesStore.getState().reset()
  }
})
