import { pdfDate } from '@/lib/pdfDate.ts'
import { engine } from '@/services/EngineClient.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import type {
  BulkTextEditRequest,
  BundledFamily,
  Command,
  DocumentChange,
  FieldInput,
  PagesChange,
  Rgb,
  Target,
  TextAnchor,
  TextReplaceMode,
} from '@/types/protocol.ts'

export interface McpCallMessage {
  callId: string
  tool: string
  args: Record<string, unknown>
}

const DEFAULT_PORT = 4175
const STORAGE_KEY = 'tintenfisch.mcp'

function ensureDocumentReady() {
  const { document } = useDocumentStore.getState()
  if (document.phase !== 'ready') {
    throw new Error(`No PDF document is currently ready (current phase: ${document.phase}).`)
  }
  return document
}

function notifyDocumentChange(change: DocumentChange | undefined) {
  const documents = useDocumentStore.getState()
  if (change && change.dirtyPages.length > 0) documents.touchPages(change.dirtyPages)
  documents.markChanged()
}

function notifyPagesChange(change: PagesChange) {
  const documents = useDocumentStore.getState()
  documents.replacePages(change.pages)
  if (change.dirtyPages.length > 0) documents.touchPages(change.dirtyPages)
  documents.markChanged()
}

function asRgb(value: unknown, fallback: Rgb): Rgb {
  if (Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number')) {
    return [value[0], value[1], value[2]]
  }
  return fallback
}

function asStringArray(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new Error(`"${name}" must be an array of strings`)
  }
  return value
}

export async function executeMcpTool(tool: string, args: Record<string, unknown>): Promise<unknown> {
  switch (tool) {
    case 'get_document_info': {
      const doc = ensureDocumentReady()
      return {
        name: doc.name,
        version: doc.version,
        byteLength: doc.byteLength,
        objectCount: doc.objectCount,
        pageCount: doc.pageCount,
        repaired: doc.repaired,
        xfa: doc.xfa,
        pages: doc.pages,
      }
    }

    case 'list_pages': {
      const doc = ensureDocumentReady()
      return { pageCount: doc.pages.length, pages: doc.pages }
    }

    case 'get_page_text': {
      ensureDocumentReady()
      const pageId = String(args.pageId ?? '')
      if (!pageId) throw new Error('"pageId" is required')
      const paragraphs = await engine.request({ kind: 'textParagraphs', pageId })
      return { pageId, paragraphs }
    }

    case 'find_text': {
      ensureDocumentReady()
      const query = String(args.query ?? '')
      if (!query) throw new Error('"query" is required')
      const matches = await engine.request({ kind: 'find', query })
      return { query, matchCount: matches.length, matches }
    }

    case 'replace_text': {
      ensureDocumentReady()
      const rawTargets = args.targets
      if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
        throw new Error('"targets" must be a non-empty array')
      }
      const modeName = typeof args.mode === 'string' ? args.mode : 'substring'
      const anchor = (typeof args.anchor === 'string' ? args.anchor : 'auto') as TextAnchor
      let mode: TextReplaceMode
      if (modeName === 'full') {
        mode = { kind: 'full', to: String(args.to ?? '') }
      } else if (modeName === 'exactPerTarget') {
        mode = { kind: 'exactPerTarget' }
      } else {
        const find = String(args.find ?? '')
        if (!find) throw new Error('"find" is required when mode is "substring"')
        mode = {
          kind: 'substring',
          find,
          to: String(args.to ?? ''),
          caseSensitive: Boolean(args.caseSensitive),
        }
      }
      const request: BulkTextEditRequest = {
        targets: rawTargets.map((t) => {
          const item = t as { pageId: string; lines: number[]; replacementText?: string }
          return {
            pageId: item.pageId,
            lines: item.lines,
            replacementText: item.replacementText ?? null,
          }
        }),
        replace: { mode, anchor },
      }
      const change = await engine.request({ kind: 'editTextMatches', request })
      notifyDocumentChange(change)
      return { ok: true, dirtyPages: change.dirtyPages }
    }

    case 'add_text_block': {
      ensureDocumentReady()
      const pageId = String(args.pageId ?? '')
      const text = String(args.text ?? '')
      const x = Number(args.x)
      const y = Number(args.y)
      if (!pageId || Number.isNaN(x) || Number.isNaN(y)) {
        throw new Error('"pageId", "x", "y", and "text" are required')
      }
      const family = (args.family === 'serif' || args.family === 'mono' ? args.family : 'sans') as BundledFamily
      const draft = {
        x,
        y,
        text,
        caret: text.length,
        selection: null,
        family,
        catalog: null,
        bold: Boolean(args.bold),
        italic: Boolean(args.italic),
        size: typeof args.size === 'number' ? args.size : 12,
        color: asRgb(args.color, [0, 0, 0]),
      }
      await engine.request({ kind: 'previewNewText', pageId, draft })
      const change = await engine.request({ kind: 'commitEdit', uiState: '' })
      notifyDocumentChange(change)
      return { ok: true, dirtyPages: change.dirtyPages }
    }

    case 'delete_text_matches': {
      ensureDocumentReady()
      const rawTargets = args.targets
      if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
        throw new Error('"targets" must be a non-empty array')
      }
      const targets = rawTargets.map((t) => {
        const item = t as { pageId: string; lines: number[] }
        return {
          pageId: item.pageId,
          lines: item.lines,
          includeRules: false,
          includeImages: false,
          bandHeight: null,
        }
      })
      const change = await engine.request({ kind: 'deleteTextMatches', targets })
      notifyDocumentChange(change)
      return { ok: true, dirtyPages: change.dirtyPages }
    }

    case 'rotate_pages': {
      ensureDocumentReady()
      const pageIds = asStringArray(args.pageIds, 'pageIds')
      const quarterTurns = Number(args.quarterTurns)
      if (!Number.isInteger(quarterTurns)) throw new Error('"quarterTurns" must be an integer')
      const change = await engine.request({ kind: 'rotatePages', pageIds, quarterTurns })
      notifyPagesChange(change)
      return { ok: true, pages: change.pages, dirtyPages: change.dirtyPages }
    }

    case 'delete_pages': {
      ensureDocumentReady()
      const pageIds = asStringArray(args.pageIds, 'pageIds')
      const change = await engine.request({ kind: 'deletePages', pageIds })
      notifyPagesChange(change)
      return { ok: true, pages: change.pages, dirtyPages: change.dirtyPages }
    }

    case 'move_pages': {
      ensureDocumentReady()
      const pageIds = asStringArray(args.pageIds, 'pageIds')
      const before = typeof args.before === 'string' ? args.before : null
      const change = await engine.request({ kind: 'movePages', pageIds, before })
      notifyPagesChange(change)
      return { ok: true, pages: change.pages, dirtyPages: change.dirtyPages }
    }

    case 'insert_blank_page': {
      ensureDocumentReady()
      const before = typeof args.before === 'string' ? args.before : null
      const width = typeof args.width === 'number' ? args.width : 595
      const height = typeof args.height === 'number' ? args.height : 842
      const change = await engine.request({ kind: 'insertBlankPage', before, width, height })
      notifyPagesChange(change)
      return { ok: true, pages: change.pages, dirtyPages: change.dirtyPages }
    }

    case 'list_comments': {
      ensureDocumentReady()
      const comments = await engine.request({ kind: 'comments' })
      return { comments }
    }

    case 'add_note': {
      ensureDocumentReady()
      const pageId = String(args.pageId ?? '')
      const x = Number(args.x)
      const y = Number(args.y)
      const text = String(args.text ?? '')
      if (!pageId || Number.isNaN(x) || Number.isNaN(y)) {
        throw new Error('"pageId", "x", "y", and "text" are required')
      }
      const added = await engine.request({
        kind: 'addMarkup',
        pageId,
        markup: { kind: 'note', at: [x, y], text },
        style: {
          color: asRgb(args.color, [1, 0.85, 0.25]),
          width: 1,
          author: typeof args.author === 'string' ? args.author : 'AI Agent',
          date: pdfDate(new Date()),
        },
      })
      notifyDocumentChange({ dirtyPages: added.dirtyPages })
      return { ok: true, id: added.id, dirtyPages: added.dirtyPages }
    }

    case 'delete_comment': {
      ensureDocumentReady()
      const pageId = String(args.pageId ?? '')
      const commentId = String(args.commentId ?? '')
      if (!pageId || !commentId) throw new Error('"pageId" and "commentId" are required')
      const change = await engine.request({ kind: 'deleteComment', pageId, commentId })
      notifyDocumentChange(change)
      return { ok: true, dirtyPages: change.dirtyPages }
    }

    case 'list_form_fields': {
      ensureDocumentReady()
      const fields = await engine.request({ kind: 'fields' })
      return { fields }
    }

    case 'set_form_field': {
      ensureDocumentReady()
      const fieldId = String(args.fieldId ?? '')
      if (!fieldId || !args.input || typeof args.input !== 'object') {
        throw new Error('"fieldId" and "input" are required')
      }
      const change = await engine.request({ kind: 'setField', fieldId, input: args.input as FieldInput })
      notifyDocumentChange(change)
      return { ok: true, dirtyPages: change.dirtyPages }
    }

    case 'undo': {
      ensureDocumentReady()
      await useEditingStore.getState().undo()
      return { ok: true }
    }

    case 'redo': {
      ensureDocumentReady()
      await useEditingStore.getState().redo()
      return { ok: true }
    }

    case 'list_bookmarks': {
      ensureDocumentReady()
      const outline = await engine.request({ kind: 'outline' })
      return { outline }
    }

    case 'add_bookmark': {
      ensureDocumentReady()
      const title = String(args.title ?? '')
      if (!title) throw new Error('"title" is required')
      const parent = typeof args.parent === 'string' ? args.parent : null
      const index = typeof args.index === 'number' ? args.index : 0
      let target: Target | null = null
      if (typeof args.pageId === 'string' && args.pageId) {
        target = { kind: 'page', pageId: args.pageId, top: null }
      } else if (typeof args.uri === 'string' && args.uri) {
        target = { kind: 'uri', uri: args.uri }
      }
      const id = await engine.request({ kind: 'addBookmark', parent, index, title, target })
      notifyDocumentChange(undefined)
      return { ok: true, id }
    }

    case 'apply_redactions': {
      ensureDocumentReady()
      const change = await engine.request({ kind: 'applyRedactions' })
      notifyDocumentChange(change)
      return { ok: true, dirtyPages: change.dirtyPages }
    }

    case 'request_engine_command': {
      ensureDocumentReady()
      const command = args.command as Command | undefined
      if (!command || typeof command !== 'object' || typeof command.kind !== 'string') {
        throw new Error('"command" object with a "kind" string is required')
      }
      const result = await engine.request(command)
      if (result && typeof result === 'object') {
        if ('pages' in result && Array.isArray((result as PagesChange).pages) && 'dirtyPages' in result) {
          notifyPagesChange(result as PagesChange)
        } else if ('dirtyPages' in result && Array.isArray((result as DocumentChange).dirtyPages)) {
          notifyDocumentChange(result as DocumentChange)
        }
      }
      return result
    }

    default:
      throw new Error(`Unsupported MCP tool: ${tool}`)
  }
}

function shouldEnableBridge(): boolean {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return false
  const params = new URLSearchParams(window.location.search)
  if (params.get('mcp') === '0') return false
  if (params.get('mcp') === '1') return true
  if (window.localStorage.getItem(STORAGE_KEY) === '1') return true
  return import.meta.env.DEV || import.meta.env.VITE_MCP_ENABLED === 'true'
}

function resolveBridgeBaseUrl(): string {
  const params = new URLSearchParams(window.location.search)
  const portParam = Number(params.get('mcpPort') || import.meta.env.VITE_MCP_PORT || DEFAULT_PORT)
  const port = Number.isInteger(portParam) && portParam > 0 && portParam < 65536 ? portParam : DEFAULT_PORT
  const host = window.location.hostname || '127.0.0.1'
  return `http://${host}:${port}`
}

let activeSource: EventSource | null = null

export function startMcpBridge(): () => void {
  if (!shouldEnableBridge()) return () => {}
  if (activeSource) {
    activeSource.close()
    activeSource = null
  }

  const baseUrl = resolveBridgeBaseUrl()
  const source = new EventSource(`${baseUrl}/events`)
  activeSource = source

  source.addEventListener('call', (event) => {
    void (async () => {
      let payload: McpCallMessage
      try {
        payload = JSON.parse((event as MessageEvent<string>).data) as McpCallMessage
      } catch {
        return
      }
      try {
        const result = await executeMcpTool(payload.tool, payload.args ?? {})
        await fetch(`${baseUrl}/result`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callId: payload.callId, ok: true, result }),
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await fetch(`${baseUrl}/result`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callId: payload.callId, ok: false, error: message }),
        })
      }
    })()
  })

  return () => {
    source.close()
    if (activeSource === source) activeSource = null
  }
}
