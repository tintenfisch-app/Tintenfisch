import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { ThemeLibrary } from '@/services/ThemeLibrary.ts'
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
