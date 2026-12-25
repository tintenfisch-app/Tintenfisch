import { describe, expect, it } from 'vitest'
import type { PageFont } from '@/types/protocol.ts'
import { parseCatalog } from '@/services/fontCatalog.ts'
import { FontMatcher } from '@/lib/FontMatcher.ts'

const families = parseCatalog({
  fontsource: [
    ['inter', 'Inter', 'sans-serif', [400, 700], true, true],
    ['source-serif-4', 'Source Serif 4', 'serif', [400, 700], false, false],
    ['jetbrains-mono', 'JetBrains Mono', 'monospace', [400], false, false],
    ['roboto', 'Roboto', 'sans-serif', [300, 400, 500, 700], true, true],
    ['fredoka-one', 'Fredoka One', 'display', [400], false, false],
    ['ibm-plex-sans-condensed', 'IBM Plex Sans Condensed', 'sans-serif', [400, 700], true, true],
    ['poppins', 'Poppins', 'sans-serif', [400, 700], true, false],
  ],
  fontshare: [
    [
      'cabinet-grotesk',
      'Cabinet Grotesk',
      'sans',
      [
        [400, false, 'regular'],
        [700, false, 'bold'],
        [800, false, 'extrabold'],
      ],
    ],
    [
      'poppins',
      'Poppins',
      'sans',
      [
        [400, false, 'poppins-regular'],
        [700, false, 'poppins-bold'],
      ],
    ],
  ],
})

const font = (name: string | null, traits: Partial<PageFont> = {}): PageFont => ({
  name: 'F1',
  font: name,
  baseFont: 'AAAAAA+x',
  embedded: true,
  family: 'sans',
  bold: false,
  italic: false,
  weight: null,
  ...traits,
})

describe('FontMatcher', () => {
  const matcher = new FontMatcher(families)

  it('finds the family of a font by its name and the weight its style words give', () => {
    const match = matcher.match(font('Cabinet Grotesk Bold', { weight: 500 }))
    expect(match).toMatchObject({ exact: true, family: { id: 'cabinet-grotesk', source: 'fontshare' }, style: { weight: 700 } })
    expect(match?.style.urls).toEqual(['https://cdn.fontshare.com/wf/bold.ttf'])
  })

  it('falls back to the weight in the font when the name says nothing about it', () => {
    expect(matcher.match(font('Roboto', { weight: 500 }))?.style).toMatchObject({ weight: 500, italic: false })
    expect(matcher.match(font('Roboto Italic', { bold: true }))?.style).toMatchObject({ weight: 700, italic: true })
    expect(matcher.match(font('Roboto Bold'))?.style.urls).toEqual([
      'https://cdn.jsdelivr.net/fontsource/fonts/roboto@latest/latin-700-normal.ttf',
      'https://cdn.jsdelivr.net/fontsource/fonts/roboto@latest/latin-ext-700-normal.ttf',
    ])
  })

  it('takes a similar open font of the same kind when the family is unknown', () => {
    expect(matcher.match(font('Helvetica Neue', { bold: true }))).toMatchObject({ exact: false, family: { id: 'inter' }, style: { weight: 700 } })
    expect(matcher.match(font(null, { family: 'serif', weight: 400 }))).toMatchObject({ exact: false, family: { id: 'source-serif-4' } })
    expect(matcher.match(font('Consolas', { family: 'mono', bold: true }))?.style.weight).toBe(400)
  })

  it('matches subsetted PostScript baseFont names even when display font name is null or unspaced', () => {
    const matchFromBase = matcher.match(font(null, { baseFont: 'AXAQTI+FredokaOne-Regular' }))
    expect(matchFromBase).toMatchObject({ exact: true, family: { id: 'fredoka-one', source: 'fontsource' }, style: { weight: 400, italic: false } })
    expect(matchFromBase?.style.urls).toEqual(['https://cdn.jsdelivr.net/fontsource/fonts/fredoka-one@latest/latin-400-normal.ttf'])

    const matchFromUnspaced = matcher.match(font('FredokaOne-Regular', { baseFont: 'AXAQTI+FredokaOne-Regular' }))
    expect(matchFromUnspaced).toMatchObject({ exact: true, family: { id: 'fredoka-one', source: 'fontsource' } })

    const matchConcatenated = matcher.match(font(null, { baseFont: 'BBBBBB+RobotoBoldItalic' }))
    expect(matchConcatenated).toMatchObject({ exact: true, family: { id: 'roboto', source: 'fontsource' }, style: { weight: 700, italic: true } })
  })

  it('expands PostScript width abbreviations, splits acronyms, handles dual sources, and honors bold flag over stale OS/2 weight', () => {
    const condMatch = matcher.match(font(null, { baseFont: 'AUQYJH+IBMPlexSansCond' }))
    expect(condMatch).toMatchObject({ exact: true, family: { id: 'ibm-plex-sans-condensed', source: 'fontsource' }, style: { weight: 400 } })

    const condBold = matcher.match(font('IBMPlexSansCond-Bold', { baseFont: 'CCCCCC+IBMPlexSansCond-Bold' }))
    expect(condBold).toMatchObject({ exact: true, family: { id: 'ibm-plex-sans-condensed', source: 'fontsource' }, style: { weight: 700 } })

    const poppinsCandidates = matcher.matchCandidates(font('AVOHHP+Poppins-Bold', { baseFont: 'AVOHHP+Poppins-Bold' }))
    expect(poppinsCandidates.map((m) => `${m.family.source}:${m.family.id}`)).toContain('fontsource:poppins')
    expect(poppinsCandidates.map((m) => `${m.family.source}:${m.family.id}`)).toContain('fontshare:poppins')

    // Unknown heavy display font whose OS/2 weight misleadingly reports 400 while bold=true.
    const boldFallback = matcher.match(font('UnknownDisplay', { baseFont: 'DDDDDD+UnknownDisplay', bold: true, weight: 400 }))
    expect(boldFallback).toMatchObject({ exact: false, family: { id: 'inter' }, style: { weight: 700 } })
  })
})
