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
  extralt: 200,
  ultralt: 200,
  xlt: 200,
  el: 200,
  ul: 200,
  light: 300,
  lt: 300,
  regular: 400,
  reg: 400,
  rg: 400,
  normal: 400,
  book: 400,
  roman: 400,
  medium: 500,
  med: 500,
  md: 500,
  semibold: 600,
  demibold: 600,
  semibd: 600,
  demibd: 600,
  demi: 600,
  sb: 600,
  db: 600,
  bold: 700,
  bd: 700,
  extrabold: 800,
  ultrabold: 800,
  extrabd: 800,
  ultrabd: 800,
  xbd: 800,
  eb: 800,
  ub: 800,
  black: 900,
  heavy: 900,
  blk: 900,
  bk: 900,
  hv: 900,
  hvy: 900,
}

const WIDTH_EXPANSIONS: Record<string, string[]> = {
  cond: ['condensed'],
  cnd: ['condensed'],
  cn: ['condensed'],
  semicond: ['semi', 'condensed'],
  extracond: ['extra', 'condensed'],
  comp: ['compressed'],
  cmp: ['compressed'],
  ext: ['extended'],
  exp: ['expanded'],
  nar: ['narrow'],
}

const SUBSET_PREFIX = /^[A-Z]{6}\+/
const FOUNDRY_SUFFIX = /^(psmt|mt|ps|ot|ttf|otf|w0[0-9]|lt|bt|ef)$/i
const EDITION_SUFFIX = /^(pro|std|com)$/i
const TRAILING_STYLE = /(semibolditalic|demibolditalic|extrabolditalic|mediumitalic|lightitalic|bolditalic|boldoblique|boldit|boldobl|semibd|demibd|extrabd|ultrabd|extralt|ultralt|regular|roman|normal|book|semibold|demibold|extrabold|ultrabold|extralight|ultralight|medium|light|heavy|black|bold|italic|oblique|thin|hairline|med|reg|rg|bd|sb|db|eb|ub|lt|md|blk|hv|hvy|obl|it)$/i
const ITALIC_TOKEN = /^(italic|oblique|it|obl|.*italic|.*oblique|boldit|boldobl)$/i

const SIMILAR: Record<PageFont['family'], string> = { sans: 'inter', serif: 'source-serif-4', mono: 'jetbrains-mono' }

const key = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

function splitCamel(text: string): string {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])([0-9]+)/g, '$1 $2')
}

function expandWidths(tokens: string[]): string[] {
  return tokens.flatMap((token) => WIDTH_EXPANSIONS[token.toLowerCase()] ?? [token])
}

function stripTrailing(tokens: string[], pattern: RegExp): string[] {
  const copy = [...tokens]
  while (copy.length > 1 && pattern.test(copy[copy.length - 1])) {
    copy.pop()
  }
  return copy
}

export class FontMatcher {
  readonly #families: CatalogFamily[]
  readonly #byName = new Map<string, CatalogFamily[]>()

  constructor(families: CatalogFamily[]) {
    this.#families = families
    for (const family of [...families].reverse()) {
      const normalized = key(family.family)
      const existing = this.#byName.get(normalized)
      if (existing) existing.push(family)
      else this.#byName.set(normalized, [family])
    }
  }

  match(font: PageFont): FontMatch | null {
    return this.matchCandidates(font)[0] ?? null
  }

  matchCandidates(font: PageFont): FontMatch[] {
    const out: FontMatch[] = []
    const seen = new Set<string>()
    const push = (families: CatalogFamily[], weight: number, italic: boolean, exact: boolean) => {
      for (const family of families) {
        const match = FontMatcher.#pick(family, weight, italic, exact)
        if (!match) continue
        const id = `${match.family.source}:${match.family.id}:${match.style.weight}:${match.style.italic ? 'i' : 'n'}`
        if (!seen.has(id)) {
          seen.add(id)
          out.push(match)
        }
      }
    }

    const words = (font.font ?? '').split(/\s+/).filter(Boolean)
    for (let length = words.length; length > 0; length--) {
      const families = this.#byName.get(key(words.slice(0, length).join(' ')))
      if (families) {
        const styleWords = words.slice(length)
        push(families, FontMatcher.#weightOf(font, styleWords), FontMatcher.#italicOf(font, styleWords), true)
        break
      }
    }

    for (const raw of [font.font, font.baseFont]) {
      if (!raw) continue
      for (const hit of this.#matchRaw(raw, font)) {
        const id = `${hit.family.source}:${hit.family.id}:${hit.style.weight}:${hit.style.italic ? 'i' : 'n'}`
        if (!seen.has(id)) {
          seen.add(id)
          out.push(hit)
        }
      }
    }

    const styleWords = [
      ...words,
      ...(font.baseFont ? font.baseFont.replace(SUBSET_PREFIX, '').split(/[\s_,+-]+/).filter(Boolean) : []),
    ]
    const similar = this.#families.find((family) => family.source === 'fontsource' && family.id === SIMILAR[font.family])
    if (similar) {
      push([similar], FontMatcher.#weightOf(font, styleWords), FontMatcher.#italicOf(font, styleWords), false)
    }
    return out
  }

  #matchRaw(raw: string, font: PageFont): FontMatch[] {
    const cleaned = raw.replace(SUBSET_PREFIX, '').trim()
    if (!cleaned) return []
    const baseTokens = cleaned.split(/[\s_,+-]+/).filter(Boolean)
    const camelTokens = splitCamel(cleaned).split(/[\s_,+-]+/).filter(Boolean)
    const noFoundry = stripTrailing(camelTokens, FOUNDRY_SUFFIX)
    const noEdition = stripTrailing(noFoundry, EDITION_SUFFIX)

    const variants: string[][] = [
      baseTokens,
      camelTokens,
      expandWidths(camelTokens),
      noFoundry,
      expandWidths(noFoundry),
      noEdition,
      expandWidths(noEdition),
    ]

    for (const tokens of variants) {
      for (let length = tokens.length; length > 0; length--) {
        const families = this.#byName.get(key(tokens.slice(0, length).join(' ')))
        if (families) {
          const styleWords = tokens.slice(length)
          return families
            .map((family) => FontMatcher.#pick(family, FontMatcher.#weightOf(font, styleWords), FontMatcher.#italicOf(font, styleWords), true))
            .filter((match): match is FontMatch => match !== null)
        }
      }
    }

    // Try stripping concatenated PostScript style suffixes (e.g. FredokaOneRegular, RobotoBoldItalic).
    let stem = cleaned.replace(/[\s_,+-]+/g, '')
    const stripped: string[] = []
    for (let i = 0; i < 4; i++) {
      const hit = stem.match(TRAILING_STYLE)
      if (!hit || hit.index === undefined || hit.index < 3) break
      stripped.unshift(hit[1])
      stem = stem.slice(0, hit.index)
      const families = this.#byName.get(key(stem)) ?? this.#byName.get(key(expandWidths(splitCamel(stem).split(/\s+/)).join(' ')))
      if (families) {
        return families
          .map((family) => FontMatcher.#pick(family, FontMatcher.#weightOf(font, stripped), FontMatcher.#italicOf(font, stripped), true))
          .filter((match): match is FontMatch => match !== null)
      }
    }
    return []
  }

  static #weightOf(font: PageFont, styleWords: string[]): number {
    for (const word of styleWords) {
      const normalized = key(word)
      const direct = WEIGHTS[normalized]
      if (direct !== undefined) return direct
      const stripped = normalized.replace(/(italic|oblique|it|obl)$/i, '')
      if (stripped && WEIGHTS[stripped] !== undefined) return WEIGHTS[stripped]
    }
    if (font.bold) return font.weight !== null && font.weight >= 600 ? font.weight : 700
    return font.weight ?? 400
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
