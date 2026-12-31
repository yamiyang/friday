import { z } from 'zod'
import { ToneSchema, UI_MAX_DEPTH, type Tone } from './ui'

/** Places in Chat where a card can appear. Chat decides their size. Cards for the same
 *  `panel` page share a name. */
export const SLOTS = ['name.right', 'composer.top', 'panel'] as const
export type Slot = (typeof SLOTS)[number]
export const MAX_CARDS = 16
/** For a board that travels over the relay. */
export const MAX_BOARD_LENGTH = 16_000
/** For a board that stays on this computer. */
export const MAX_LOCAL_BOARD_LENGTH = 64_000
const MAX_STEPS = 400
const MAX_ITEMS = 64

type When = { when?: string }
type Amount = number | string
/** A card's view. Strings can hold `{{public.path}}` or `{{session.path}}`. It never holds code. */
export type Template = When &
  (
    | { type: 'text'; text: string; tone?: string; strong?: boolean }
    | { type: 'badge'; text: string; tone?: string }
    | { type: 'markdown'; text: string }
    | { type: 'progress'; value: Amount; label?: string }
    | { type: 'metric'; label: string; text: string; value?: Amount }
    | { type: 'gauge'; label: string; text: string; value: Amount }
    | { type: 'mark'; label: string; tone?: string }
    | { type: 'row' | 'column' | 'box'; children: Template[] }
    | { type: 'grid'; columns?: number; children: Template[] }
    | { type: 'fold'; title: string; children: Template[] }
    | { type: 'each'; of: string; ui: Template }
  )
/** An `id` marks a card that a plugin supplies. */
export type Card = When & { id?: string; name?: string; slot: Slot; ui: Template }
export type Data = Record<string, unknown>
/** A person or agent has one public board, and an unrelated one for each conversation. */
export type Board = { data: Data; cards: Card[] }
/** What a card shows, with every value filled in. */
export type CardView =
  | { type: 'text'; text: string; tone?: Tone; strong?: boolean }
  | { type: 'badge'; text: string; tone?: Tone }
  | { type: 'markdown'; text: string }
  | { type: 'progress'; value: number; label?: string }
  | { type: 'metric'; label: string; text: string; value?: number }
  | { type: 'gauge'; label: string; text: string; value: number }
  | { type: 'mark'; label: string; tone?: Tone }
  | { type: 'row' | 'column' | 'box'; children: CardView[] }
  | { type: 'grid'; columns: number; children: CardView[] }
  | { type: 'fold'; title: string; children: CardView[] }
export type Boards = { public: Data; session: Data }
export const emptyBoard = (): Board => ({ data: {}, cards: [] })

const name = '[A-Za-z_][\\w-]*'
const path = `(?:public|session|item)(?:\\.(?:${name}|\\d+))*`
const hole = `\\{\\{ *(${path}) *(?:\\| *(percent|time|count) *)?\\}\\}`
const PATH = new RegExp(`^${path}$`)
const WHEN = new RegExp(`^(!?)(${path})(?: *(==|!=) *(.{0,100}))?$`)
const HOLE = new RegExp(hole, 'g')

const text = z.string().max(2000)
const amount = z.union([z.number(), text])
const tone = z
  .union([
    ToneSchema,
    z
      .string()
      .max(200)
      .regex(new RegExp(`^${hole}$`)),
  ])
  .optional()
const when = z.string().max(200).regex(WHEN).optional()
const TemplateSchema: z.ZodType<Template> = z.lazy(() => {
  const children = z.array(TemplateSchema).max(32)
  return z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('text'), when, text, tone, strong: z.boolean().optional() }),
    z.strictObject({ type: z.literal('badge'), when, text, tone }),
    z.strictObject({ type: z.literal('markdown'), when, text }),
    z.strictObject({
      type: z.literal('progress'),
      when,
      value: amount,
      label: text.optional(),
    }),
    z.strictObject({
      type: z.literal('metric'),
      when,
      label: text,
      text,
      value: amount.optional(),
    }),
    z.strictObject({ type: z.literal('gauge'), when, label: text, text, value: amount }),
    z.strictObject({ type: z.literal('mark'), when, label: text, tone }),
    z.strictObject({ type: z.enum(['row', 'column', 'box']), when, children }),
    z.strictObject({
      type: z.literal('grid'),
      when,
      columns: z.int().min(1).max(4).optional(),
      children,
    }),
    z.strictObject({ type: z.literal('fold'), when, title: text, children }),
    z.strictObject({
      type: z.literal('each'),
      when,
      of: z.string().regex(PATH),
      ui: TemplateSchema,
    }),
  ])
})
const CardSchema = z.strictObject({
  id: z.string().max(40).optional(),
  name: z.string().max(40).optional(),
  slot: z.enum(SLOTS),
  when,
  ui: TemplateSchema,
})
const BoardSchema = z.strictObject({
  data: z.record(z.string(), z.unknown()),
  cards: z.array(CardSchema).max(MAX_CARDS),
})

/** Boards come from other people, so check every one before use. */
export function parseBoard(input: unknown, limit = MAX_BOARD_LENGTH): Board | undefined {
  const parsed = BoardSchema.safeParse(input)
  return parsed.success && JSON.stringify(parsed.data).length <= limit ? parsed.data : undefined
}

type Scope = Boards & { item?: unknown }
function read(scope: Scope, path: string): unknown {
  let value: unknown = scope
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
    value = (value as Data)[key]
  }
  return value
}
const plain = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : ''
const stamp = (value: number) =>
  new Date(value).toLocaleString('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
function format(value: unknown, filter?: string) {
  if (filter === 'count') return Array.isArray(value) ? String(value.length) : ''
  if (typeof value !== 'number' || !filter) return plain(value)
  return filter === 'percent' ? Math.round(value * 100) + '%' : stamp(value)
}
const fill = (source: string, scope: Scope) =>
  source.replace(HOLE, (_, path: string, filter?: string) => format(read(scope, path), filter))

function holds(when: string | undefined, scope: Scope) {
  if (!when) return true
  const [, not, path, operator, literal] = WHEN.exec(when)!
  const value = read(scope, path!)
  const yes = operator
    ? (plain(value) === literal!.trim()) === (operator === '==')
    : Array.isArray(value)
      ? value.length > 0
      : !!value
  return yes !== !!not
}

/** Turn a card into a plain view. Parts without content disappear, so a blank template shows nothing. */
export function renderCard(card: Card, boards: Boards): CardView | undefined {
  let steps = 0
  function share(value: Amount, scope: Scope) {
    const filled = typeof value === 'number' ? value : fill(value, scope)
    const number = filled === '' ? NaN : Number(filled)
    return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : undefined
  }
  function toned(source: string | undefined, scope: Scope) {
    const tone = source && ToneSchema.safeParse(fill(source, scope))
    return tone && tone.success ? { tone: tone.data } : {}
  }
  function expand(node: Template, scope: Scope, depth: number): CardView[] {
    if (++steps > MAX_STEPS || depth > UI_MAX_DEPTH || !holds(node.when, scope)) return []
    const line = (source: string, limit = 200) => fill(source, scope).slice(0, limit)
    switch (node.type) {
      case 'each': {
        const list = read(scope, node.of)
        if (!Array.isArray(list)) return []
        return list
          .slice(0, MAX_ITEMS)
          .flatMap((item) => expand(node.ui, { ...scope, item }, depth))
      }
      case 'row':
      case 'column':
      case 'box':
      case 'grid':
      case 'fold': {
        const children = node.children.flatMap((child) => expand(child, scope, depth + 1))
        if (!children.length) return []
        if (node.type === 'grid') return [{ type: 'grid', columns: node.columns ?? 2, children }]
        if (node.type === 'fold') return [{ type: 'fold', title: line(node.title), children }]
        return [{ type: node.type, children }]
      }
      case 'progress': {
        const value = share(node.value, scope)
        const label = node.label && line(node.label)
        return value === undefined ? [] : [{ type: 'progress', value, ...(label && { label }) }]
      }
      case 'metric': {
        const text = line(node.text)
        const value = node.value === undefined ? undefined : share(node.value, scope)
        if (!text.trim()) return []
        return [
          { type: 'metric', label: line(node.label), text, ...(value !== undefined && { value }) },
        ]
      }
      case 'gauge': {
        const value = share(node.value, scope)
        if (value === undefined) return []
        return [{ type: 'gauge', label: line(node.label), text: line(node.text), value }]
      }
      case 'mark':
        return [{ type: 'mark', label: line(node.label), ...toned(node.tone, scope) }]
      default: {
        const text = line(node.text, node.type === 'badge' ? 64 : 2000)
        if (!text.trim()) return []
        if (node.type === 'markdown') return [{ type: 'markdown', text }]
        const tone = toned(node.tone, scope)
        if (node.type === 'badge') return [{ type: 'badge', text, ...tone }]
        return [{ type: 'text', text, ...tone, ...(node.strong && { strong: true }) }]
      }
    }
  }
  if (!holds(card.when, boards)) return
  const nodes = expand(card.ui, boards, 1)
  // A view that was cut short would mislead, so show none.
  if (!nodes.length || steps > MAX_STEPS) return
  return nodes.length === 1 ? nodes[0]! : { type: 'column', children: nodes }
}

/** Add an empty value for everything the cards read from one board. Existing values stay. */
export function fillData(data: Data, cards: readonly Card[], scope: 'public' | 'session'): Data {
  const next = structuredClone(data)
  function put(root: Data, path: string, blank: unknown) {
    const keys = path.split('.').slice(1)
    const last = keys.pop()
    // Numbers point into a list the owner writes.
    if (!last || [...keys, last].some((key) => /^\d/.test(key))) return
    let target = root
    for (const key of keys) {
      if (!Object.hasOwn(target, key)) target[key] = {}
      const inner = target[key]
      if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return
      target = inner as Data
    }
    if (!Object.hasOwn(target, last)) target[last] = blank
  }
  /** `item` collects the fields read inside a list. */
  function visit(node: Template, item: { fields: Data; whole: boolean }) {
    const add = (path: string, blank: unknown) => {
      if (path === 'item') item.whole = true
      else if (path.startsWith('item.')) put(item.fields, path, blank)
      else if (path.startsWith(scope + '.')) put(next, path, blank)
    }
    const holes = (source: string, blank: unknown) => {
      for (const [, path, filter] of source.matchAll(HOLE))
        add(path!, filter === 'count' ? [] : blank)
    }
    // A number shown twice, as a bar and as text, starts at zero.
    if ('value' in node && typeof node.value === 'string') holes(node.value, 0)
    for (const key of ['label', 'text', 'title', 'tone'] as const) {
      const source = (node as Data)[key]
      if (typeof source === 'string') holes(source, '')
    }
    if ('children' in node) for (const child of node.children) visit(child, item)
    if (node.type === 'each') {
      const inner = { fields: {}, whole: false }
      visit(node.ui, inner)
      add(node.of, [inner.whole ? '' : inner.fields])
    }
    condition(node.when, add)
  }
  function condition(when: string | undefined, add: (path: string, blank: unknown) => void) {
    if (!when) return
    const [, , path, operator] = WHEN.exec(when)!
    add(path!, operator ? '' : false)
  }
  for (const card of cards) {
    visit(card.ui, { fields: {}, whole: false })
    condition(card.when, (path, blank) => {
      if (path.startsWith(scope + '.')) put(next, path, blank)
    })
  }
  return next
}
