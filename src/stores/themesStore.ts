import { create } from 'zustand'
import { CancelledError, engine } from '@/services/EngineClient.ts'
import { themeLibrary, type SavedThemePreset } from '@/services/ThemeLibrary.ts'
import { prepareBackgroundImage } from '@/services/themeMedia.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { useProtectionStore } from '@/stores/protectionStore.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'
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

export type ThemeApplyScope = ThemeScope | 'firstPageOnly' | 'section'

interface ThemesStore {
  catalog: ThemeDefinition[]
  state: DocumentThemeState | null
  savedPresets: SavedThemePreset[]
  activePresetId: string | null
  selectedThemeId: string
  selectedVariantId: string
  scope: ThemeApplyScope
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
  setScope(scope: ThemeApplyScope): void
  setOpacity(opacity: number): void
  setBlend(blend: ThemeBlend): void
  setTexture(texture: boolean): void
  setCustomFit(fit: BackgroundFit): void
  setRemoveWhiteBackdrop(remove: boolean): void
  setShowMarginGuides(show: boolean): void
  setSnapToMargins(snap: boolean): void
  setInheritThemeOnBlankPage(inherit: boolean): void

  apply(currentPageId: string | null, overrides?: { themeId?: string; variantId?: string; scope?: ThemeApplyScope; role?: ThemeRole }): Promise<void>
  setPageRole(pageId: string, role: ThemeRole, opts?: { hidden?: boolean; opacity?: number; blend?: ThemeBlend; texture?: boolean }): Promise<void>
  uploadCustomBackground(file: File, currentPageId: string | null): Promise<void>
  applySavedPreset(preset: SavedThemePreset, currentPageId: string | null, fitOverride?: BackgroundFit): Promise<void>
  updatePresetFit(presetId: string, fit: BackgroundFit, currentPageId: string | null): Promise<void>
  saveCurrentAsPreset(name: string): Promise<void>
  deleteSavedPreset(id: string): Promise<void>
  remove(pageIds: string[] | null): Promise<void>
  insertThemedPage(role: ThemeRole, before: string | null, width: number, height: number): Promise<string | null>
  marginsForPage(pageId: string): ThemeMargins | null
  pageInfo(pageId: string): PageThemeInfo | null
  reset(): void
}

const firstDocumentPageId = (): string | null => {
  const doc = useDocumentStore.getState().document
  return doc.phase === 'ready' ? (doc.pages[0]?.id ?? null) : null
}

function resolveApplyScope(
  scope: ThemeApplyScope,
  currentPageId: string | null,
): { wireScope: ThemeScope; pageIds: string[] | null; defaultRole?: ThemeRole; targetPageId: string | null } {
  if (scope === 'firstPageOnly') {
    const firstId = firstDocumentPageId()
    if (!firstId) throw new Error('No pages available.')
    return { wireScope: 'pages', pageIds: [firstId], defaultRole: 'cover', targetPageId: firstId }
  }
  if (scope === 'section') {
    const section = currentPageId ? useSectionsStore.getState().sectionForPage(currentPageId) : null
    if (!section || section.pageIds.length === 0) throw new Error('Select a page inside a PDF section first.')
    return { wireScope: 'pages', pageIds: [...section.pageIds], targetPageId: currentPageId }
  }
  if (scope === 'pages') {
    if (!currentPageId) throw new Error('Select a page first.')
    return { wireScope: 'pages', pageIds: [currentPageId], targetPageId: currentPageId }
  }
  return { wireScope: scope, pageIds: null, targetPageId: null }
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

  const commitThemeReply = (dirtyPages: string[], state: DocumentThemeState, targetPageId?: string | null) => {
    const documents = useDocumentStore.getState()
    if (dirtyPages.length > 0) documents.touchPages(dirtyPages)
    documents.markChanged()
    const def = state.defaultTheme
    const pageInfo = targetPageId ? state.pages.find((p) => p.pageId === targetPageId) : undefined
    if (pageInfo) {
      set({
        state,
        opacity: pageInfo.opacity,
        blend: pageInfo.blend,
        texture: pageInfo.texture,
        ...(!pageInfo.isCustom && pageInfo.effectiveThemeId
          ? {
              selectedThemeId: pageInfo.effectiveThemeId,
              ...(pageInfo.effectiveVariantId ? { selectedVariantId: pageInfo.effectiveVariantId } : {}),
            }
          : pageInfo.isCustom
            ? { customFit: pageInfo.fit }
            : {}),
      })
      return
    }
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
        : def
          ? {
              opacity: def.opacity,
              blend: def.blend,
              ...(def.fit ? { customFit: def.fit } : {}),
            }
          : {}),
    })
  }

  return {
    catalog: [],
    state: null,
    savedPresets: [],
    activePresetId: null,
    selectedThemeId: 'flow-wave',
    selectedVariantId: 'teal',
    scope: 'all',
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
                scope: 'all',
              }
            : def
              ? {
                  opacity: def.opacity,
                  blend: def.blend,
                  ...(def.fit ? { customFit: def.fit } : {}),
                }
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
        const resolved = resolveApplyScope(overrides?.scope ?? s.scope, currentPageId)
        const reply = await engine.request({
          kind: 'applyTheme',
          request: {
            themeId: overrides?.themeId ?? s.selectedThemeId,
            variantId: overrides?.variantId ?? s.selectedVariantId,
            scope: resolved.wireScope,
            pageIds: resolved.pageIds ?? undefined,
            role: overrides?.role ?? resolved.defaultRole,
            opacity: s.opacity,
            blend: s.blend,
            texture: s.texture,
            removeWhiteBackdrop: s.removeWhiteBackdrop,
          },
        })
        set({ activePresetId: null })
        commitThemeReply(reply.dirtyPages, reply.state, resolved.targetPageId)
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
        commitThemeReply(reply.dirtyPages, reply.state, pageId)
      })
    },

    async uploadCustomBackground(file, currentPageId) {
      await withMutation(async () => {
        const prepared = await prepareBackgroundImage(file)
        const s = get()
        const resolved = resolveApplyScope(s.scope, currentPageId)
        const reply = await engine.request({
          kind: 'setCustomBackground',
          name: prepared.name,
          bytes: prepared.bytes.slice(),
          fit: s.customFit,
          scope: resolved.wireScope === 'firstPageCover' ? 'all' : resolved.wireScope,
          pageIds: resolved.pageIds,
          opacity: s.opacity,
          blend: s.blend,
          removeWhiteBackdrop: s.removeWhiteBackdrop,
        })
        commitThemeReply(reply.dirtyPages, reply.state, resolved.targetPageId)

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
          set({ savedPresets: [saved, ...get().savedPresets], activePresetId: saved.id })
        } catch {
          // Non-fatal: PDF already has the embedded background
        }
      })
    },

    async applySavedPreset(preset, currentPageId, fitOverride) {
      await withMutation(async () => {
        const s = get()
        const resolved = resolveApplyScope(s.scope, currentPageId)
        if (preset.kind === 'customImage' && preset.bytes) {
          const fit = fitOverride ?? preset.fit ?? s.customFit
          const reply = await engine.request({
            kind: 'setCustomBackground',
            name: `${preset.name}.png`,
            bytes: preset.bytes.slice(),
            fit,
            scope: resolved.wireScope === 'firstPageCover' ? 'all' : resolved.wireScope,
            pageIds: resolved.pageIds,
            opacity: preset.opacity,
            blend: preset.blend,
            removeWhiteBackdrop: s.removeWhiteBackdrop,
          })
          set({ activePresetId: preset.id, customFit: fit })
          commitThemeReply(reply.dirtyPages, reply.state, resolved.targetPageId)
        } else if (preset.kind === 'builtinPreset' && preset.themeId) {
          const reply = await engine.request({
            kind: 'applyTheme',
            request: {
              themeId: preset.themeId,
              variantId: preset.variantId ?? '',
              scope: resolved.wireScope,
              pageIds: resolved.pageIds ?? undefined,
              role: preset.role ?? resolved.defaultRole,
              opacity: preset.opacity,
              blend: preset.blend,
              texture: preset.texture ?? false,
              removeWhiteBackdrop: s.removeWhiteBackdrop,
            },
          })
          set({ activePresetId: preset.id })
          commitThemeReply(reply.dirtyPages, reply.state, resolved.targetPageId)
        }
      })
    },

    async updatePresetFit(presetId, fit, currentPageId) {
      const s = get()
      const existing = s.savedPresets.find((p) => p.id === presetId)
      if (!existing || existing.kind !== 'customImage') return

      const updated: SavedThemePreset = { ...existing, fit }
      set({
        savedPresets: s.savedPresets.map((p) => (p.id === presetId ? updated : p)),
        ...(s.activePresetId === presetId ? { customFit: fit } : {}),
      })
      try {
        await themeLibrary().update(updated)
      } catch (error) {
        fail(error)
      }

      if (s.activePresetId === presetId && useDocumentStore.getState().document.phase === 'ready') {
        await get().applySavedPreset(updated, currentPageId, fit)
      }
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
        set((s) => ({
          savedPresets: s.savedPresets.filter((p) => p.id !== id),
          activePresetId: s.activePresetId === id ? null : s.activePresetId,
        }))
      } catch (error) {
        fail(error)
      }
    },

    async remove(pageIds) {
      await withMutation(async () => {
        const reply = await engine.request({ kind: 'removeTheme', pageIds })
        if (!pageIds) set({ activePresetId: null })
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
      set({ state: EMPTY_STATE, activePresetId: null, notice: null })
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
