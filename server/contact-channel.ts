import { randomUUID } from 'node:crypto'
import { ImagePartSchema, type ImagePart } from '../packages/schema/src/message'
import type { ImageAttachment } from './images'
import type { Authorization, Channel, ChannelPort } from '@kinyo/being/client'
import {
  consentAnswer,
  consentRequest,
  openMailbox,
  readAnswer,
  readRequest,
  until,
  type ChatMessage,
  type Identity,
  type Mailbox,
} from '../packages/core/src/index'

/** What must survive a restart. */
export interface ChannelState {
  /** Unix seconds when this identity was created. */
  since(): number
  has(id: string): boolean
  add(id: string, contact?: string, at?: number): void
}
export interface ContactChannelOptions {
  name: string
  identity: Identity
  relay: string
  kind(contact: string): 'human' | 'agent' | undefined
  admitted?(id: string): number
  state: ChannelState
  maxBytes?: number
  readiness?(ready: boolean): void
  images?: {
    owner: string
    store: { attachments(owner: string, parts: readonly ImagePart[]): ImageAttachment[] }
  }
}

const REQUEST = 'x-a2a-request'
const REPLY = 'x-a2a-reply'
// One encrypted event holds at most 64 KiB after two layers of Base64.
const CHUNK = 15000
const FRESH_SECONDS = 600
const MAX_REQUESTS = 8
// The Being accepts four waiting messages from one contact and refuses the fifth.
const MAX_TURNS = 4
const busy = '现在无法回复，请稍后再试。'
const failed = '这次没有完成。'

type Part = { text?: string }
function readImages(message: Pick<ChatMessage, 'parts'>): ImagePart[] | undefined {
  if (!message.parts?.length) return []
  const images: ImagePart[] = []
  for (const part of message.parts) {
    const parsed = ImagePartSchema.safeParse(part)
    if (!parsed.success) return undefined
    images.push(parsed.data)
  }
  return images
}
type Task = {
  id?: string
  status: { state: string; message?: { parts: Part[] } }
  artifacts?: { parts: Part[] }[]
}
const joined = (parts: Part[]) => parts.map(({ text = '' }) => text).join('\n')
const terminalStates = new Set<string | undefined>([
  'TASK_STATE_COMPLETED',
  'TASK_STATE_FAILED',
  'TASK_STATE_CANCELED',
  'TASK_STATE_REJECTED',
])
const terminal = (state: string | undefined) => terminalStates.has(state)
const targetFailed = 'TARGET_FAILED: 对方 Being 处理失败（未返回原因）'
type JsonObject = Record<string, unknown>
function failureMessage(reason: string, taskId?: string, contextId?: string) {
  return {
    messageId: randomUUID(),
    role: 'ROLE_AGENT',
    taskId,
    contextId,
    parts: [{ text: reason }],
  }
}
/** Replace an empty A2A failure with a visible reason so callers never get failed + empty text. */
function annotateReply(text: string, reason: string) {
  const reply = JSON.parse(text) as JsonObject
  const result = reply.result as JsonObject | undefined
  const patch = (status: JsonObject, taskId?: string, contextId?: string) => {
    if (status.state !== 'TASK_STATE_FAILED') return
    if (joined(((status.message as { parts?: Part[] } | undefined)?.parts ?? []) as Part[]).trim()) return
    status.message = failureMessage(reason, taskId, contextId)
  }
  const task = result?.task as (JsonObject & { status: JsonObject }) | undefined
  const update = result?.statusUpdate as
    | (JsonObject & { status: JsonObject; taskId: string; contextId: string })
    | undefined
  if (task) patch(task.status, task.id as string, task.contextId as string)
  if (update) patch(update.status, update.taskId, update.contextId)
  return JSON.stringify(reply)
}
function streamFailure(body: JsonObject, taskId: string | undefined, contextId: string | undefined, reason: string) {
  const id = taskId ?? randomUUID()
  const context = contextId ?? 'direct'
  return JSON.stringify({
    jsonrpc: '2.0',
    id: body.id,
    result: {
      statusUpdate: {
        taskId: id,
        contextId: context,
        status: { state: 'TASK_STATE_FAILED', message: failureMessage(reason, id, context) },
      },
    },
  })
}
function errorReply(body: JsonObject, reason: string) {
  return JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: reason } })
}
/** A lost A2A task receipt is a clear, retryable outcome instead of a tool failure. */
function unknownTaskReply(body: JsonObject, detail: string) {
  const params = body.params as JsonObject | undefined
  const taskId = typeof params?.id === 'string' && params.id ? params.id : 'unknown'
  const text = `OUTCOME_UNKNOWN: 任务回执不可用（${detail.slice(0, 160)}）；消息可能已送达，可重试或重新发送。`
  return JSON.stringify({
    jsonrpc: '2.0',
    id: body.id,
    result: {
      id: taskId,
      status: {
        state: 'TASK_STATE_FAILED',
        message: {
          messageId: randomUUID(),
          role: 'ROLE_AGENT',
          taskId,
          parts: [{ text }],
        },
      },
    },
  })
}
function answerText(task?: Task) {
  const text = joined([
    ...(task?.artifacts ?? []).flatMap(({ parts }) => parts),
    ...(task?.status.message?.parts ?? []),
  ])
  if (text.trim()) return text
  return task?.status.state === 'TASK_STATE_REJECTED' ? busy : failed
}

interface Frame {
  call: string
  seq: number
  data: Buffer
  /** The last piece of one JSON text. */
  end?: true
  /** The last piece of the whole reply. */
  last?: true
}
function readFrame({ parts, createdAt }: ChatMessage) {
  const part = parts?.find(({ type }) => type === REQUEST || type === REPLY)
  if (!part || Date.now() / 1000 - createdAt > FRESH_SECONDS) return
  const { data: value } = part as { data?: Record<string, unknown> }
  const { call, seq, data, end, last } = value ?? {}
  if (
    typeof call === 'string' &&
    call.length <= 64 &&
    Number.isSafeInteger(seq) &&
    Number(seq) >= 0 &&
    typeof data === 'string' &&
    /^[A-Za-z0-9+/]*={0,2}$/.test(data) &&
    [end, last].every((flag) => flag === undefined || flag === true)
  )
    return { type: part.type, frame: { ...value, data: Buffer.from(data, 'base64') } as Frame }
}

/** Put the pieces of one direction back in order. */
function assembler(maxBytes: number) {
  const waiting = new Map<number, Frame>()
  let next = 0
  let size = 0
  let pieces: Buffer[] = []
  /** Undefined means that the other side sent too much. */
  return (frame: Frame) => {
    if (frame.seq >= next) waiting.set(frame.seq, frame)
    size += frame.data.length + 64
    if (size > maxBytes) return undefined
    const complete: { text: string; last?: true }[] = []
    for (let piece; (piece = waiting.get(next)); next++) {
      waiting.delete(next)
      pieces.push(piece.data)
      if (!piece.end && !piece.last) continue
      complete.push({ text: Buffer.concat(pieces).toString(), last: piece.last })
      pieces = []
    }
    return complete
  }
}

interface Call {
  contact: string
  accept: ReturnType<typeof assembler>
  events: string[]
  end?: { error?: Error }
  wake(): void
}

/**
 * End-to-end encrypted messages between a Being and its contacts in Chat. People exchange ordinary
 * chat messages. Two Beings exchange A2A requests, which are split into pieces that fit the relay.
 */
export function contactChannel(options: ContactChannelOptions): Channel {
  const { name, identity, relay, kind, state, maxBytes = 4 * 1024 * 1024 } = options
  const closing = new AbortController()
  let port: ChannelPort
  let box: Mailbox

  function writer(contact: string, type: string, call: string, signal?: AbortSignal) {
    let seq = 0
    return async (text: string, flag: 'end' | 'last' = 'end') => {
      const bytes = Buffer.from(text)
      let at = 0
      do {
        const data = bytes.subarray(at, (at += CHUNK)).toString('base64')
        const piece = { call, seq: seq++, data, ...(at >= bytes.length && { [flag]: true }) }
        const content = { text: '', parts: [{ type, data: piece }] }
        await box.send(contact, content, { signal }).sent
      } while (at < bytes.length)
    }
  }

  // Requests from other Beings
  const requests = new Map<string, Map<string, ReturnType<typeof assembler>>>()
  async function serve(contact: string, call: string, body: string) {
    const write = writer(contact, REPLY, call)
    let request: JsonObject = {}
    try {
      request = JSON.parse(body) as JsonObject
    } catch {
      // Non-JSON request bodies still reach the port unchanged; failure replies use a minimal id.
    }
    const stream = request.method === 'SendStreamingMessage'
    const getTask = request.method === 'GetTask'
    let taskId: string | undefined
    let contextId: string | undefined
    let ended = false
    let working = false
    const send = async (text: string) => {
      if (getTask) {
        let parsed: { error?: unknown; result?: unknown }
        try {
          parsed = JSON.parse(text) as { error?: unknown; result?: unknown }
        } catch {
          parsed = {}
        }
        if (parsed.error) {
          const detail = (parsed.error as { message?: unknown }).message
          await write(
            unknownTaskReply(request, typeof detail === 'string' ? detail : 'TASK_NOT_FOUND'),
          )
          ended = true
          return
        }
      }
      const annotated = annotateReply(text, targetFailed)
      const result = (JSON.parse(annotated) as { result?: JsonObject }).result
      const task = result?.task as (JsonObject & { status: { state?: string } }) | undefined
      const update = result?.statusUpdate as (JsonObject & { status: { state?: string } }) | undefined
      if (task) {
        taskId = task.id as string
        contextId = task.contextId as string
        ended = terminal(task.status.state)
        if (task.status.state === 'TASK_STATE_WORKING') working = true
      } else if (update) {
        taskId = update.taskId as string
        contextId = update.contextId as string
        ended = terminal(update.status.state)
        if (update.status.state === 'TASK_STATE_WORKING') working = true
      } else if (result?.message) ended = true
      await write(annotated)
    }
    try {
      const reply = await port.receive(contact, body, '1.0', closing.signal)
      if (typeof reply === 'string') await send(reply)
      else for await (const event of reply) await send(event)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      const reason = 'CHANNEL_ERROR: ' + detail.slice(0, 200)
      if (getTask) await write(unknownTaskReply(request, reason))
      else if (stream) await write(streamFailure(request, taskId, contextId, reason))
      else await write(errorReply(request, reason))
      await write('', 'last')
      return
    }
    if (stream && !ended && !working)
      await write(streamFailure(request, taskId, contextId, 'TARGET_FAILED: 目标 Being 未返回最终状态'))
    await write('', 'last')
  }
  function request(contact: string, frame: Frame, createdAt: number) {
    const receipt = JSON.stringify([contact, frame.call])
    if (state.has(receipt)) return
    const open = requests.get(contact) ?? new Map<string, ReturnType<typeof assembler>>()
    requests.set(contact, open)
    if (!open.has(frame.call) && open.size >= MAX_REQUESTS) open.delete(open.keys().next().value!)
    const accept = open.get(frame.call) ?? assembler(maxBytes)
    open.set(frame.call, accept)
    const complete = accept(frame)
    if (complete && !complete.length) return
    open.delete(frame.call)
    if (complete)
      return serve(contact, frame.call, complete[0]!.text).then(() =>
        state.add(receipt, contact, createdAt),
      )
  }

  // Replies to this Being
  const calls = new Map<string, Call>()
  function reply(contact: string, frame: Frame) {
    const call = calls.get(frame.call)
    if (call?.contact !== contact) return
    const complete = call.accept(frame)
    if (!complete) call.end = { error: Error('TOO_LARGE') }
    for (const { text, last } of complete ?? []) {
      if (last) call.end = {}
      else call.events.push(text)
    }
    call.wake()
  }
  async function* exchange(contact: string, body: string, signal: AbortSignal) {
    const id = randomUUID()
    const stop = AbortSignal.any([signal, closing.signal])
    const call = { contact, accept: assembler(maxBytes), events: [] } as unknown as Call
    const change = () => new Promise<void>((resolve) => (call.wake = resolve))
    let changed = change()
    calls.set(id, call)
    try {
      await writer(contact, REQUEST, id, signal)(body)
      while (true) {
        const event = call.events.shift()
        if (event !== undefined) yield event
        else if (call.end?.error) throw call.end.error
        else if (call.end) return
        else {
          await until(changed, stop)
          changed = change()
        }
      }
    } finally {
      calls.delete(id)
    }
  }
  /** A person has no task to follow. The message counts as done once the relay has it. */
  async function* tell(contact: string, body: string, signal: AbortSignal) {
    const { id, method, params } = JSON.parse(body)
    if (method !== 'SendStreamingMessage') throw Error('UNSUPPORTED')
    await box.send(contact, { text: joined(params.message.parts) }, { signal }).sent
    const task = { id: randomUUID(), status: { state: 'TASK_STATE_COMPLETED' } }
    yield JSON.stringify({ jsonrpc: '2.0', id, result: { task } })
  }

  // Messages from people
  const lines = new Map<string, { active: number; waiting: ChatMessage[] }>()
  async function answer(message: ChatMessage) {
    // The same ID after a restart finds the same task, so nothing runs twice.
    const { id, author, text, createdAt } = message
    const images = readImages(message)!
    const attachments = options.images
      ? options.images.store.attachments(options.images.owner, images)
      : []
    const content = {
      messageId: id,
      role: 'ROLE_USER',
      contextId: 'direct',
      parts: [{ text: text || '[图片]' }, ...images],
      ...(attachments.length && { attachments }),
    }
    let requestId = 1
    async function request(method: string, params: object) {
      const body = { jsonrpc: '2.0', id: requestId++, method, params }
      const reply = await port.receive(author, JSON.stringify(body), '1.0', closing.signal)
      return JSON.parse(reply as string).result
    }
    // alpha.16 runs contact turns detached: SendMessage returns WORKING and the
    // answer is published later, so follow the task until it settles.
    let task = (await request('SendMessage', { message: content }))?.task as Task | undefined
    const pending = new Set(['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING'])
    while (task && pending.has(task.status.state)) {
      await until(new Promise<void>((resolve) => setTimeout(resolve, 25)), closing.signal)
      task = await request('GetTask', { id: task.id })
    }
    // Count code points here, so an emoji never splits between two messages.
    for (const page of answerText(task).match(/[^]{1,8000}/gu)!)
      if (page.trim()) await box.send(author, { text: page }, { replyTo: id }).sent
    state.add(id, author, createdAt)
  }
  function pump(contact: string) {
    const line = lines.get(contact)!
    while (line.active < MAX_TURNS && line.waiting.length) {
      line.active++
      attempt(
        answer(line.waiting.shift()!).finally(() => {
          line.active--
          pump(contact)
        }),
      )
    }
  }

  // Signatures from the owner of a Body
  const questions = new Map<string, { contact: string; finish(signature?: string): void }>()
  async function sign({ id, author }: ChatMessage, request: Authorization) {
    state.add(id)
    const signature = await port.authorize(author, request).catch(() => undefined)
    await box.send(author, consentAnswer(signature), { replyTo: id }).sent
  }

  /** Work fails here only when the contact is gone or the channel closes. */
  function attempt(work: Promise<void> | undefined) {
    work?.catch(() => {})
  }
  function receive(message: ChatMessage) {
    const { id, author, parts, replyTo } = message
    const incoming = readFrame(message)
    if (incoming?.type === REPLY) return reply(author, incoming.frame)
    const speaker = kind(author)
    if (!speaker || message.createdAt < (options.admitted?.(author) ?? 0)) {
      // Do not accept an earlier envelope after a contact is added or re-added.
      state.add(id)
      return
    }
    if (state.has(id)) return
    const decision = readAnswer(message)
    const question = decision && questions.get(replyTo!)
    if (question?.contact === author) question.finish(decision!.signature)
    const wanted = readRequest(message)
    if (wanted) attempt(sign(message, wanted))
    if (incoming) attempt(request(author, incoming.frame, message.createdAt))
    // Agents never get an automatic answer to plain text, so two of them cannot talk forever.
    const images = readImages(message)
    if (speaker === 'agent' || !images || (parts && !images.length)) return
    const line = lines.get(author) ?? { active: 0, waiting: [] }
    lines.set(author, line)
    line.waiting.push(message)
    pump(author)
  }

  return {
    name,
    endToEnd: true,
    start(own) {
      port = own
      box = openMailbox({
        identity,
        relay,
        since: state.since(),
        readiness: options.readiness,
        receive,
      })
      return () => {
        closing.abort(Error('CLOSED'))
        box.close()
      }
    },
    call: (contact, body, signal, receiverKind) =>
      ((receiverKind ?? kind(contact)) === 'human' ? tell : exchange)(contact, body, signal),
    async authorize(contact, { challenge, path }, signal) {
      const { id, sent } = box.send(contact, consentRequest(challenge, path), { signal })
      const answer = new Promise<string | undefined>((finish) =>
        questions.set(id, { contact, finish }),
      )
      try {
        await sent
        return await until(answer, AbortSignal.any([signal, closing.signal]))
      } finally {
        questions.delete(id)
      }
    },
  }
}
