import type { Command, Priority, Response, Results, WorkerMessage } from '@/types/protocol.ts'

export interface EnginePort {
  postMessage(message: WorkerMessage, transfer: Transferable[]): void
  onmessage: ((event: MessageEvent<Response>) => void) | null
}

export interface RequestOptions {
  priority?: Priority
  group?: string
  signal?: AbortSignal
}

export class CancelledError extends Error {
  constructor() {
    super('cancelled')
    this.name = 'CancelledError'
  }
}

export interface CommandSettlement {
  ok: true
  result: unknown
  beforeRevision: string
  afterRevision: string
}

export interface CommandFailure {
  ok: false
  cancelled: boolean
  error: string
}

export interface CommandObserver {
  capture?(command: Command): unknown
  settled?(captured: unknown, outcome: CommandSettlement | CommandFailure): void
}

interface PendingRequest {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  captured?: Array<{ observer: CommandObserver; token: unknown }>
}

export class EngineClient {
  #port: EnginePort | null = null
  readonly #pending = new Map<number, PendingRequest>()
  readonly #changeListeners = new Set<() => void>()
  readonly #commandObservers = new Set<CommandObserver>()
  #nextId = 1
  #revision = ''

  connect(port: EnginePort) {
    this.#pending.clear()
    this.#revision = ''
    this.#port = port
    port.onmessage = (event) => this.#settle(event.data)
  }

  get revision(): string {
    return this.#revision
  }

  onChange(listener: () => void): () => void {
    this.#changeListeners.add(listener)
    return () => this.#changeListeners.delete(listener)
  }

  observeCommands(observer: CommandObserver): () => void {
    this.#commandObservers.add(observer)
    return () => this.#commandObservers.delete(observer)
  }

  request<C extends Command>(command: C, options: RequestOptions = {}): Promise<Results[C['kind']]> {
    const { priority = 'interactive', group, signal } = options
    const port = this.#port
    if (!port) return Promise.reject(new Error('the engine is not connected'))
    if (signal?.aborted) return Promise.reject(new CancelledError())
    const id = this.#nextId++
    const captured = this.#capture(command)
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (result: unknown) => void, reject, captured })
      signal?.addEventListener('abort', () => this.#cancel(id), { once: true })
      port.postMessage({ ...command, id, priority, group }, EngineClient.#transferablesOf(command))
    })
  }

  #capture(command: Command): Array<{ observer: CommandObserver; token: unknown }> | undefined {
    if (this.#commandObservers.size === 0) return undefined
    let captured: Array<{ observer: CommandObserver; token: unknown }> | undefined
    for (const observer of this.#commandObservers) {
      const token = observer.capture?.(command)
      if (token !== undefined) {
        captured ??= []
        captured.push({ observer, token })
      }
    }
    return captured
  }

  #cancel(id: number) {
    const pending = this.#pending.get(id)
    if (!pending) return
    this.#pending.delete(id)
    pending.reject(new CancelledError())
    this.#notify(pending, { ok: false, cancelled: true, error: 'cancelled' })
    this.#port?.postMessage({ kind: 'cancel', ids: [id] }, [])
  }

  #notify(pending: PendingRequest, outcome: CommandSettlement | CommandFailure) {
    if (!pending.captured) return
    for (const { observer, token } of pending.captured) {
      observer.settled?.(token, outcome)
    }
  }

  static #transferablesOf(command: Command): Transferable[] {
    return 'bytes' in command ? [command.bytes.buffer as ArrayBuffer] : []
  }

  #settle(response: Response) {
    const beforeRevision = this.#revision
    if (response.ok && response.revision !== this.#revision) {
      this.#revision = response.revision
      this.#changeListeners.forEach((listener) => listener())
    }
    const pending = this.#pending.get(response.id)
    if (!pending) return
    this.#pending.delete(response.id)
    if (response.ok) {
      this.#notify(pending, { ok: true, result: response.result, beforeRevision, afterRevision: this.#revision })
      pending.resolve(response.result)
    } else {
      this.#notify(pending, { ok: false, cancelled: Boolean(response.cancelled), error: response.error })
      pending.reject(response.cancelled ? new CancelledError() : new Error(response.error))
    }
  }
}

export const engine = new EngineClient()
