import type { PageFont } from '@/types/protocol.ts'
import type { CatalogFamily, CatalogStyle } from '@/services/fontCatalog.ts'

export interface FontMatch {
  family: CatalogFamily
  style: CatalogStyle
  exact: boolean
}

const WEIGHTS: Record<string, number> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  lt: 300,
  regular: 400,
  reg: 400,
  rg: 400,
  normal: 400,
  book: 400,
  roman: 400,
  medium: 500,
  md: 500,
  semibold: 600,
  demibold: 600,
  sb: 600,
  db: 600,
  bold: 700,
  bd: 700,
  extrabold: 800,
  ultrabold: 800,
  eb: 800,
  ub: 800,
  black: 900,
  heavy: 900,
  blk: 900,
  hv: 900,
}

const SUBSET_PREFIX = /^[A-Z]{6}\+/
const TRAILING_STYLE = /(semibolditalic|demibolditalic|extrabolditalic|mediumitalic|lightitalic|bolditalic|boldoblique|boldit|regular|roman|normal|book|semibold|demibold|extrabold|ultrabold|extralight|ultralight|medium|light|heavy|black|bold|italic|oblique|thin|hairline|reg|rg|bd|sb|db|eb|ub|lt|md|blk|hv|obl|it)$/i
const ITALIC_TOKEN = /^(italic|oblique|it|obl|.*italic|.*oblique|boldit)$/i

const SIMILAR: Record<PageFont['family'], string> = { sans: 'inter', serif: 'source-serif-4', mono: 'jetbrains-mono' }

const key = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

export class FontMatcher {
  readonly #families: CatalogFamily[]
  readonly #byName = new Map<string, CatalogFamily>()

  constructor(families: CatalogFamily[]) {
    this.#families = families
    for (const family of [...families].reverse()) this.#byName.set(key(family.family), family)
  }

  match(font: PageFont): FontMatch | null {
    const words = (font.font ?? '').split(/\s+/).filter(Boolean)
    for (let length = words.length; length > 0; length--) {
      const family = this.#byName.get(key(words.slice(0, length).join(' ')))
      if (family) return FontMatcher.#pick(family, FontMatcher.#weightOf(font, words.slice(length)), FontMatcher.#italicOf(font, words.slice(length)), true)
    }
    const normalizedFont = font.font ? this.#matchRaw(font.font, font) : null
    if (normalizedFont) return normalizedFont
    const normalizedBase = font.baseFont ? this.#matchRaw(font.baseFont, font) : null
    if (normalizedBase) return normalizedBase
    const similar = this.#families.find((family) => family.source === 'fontsource' && family.id === SIMILAR[font.family])
    return similar ? FontMatcher.#pick(similar, FontMatcher.#weightOf(font, words), FontMatcher.#italicOf(font, words), false) : null
  }

  #matchRaw(raw: string, font: PageFont): FontMatch | null {
    const cleaned = raw.replace(SUBSET_PREFIX, '').trim()
    if (!cleaned) return null
    const tokens = cleaned.split(/[\s_,+-]+/).filter(Boolean)
    for (let length = tokens.length; length > 0; length--) {
      const styleWords = tokens.slice(length)
      const family = this.#byName.get(key(tokens.slice(0, length).join(' ')))
      if (family) return FontMatcher.#pick(family, FontMatcher.#weightOf(font, styleWords), FontMatcher.#italicOf(font, styleWords), true)
    }
    // Try stripping concatenated PostScript style suffixes (e.g. FredokaOneRegular).
    let stem = cleaned.replace(/[\s_,+-]+/g, '')
    const stripped: string[] = []
    for (let i = 0; i < 4; i++) {
      const hit = stem.match(TRAILING_STYLE)
      if (!hit || hit.index === undefined || hit.index < 3) break
      stripped.unshift(hit[1])
      stem = stem.slice(0, hit.index)
      const family = this.#byName.get(key(stem))
      if (family) return FontMatcher.#pick(family, FontMatcher.#weightOf(font, stripped), FontMatcher.#italicOf(font, stripped), true)
    }
    return null
  }

  static #weightOf(font: PageFont, styleWords: string[]): number {
    for (const word of styleWords) {
      const normalized = key(word)
      const direct = WEIGHTS[normalized]
      if (direct !== undefined) return direct
      const stripped = normalized.replace(/(italic|oblique|it|obl)$/i, '')
      if (stripped && WEIGHTS[stripped] !== undefined) return WEIGHTS[stripped]
    }
    return font.weight ?? (font.bold ? 700 : 400)
  }

  static #italicOf(font: PageFont, styleWords: string[]): boolean {
    return font.italic || styleWords.some((word) => ITALIC_TOKEN.test(word))
  }

  static styleOf(family: CatalogFamily, weight: number, italic: boolean): CatalogStyle | null {
    const slanted = family.styles.filter((style) => style.italic === italic)
    const candidates = slanted.length > 0 ? slanted : family.styles
    return candidates.reduce<CatalogStyle | null>((best, candidate) => (!best || Math.abs(candidate.weight - weight) < Math.abs(best.weight - weight) ? candidate : best), null)
  }

  static #pick(family: CatalogFamily, weight: number, italic: boolean, exact: boolean): FontMatch | null {
    const style = FontMatcher.styleOf(family, weight, italic)
    return style ? { family, style, exact } : null
  }
}
