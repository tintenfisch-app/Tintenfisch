export type UiReplaceMode = 'full' | 'substring' | 'pattern'

export interface ReplaceOptions {
  mode: UiReplaceMode
  find: string
  replaceWith: string
  matchCase: boolean
  wholeWord: boolean
  preserveCase: boolean
  useRegex: boolean
}

export interface ReplaceResult {
  text: string
  changed: boolean
  error: string | null
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Matches VS Code's Preserve Case behavior (ALL UPPER, all lower, FirstUpper). */
export function preserveCaseMatch(original: string, replacement: string): string {
  if (!original || !replacement) return replacement
  if (original === original.toUpperCase() && original !== original.toLowerCase()) {
    return replacement.toUpperCase()
  }
  if (original === original.toLowerCase() && original !== original.toUpperCase()) {
    return replacement.toLowerCase()
  }
  const first = original[0]
  if (first === first.toUpperCase() && first !== first.toLowerCase()) {
    const rest = original.slice(1)
    if (rest === rest.toLowerCase()) {
      return replacement[0].toUpperCase() + replacement.slice(1).toLowerCase()
    }
    return replacement[0].toUpperCase() + replacement.slice(1)
  }
  return replacement
}

function applyPatternTemplate(source: string, template: string): string {
  const captures = source.match(/\d+/g) ?? []
  let index = 0
  return template.replace(/#/g, () => (index < captures.length ? captures[index++] : '#'))
}

export function buildReplacement(source: string, options: ReplaceOptions): ReplaceResult {
  if (options.mode === 'full') {
    const next = options.replaceWith
    return { text: next, changed: next !== source, error: null }
  }
  if (options.mode === 'pattern') {
    const next = applyPatternTemplate(source, options.replaceWith)
    return { text: next, changed: next !== source, error: null }
  }
  if (!options.find) {
    return { text: source, changed: false, error: null }
  }
  let pattern = options.useRegex ? options.find : escapeRegExp(options.find)
  if (options.wholeWord) {
    pattern = `\\b(?:${pattern})\\b`
  }
  let regex: RegExp
  try {
    regex = new RegExp(pattern, options.matchCase ? 'g' : 'gi')
  } catch (error) {
    return { text: source, changed: false, error: (error as Error).message }
  }
  const next = source.replace(regex, (matched, ...args) => {
    let out = options.replaceWith
    if (options.useRegex) {
      // Support $0..$9 capture references cleanly.
      const groups = args.slice(0, -2) as Array<string | undefined>
      out = out.replace(/\$(\$|&|\d+)/g, (_, token: string) => {
        if (token === '$') return '$'
        if (token === '&' || token === '0') return matched
        const group = groups[Number(token) - 1]
        return group ?? ''
      })
    }
    return options.preserveCase ? preserveCaseMatch(matched, out) : out
  })
  return { text: next, changed: next !== source, error: null }
}
