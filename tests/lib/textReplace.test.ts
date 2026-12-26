import { describe, expect, it } from 'vitest'
import { buildReplacement, preserveCaseMatch } from '@/lib/textReplace.ts'

describe('textReplace (VS Code Find & Replace semantics)', () => {
  it('preserves ALL UPPER, all lower, and FirstUpper casing', () => {
    expect(preserveCaseMatch('ALIS', 'acme')).toBe('ACME')
    expect(preserveCaseMatch('alis', 'ACME')).toBe('acme')
    expect(preserveCaseMatch('Alis', 'acme')).toBe('Acme')
  })

  it('supports match case, whole word, preserve case, and regex capture groups', () => {
    const base = { mode: 'substring' as const, find: 'alis', replaceWith: 'acme', matchCase: false, wholeWord: true, preserveCase: true, useRegex: false }
    expect(buildReplacement('ALIS Pro and alis.in (realist)', base)).toEqual({
      text: 'ACME Pro and acme.in (realist)',
      changed: true,
      error: null,
    })

    const regex = buildReplacement('Page 4 of 29', {
      mode: 'substring',
      find: 'Page (\\d+) of (\\d+)',
      replaceWith: '$1/$2',
      matchCase: true,
      wholeWord: false,
      preserveCase: false,
      useRegex: true,
    })
    expect(regex).toEqual({ text: '4/29', changed: true, error: null })

    const invalid = buildReplacement('Page 1', { ...base, useRegex: true, find: '[' })
    expect(invalid.error).toBeTruthy()
    expect(invalid.changed).toBe(false)
  })

  it('supports pattern template replacement preserving dynamic digits', () => {
    expect(
      buildReplacement('Page 12 of 29', {
        mode: 'pattern',
        find: '',
        replaceWith: '# / #',
        matchCase: false,
        wholeWord: false,
        preserveCase: false,
        useRegex: false,
      }),
    ).toEqual({ text: '12 / 29', changed: true, error: null })
  })
})
