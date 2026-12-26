#!/usr/bin/env node
import http from 'node:http'
import readline from 'node:readline'

const HOST = process.env.TINTENFISCH_MCP_HOST || '127.0.0.1'
const PORT = Number(process.env.TINTENFISCH_MCP_PORT || 4175)
const REQUEST_TIMEOUT_MS = Number(process.env.TINTENFISCH_MCP_TIMEOUT_MS || 30_000)
const KEEP_ALIVE = process.env.TINTENFISCH_MCP_KEEP_ALIVE === '1' || process.argv.includes('--server')

const PROTOCOL_VERSION = '2024-11-05'
const SERVER_INFO = { name: 'tintenfisch-mcp', version: '0.1.0' }

const TOOLS = [
  {
    name: 'get_document_info',
    description: 'Get metadata and page dimensions for the PDF currently open in the Tintenfisch browser tab.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_pages',
    description: 'List all pages in the currently open PDF with their page IDs, dimensions (pt), and rotation.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_page_text',
    description: 'Get all text paragraphs on a page, including line indices, bounding boxes, and text content.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string', description: 'Page ID from list_pages.' },
      },
      required: ['pageId'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_text',
    description: 'Search for text across the currently open PDF and return matching page IDs and bounding boxes.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to search for.' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'replace_text',
    description:
      'Replace text across one or more paragraphs in the currently open PDF. Uses live engine editing so changes appear immediately with undo/redo.',
    inputSchema: {
      type: 'object',
      properties: {
        targets: {
          type: 'array',
          description: 'Paragraph targets to update. Use get_page_text to discover pageId and lines.',
          items: {
            type: 'object',
            properties: {
              pageId: { type: 'string' },
              lines: { type: 'array', items: { type: 'integer' } },
              replacementText: { type: 'string', description: 'Optional per-target replacement when mode is exactPerTarget.' },
            },
            required: ['pageId', 'lines'],
            additionalProperties: false,
          },
          minItems: 1,
        },
        mode: {
          type: 'string',
          enum: ['full', 'substring', 'exactPerTarget'],
          default: 'substring',
          description: 'Replacement mode: "substring" replaces occurrences of `find` with `to`; "full" replaces entire paragraph text; "exactPerTarget" uses each target\'s `replacementText`.',
        },
        find: { type: 'string', description: 'Substring to find (required when mode is "substring").' },
        to: { type: 'string', description: 'Replacement text (used when mode is "full" or "substring").' },
        caseSensitive: { type: 'boolean', default: false },
        anchor: { type: 'string', enum: ['auto', 'left', 'center', 'right'], default: 'auto' },
      },
      required: ['targets'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_text_block',
    description: 'Add a new text block at a given position (in PDF points) on a page.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string' },
        x: { type: 'number', description: 'X coordinate in PDF points.' },
        y: { type: 'number', description: 'Y coordinate in PDF points.' },
        text: { type: 'string', description: 'Text content to insert.' },
        family: { type: 'string', enum: ['sans', 'serif', 'mono'], default: 'sans' },
        size: { type: 'number', default: 12 },
        bold: { type: 'boolean', default: false },
        italic: { type: 'boolean', default: false },
        color: {
          type: 'array',
          items: { type: 'number' },
          minItems: 3,
          maxItems: 3,
          default: [0, 0, 0],
          description: 'RGB color with values in [0, 1].',
        },
      },
      required: ['pageId', 'x', 'y', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_text_matches',
    description: 'Delete one or more text paragraph targets from the PDF.',
    inputSchema: {
      type: 'object',
      properties: {
        targets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              pageId: { type: 'string' },
              lines: { type: 'array', items: { type: 'integer' } },
            },
            required: ['pageId', 'lines'],
            additionalProperties: false,
          },
          minItems: 1,
        },
      },
      required: ['targets'],
      additionalProperties: false,
    },
  },
  {
    name: 'rotate_pages',
    description: 'Rotate one or more pages by multiples of 90 degrees.',
    inputSchema: {
      type: 'object',
      properties: {
        pageIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
        quarterTurns: { type: 'integer', description: 'Number of 90-degree clockwise turns (negative for counter-clockwise).' },
      },
      required: ['pageIds', 'quarterTurns'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_pages',
    description: 'Delete one or more pages from the currently open PDF.',
    inputSchema: {
      type: 'object',
      properties: {
        pageIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['pageIds'],
      additionalProperties: false,
    },
  },
  {
    name: 'move_pages',
    description: 'Move one or more pages to a new position before another page (or to the end if before is null).',
    inputSchema: {
      type: 'object',
      properties: {
        pageIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
        before: { type: ['string', 'null'], default: null, description: 'Page ID to insert before, or null to move to the end.' },
      },
      required: ['pageIds'],
      additionalProperties: false,
    },
  },
  {
    name: 'insert_blank_page',
    description: 'Insert a blank page before a target page ID (or at the end if before is null).',
    inputSchema: {
      type: 'object',
      properties: {
        before: { type: ['string', 'null'], default: null },
        width: { type: 'number', default: 595 },
        height: { type: 'number', default: 842 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_comments',
    description: 'List all comments and annotations in the currently open PDF.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'add_note',
    description: 'Add a sticky note annotation at a position on a page.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        text: { type: 'string' },
        author: { type: 'string', default: 'AI Agent' },
        color: {
          type: 'array',
          items: { type: 'number' },
          minItems: 3,
          maxItems: 3,
          default: [1, 0.85, 0.25],
        },
      },
      required: ['pageId', 'x', 'y', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_comment',
    description: 'Delete a comment/annotation by page ID and comment ID.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'string' },
        commentId: { type: 'string' },
      },
      required: ['pageId', 'commentId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_form_fields',
    description: 'List all form fields and their current values in the currently open PDF.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_form_field',
    description: 'Update a form field value (text, checkbox, radio, or choices).',
    inputSchema: {
      type: 'object',
      properties: {
        fieldId: { type: 'string' },
        input: {
          type: 'object',
          description: 'Matches FieldInput: { kind: "text", text }, { kind: "checked", checked }, { kind: "radio", widget }, or { kind: "choices", choices }.',
          properties: {
            kind: { type: 'string', enum: ['text', 'checked', 'radio', 'choices'] },
            text: { type: 'string' },
            checked: { type: 'boolean' },
            widget: { type: 'string' },
            choices: { type: 'array', items: { type: 'string' } },
          },
          required: ['kind'],
        },
      },
      required: ['fieldId', 'input'],
      additionalProperties: false,
    },
  },
  {
    name: 'undo',
    description: 'Undo the last edit in the currently open PDF.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'redo',
    description: 'Redo the last undone edit in the currently open PDF.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_bookmarks',
    description: 'List the PDF outline / bookmarks.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'add_bookmark',
    description: 'Add a bookmark pointing to a page or URI.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        parent: { type: ['string', 'null'], default: null },
        index: { type: 'integer', default: 0 },
        pageId: { type: 'string', description: 'Target page ID (optional).' },
        uri: { type: 'string', description: 'Target URI (optional).' },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'apply_redactions',
    description: 'Permanently apply all pending redaction annotations in the document.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'request_engine_command',
    description:
      'Advanced escape hatch: send a raw JSON command directly to Tintenfisch EngineClient.request (for operations not covered by higher-level tools).',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'object', description: 'Raw command object matching src/types/protocol.ts Command.' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
]

const clients = new Set()
const pending = new Map()
let nextCallId = 1

function isAllowedOrigin(origin) {
  if (!origin) return true
  try {
    const url = new URL(origin)
    return (
      url.hostname === 'localhost' ||
      url.hostname === '127.0.0.1' ||
      url.hostname === '[::1]' ||
      url.protocol === 'tauri:'
    )
  } catch {
    return false
  }
}

function setCors(req, res) {
  const origin = req.headers.origin
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 10 * 1024 * 1024) {
        reject(new Error('request body too large'))
        req.destroy()
      }
    })
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {})
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

function startBridgeServer() {
  const server = http.createServer(async (req, res) => {
    setCors(req, res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`)

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, connectedClients: clients.size, host: HOST, port: PORT }))
      return
    }

    if (req.method === 'GET' && url.pathname === '/events') {
      const origin = req.headers.origin
      if (origin && !isAllowedOrigin(origin)) {
        res.writeHead(403, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'origin not allowed' }))
        return
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      })
      res.write('event: ready\ndata: {"ok":true}\n\n')
      clients.add(res)

      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          clearInterval(heartbeat)
        }
      }, 15_000)

      req.on('close', () => {
        clearInterval(heartbeat)
        clients.delete(res)
      })
      return
    }

    if (req.method === 'POST' && url.pathname === '/result') {
      try {
        const body = await readJsonBody(req)
        const entry = pending.get(body.callId)
        if (entry) {
          pending.delete(body.callId)
          clearTimeout(entry.timer)
          if (body.ok) entry.resolve(body.result)
          else entry.reject(new Error(body.error || 'browser tool call failed'))
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
      } catch (error) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: error.message }))
      }
      return
    }

    if (req.method === 'POST' && url.pathname === '/mcp') {
      try {
        const body = await readJsonBody(req)
        const reply = await handleRpcMessage(body)
        if (!reply) {
          res.writeHead(202)
          res.end()
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(reply))
      } catch (error) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: error.message } }))
      }
      return
    }

    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'not found' }))
  })

  server.on('error', (error) => {
    process.stderr.write(`[tintenfisch-mcp] bridge error: ${error.message}\n`)
  })

  server.listen(PORT, HOST, () => {
    process.stderr.write(`[tintenfisch-mcp] browser bridge listening on http://${HOST}:${PORT}\n`)
  })

  return server
}

function callBrowser(tool, args) {
  const client = [...clients].at(-1)
  if (!client) {
    return Promise.reject(
      new Error(
        `No Tintenfisch browser tab is connected to http://${HOST}:${PORT}. Open the app in your browser (with dev mode or ?mcp=1) and try again.`,
      ),
    )
  }

  const callId = String(nextCallId++)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(callId)
      reject(new Error(`Timed out waiting for browser to execute "${tool}" after ${REQUEST_TIMEOUT_MS}ms`))
    }, REQUEST_TIMEOUT_MS)

    pending.set(callId, { resolve, reject, timer })
    const payload = JSON.stringify({ callId, tool, args: args ?? {} })
    client.write(`event: call\ndata: ${payload}\n\n`)
  })
}

function sendRpc(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function formatToolResult(result) {
  return {
    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
  }
}

async function handleRpcMessage(message) {
  const { id, method, params } = message

  if (method === 'notifications/initialized' || id === undefined || id === null) {
    return null
  }

  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      }
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} }
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
    }

    if (method === 'tools/call') {
      const toolName = params?.name
      if (!toolName || !TOOLS.some((tool) => tool.name === toolName)) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `Unknown tool: ${String(toolName)}` }],
            isError: true,
          },
        }
      }
      try {
        const result = await callBrowser(toolName, params?.arguments ?? {})
        return { jsonrpc: '2.0', id, result: formatToolResult(result) }
      } catch (error) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
            isError: true,
          },
        }
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    }
  } catch (error) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
    }
  }
}

async function handleRpc(message) {
  const reply = await handleRpcMessage(message)
  if (reply) sendRpc(reply)
}

const httpServer = startBridgeServer()

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  try {
    const message = JSON.parse(trimmed)
    void handleRpc(message)
  } catch (error) {
    process.stderr.write(`[tintenfisch-mcp] invalid JSON-RPC input: ${error.message}\n`)
  }
})

function shutdown() {
  for (const [, entry] of pending) {
    clearTimeout(entry.timer)
    entry.reject(new Error('MCP server shutting down'))
  }
  pending.clear()
  for (const client of clients) client.end()
  clients.clear()
  httpServer.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 500).unref()
}

if (!KEEP_ALIVE) {
  rl.on('close', shutdown)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
