import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { engine } from '@/services/EngineClient.ts'
import { ThemeLibrary } from '@/services/ThemeLibrary.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useProtectionStore } from '@/stores/protectionStore.ts'
import { snapPointToThemeMargins, useThemesStore } from '@/stores/themesStore.ts'

describe('ThemeLibrary', () => {
  it('stores, lists newest-first, and deletes presets in IndexedDB', async () => {
    const library = new ThemeLibrary(indexedDB)
    const first = await library.save({
      name: 'Corporate Ocean',
      kind: 'builtinPreset',
      themeId: 'corporate-wave',
      variantId: 'ocean',
      opacity: 0.9,
      blend: 'behind',
    })
    const second = await library.save({
      name: 'Custom Header',
      kind: 'customImage',
      bytes: new Uint8Array([137, 80, 78, 71]),
      fit: 'cover',
      opacity: 1,
      blend: 'multiply',
    })
    const listed = await library.list()
    expect(listed.length).toBeGreaterThanOrEqual(2)
    expect(listed.map((p) => p.id)).toContain(first.id)
    expect(listed.map((p) => p.id)).toContain(second.id)

    await library.update({ ...second, fit: 'contain' })
    const afterUpdate = await library.list()
    expect(afterUpdate.find((p) => p.id === second.id)?.fit).toBe('contain')

    await library.remove(first.id)
    const after = await library.list()
    expect(after.map((p) => p.id)).not.toContain(first.id)
  })
})

describe('snapPointToThemeMargins', () => {
  it('snaps coordinates within threshold to the active theme safe margin zone', () => {
    useThemesStore.setState({
      snapToMargins: true,
      catalog: [
        {
          id: 'flow-wave',
          name: 'Flow Wave',
          description: '',
          defaultVariant: 'teal',
          hasTexture: false,
          margins: { top: 88, right: 54, bottom: 96, left: 54 },
          coverMargins: { top: 140, right: 64, bottom: 150, left: 64 },
          fonts: {
            heading: { family: 'sans', bold: true, italic: false },
            body: { family: 'sans', bold: false, italic: false },
          },
          variants: [],
        },
      ],
      state: {
        defaultTheme: null,
        pages: [
          {
            pageId: 'p1',
            role: 'content',
            effectiveThemeId: 'flow-wave',
            effectiveVariantId: 'teal',
            opacity: 1,
            blend: 'behind',
            texture: false,
            fit: 'cover',
            isCustom: false,
            hidden: false,
            hasOverride: false,
            hasThemeLayer: true,
            backdropKind: 'none',
          },
        ],
      },
    })

    // Close to left=54, top=88 on a 595x842 page
    expect(snapPointToThemeMargins('p1', 59, 82, 595, 842)).toEqual({ x: 54, y: 88 })
    // Close to right=595-54=541, bottom=842-96=746
    expect(snapPointToThemeMargins('p1', 536, 750, 595, 842)).toEqual({ x: 541, y: 746 })
    // Far away — untouched
    expect(snapPointToThemeMargins('p1', 200, 300, 595, 842)).toEqual({ x: 200, y: 300 })

    // When disabled — untouched
    useThemesStore.setState({ snapToMargins: false })
    expect(snapPointToThemeMargins('p1', 59, 82, 595, 842)).toEqual({ x: 59, y: 82 })
  })
})

describe('themesStore per-page opacity', () => {
  it('keeps the slider opacity from the edited page when defaultTheme opacity differs', async () => {
    vi.spyOn(useProtectionStore.getState(), 'permits').mockReturnValue(true)
    const requestSpy = vi.spyOn(engine, 'request').mockResolvedValue({
      dirtyPages: ['p1'],
      state: {
        defaultTheme: {
          themeId: 'flow-wave',
          variantId: 'teal',
          palette: {
            primary: [0.1, 0.5, 0.6],
            secondary: [0.2, 0.6, 0.7],
            accent: [0.1, 0.4, 0.5],
            dark: [0.05, 0.1, 0.2],
            surface: [1, 1, 1],
            ink: [0.1, 0.1, 0.1],
            muted: [0.4, 0.4, 0.4],
          },
          fonts: {
            heading: { family: 'sans', bold: true, italic: false },
            body: { family: 'sans', bold: false, italic: false },
          },
          margins: { top: 88, right: 54, bottom: 96, left: 54 },
          opacity: 1,
          blend: 'behind',
          texture: false,
          firstPageCover: true,
          isCustom: false,
          customName: null,
          fit: null,
        },
        pages: [
          {
            pageId: 'p1',
            role: 'cover',
            effectiveThemeId: 'tech-corners',
            effectiveVariantId: 'cyan-navy',
            opacity: 0.4,
            blend: 'multiply',
            texture: true,
            fit: 'cover',
            isCustom: false,
            hidden: false,
            hasOverride: true,
            hasThemeLayer: true,
            backdropKind: 'none',
          },
        ],
      },
    } as never)

    useThemesStore.setState({ scope: 'pages', opacity: 0.4, blend: 'multiply', texture: true })
    await useThemesStore.getState().apply('p1')
    expect(useThemesStore.getState().opacity).toBe(0.4)
    expect(useThemesStore.getState().blend).toBe('multiply')
    expect(useThemesStore.getState().texture).toBe(true)
    expect(useThemesStore.getState().selectedThemeId).toBe('tech-corners')

    requestSpy.mockRestore()
    vi.restoreAllMocks()
  })

  it('targets only the first page with cover role when scope is firstPageOnly', async () => {
    vi.spyOn(useProtectionStore.getState(), 'permits').mockReturnValue(true)
    useDocumentStore.setState({
      document: {
        phase: 'ready',
        name: 'test.pdf',
        session: 1,
        version: '1.7',
        byteLength: 100,
        objectCount: 10,
        pageCount: 2,
        repaired: false,
        xfa: 'absent',
        pages: [
          { id: 'p1', width: 595, height: 842, rotate: 0 },
          { id: 'p2', width: 595, height: 842, rotate: 0 },
        ],
      },
    })
    const requestSpy = vi.spyOn(engine, 'request').mockResolvedValue({
      dirtyPages: ['p1'],
      state: {
        defaultTheme: null,
        pages: [
          {
            pageId: 'p1',
            role: 'cover',
            effectiveThemeId: 'flow-wave',
            effectiveVariantId: 'teal',
            opacity: 0.7,
            blend: 'behind',
            texture: false,
            fit: 'cover',
            isCustom: false,
            hidden: false,
            hasOverride: true,
            hasThemeLayer: true,
            backdropKind: 'none',
          },
          {
            pageId: 'p2',
            role: 'content',
            effectiveThemeId: null,
            effectiveVariantId: null,
            opacity: 1,
            blend: 'behind',
            texture: false,
            fit: 'cover',
            isCustom: false,
            hidden: false,
            hasOverride: false,
            hasThemeLayer: false,
            backdropKind: 'none',
          },
        ],
      },
    } as never)

    useThemesStore.setState({ scope: 'firstPageOnly', opacity: 0.7, selectedThemeId: 'flow-wave', selectedVariantId: 'teal' })
    await useThemesStore.getState().apply('p2')

    expect(requestSpy).toHaveBeenCalledWith({
      kind: 'applyTheme',
      request: expect.objectContaining({
        scope: 'pages',
        pageIds: ['p1'],
        role: 'cover',
        opacity: 0.7,
      }),
    })
    expect(useThemesStore.getState().opacity).toBe(0.7)

    requestSpy.mockRestore()
    vi.restoreAllMocks()
  })

  it('updates saved custom image preset fit and re-applies when active', async () => {
    vi.spyOn(useProtectionStore.getState(), 'permits').mockReturnValue(true)
    useDocumentStore.setState({
      document: {
        phase: 'ready',
        name: 'test.pdf',
        session: 1,
        version: '1.7',
        byteLength: 100,
        objectCount: 10,
        pageCount: 1,
        repaired: false,
        xfa: 'absent',
        pages: [{ id: 'p1', width: 595, height: 842, rotate: 0 }],
      },
    })
    const preset = {
      id: 'preset-1',
      name: 'My Bg',
      kind: 'customImage' as const,
      createdAt: Date.now(),
      bytes: new Uint8Array([137, 80, 78, 71]),
      fit: 'cover' as const,
      opacity: 0.85,
      blend: 'behind' as const,
    }
    const requestSpy = vi.spyOn(engine, 'request').mockResolvedValue({
      dirtyPages: ['p1'],
      state: {
        defaultTheme: null,
        pages: [
          {
            pageId: 'p1',
            role: 'content',
            effectiveThemeId: 'custom:My Bg.png',
            effectiveVariantId: 'custom',
            opacity: 0.85,
            blend: 'behind',
            texture: false,
            fit: 'stretch',
            isCustom: true,
            hidden: false,
            hasOverride: true,
            hasThemeLayer: true,
            backdropKind: 'none',
          },
        ],
      },
    } as never)

    useThemesStore.setState({
      savedPresets: [preset],
      activePresetId: preset.id,
      customFit: 'cover',
      scope: 'pages',
    })
    await useThemesStore.getState().updatePresetFit(preset.id, 'stretch', 'p1')

    expect(useThemesStore.getState().savedPresets[0].fit).toBe('stretch')
    expect(useThemesStore.getState().customFit).toBe('stretch')
    expect(requestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'setCustomBackground',
        fit: 'stretch',
        pageIds: ['p1'],
      }),
    )

    requestSpy.mockRestore()
    vi.restoreAllMocks()
  })
})
