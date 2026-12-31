import { z } from 'zod'
import { parseUi, ToneSchema, type Tone, type UiNode } from './ui'

/** Places in Chat where a card can appear. Chat decides their size. */
export const SLOTS = ['name.right', 'composer.top'] as const
export type Slot = (typeof SLOTS)[number]
export const MAX_CARDS = 8
export const MAX_BOARD_LENGTH = 16_000
const MAX_STEPS = 400

type When = { when?: string }
/** A card's view. Strings can hold `{{public.path}}` or `{{session.path}}`. It never holds code. */
export type Template = When &
  (
    | { type: 'text' | 'badge'; text: string; tone?: Tone }
    | { type: 'markdown'; text: string }
    | { type: 'progress'; value: number | string; label?: string }
    | { type: 'row' | 'column'; children: Template[] }
    | { type: 'each'; of: string; ui: Template }
  )
export type Card = When & { name?: string; slot: Slot; ui: Template }
export type Data = Record<string, unknown>
/** A person or agent has one public board, and an unrelated one for each conversation. */
export type Board = { data: Data; cards: Card[] }
/** What a card shows. Unlike other views it never contains a button. */
export type CardView =
  | Exclude<UiNode, { type: 'button' | 'row' | 'column' }>
  | { type: 'row' | 'column'; children: CardView[] }
export type Boards = { public: Data; session: Data }
export const emptyBoard = (): Board => ({ data: {}, cards: [] })

const name = '[A-Za-z_][\\w-]*'
const path = `(?:public|session|item)(?:\\.(?:${name}|\\d+))*`
const PATH = new RegExp(`^${path}$`)
const WHEN = new RegExp(`^(!?)(${path})(?: *(==|!=) *(.{0,100}))?$`)
const HOLE = new RegExp(`\\{\\{ *(${path}) *(\\| *percent *)?\\}\\}`, 'g')

const text = z.string().max(2000)
const when = z.string().max(200).regex(WHEN).optional()
const TemplateSchema: z.ZodType<Template> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.strictObject({ type: z.enum(['text', 'badge']), when, text, tone: ToneSchema.optional() }),
    z.strictObject({ type: z.literal('markdown'), when, text }),
    z.strictObject({
      type: z.literal('progress'),
      when,
      value: z.union([z.number(), text]),
      label: text.optional(),
    }),
    z.strictObject({
      type: z.enum(['row', 'column']),
      when,
      children: z.array(TemplateSchema).max(32),
    }),
    z.strictObject({
      type: z.literal('each'),
      when,
      of: z.string().regex(PATH),
      ui: TemplateSchema,
    }),
  ]),
)
const CardSchema = z.strictObject({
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
export function parseBoard(input: unknown): Board | undefined {
  const parsed = BoardSchema.safeParse(input)
  return parsed.success && JSON.stringify(parsed.data).length <= MAX_BOARD_LENGTH
    ? parsed.data
    : undefined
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
const fill = (source: string, scope: Scope) =>
  source.replace(HOLE, (_, path: string, percent?: string) => {
    const value = read(scope, path)
    return percent && typeof value === 'number' ? Math.round(value * 100) + '%' : plain(value)
  })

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
  function expand(node: Template, scope: Scope): CardView[] {
    if (++steps > MAX_STEPS || !holds(node.when, scope)) return []
    switch (node.type) {
      case 'each': {
        const list = read(scope, node.of)
        if (!Array.isArray(list)) return []
        return list.slice(0, 32).flatMap((item) => expand(node.ui, { ...scope, item }))
      }
      case 'row':
      case 'column': {
        const children = node.children.flatMap((child) => expand(child, scope)).slice(0, 32)
        return children.length ? [{ type: node.type, children }] : []
      }
      case 'progress': {
        const value = typeof node.value === 'number' ? node.value : fill(node.value, scope)
        const share = value === '' ? NaN : Number(value)
        if (!Number.isFinite(share)) return []
        const label = node.label && fill(node.label, scope).slice(0, 200)
        return [
          { type: 'progress', value: Math.max(0, Math.min(1, share)), ...(label && { label }) },
        ]
      }
      default: {
        const text = fill(node.text, scope).slice(0, node.type === 'badge' ? 64 : 2000)
        if (!text.trim()) return []
        return [
          node.type === 'markdown'
            ? { type: 'markdown', text }
            : { type: node.type, text, ...(node.tone && { tone: node.tone }) },
        ]
      }
    }
  }
  if (!holds(card.when, boards)) return
  const nodes = expand(card.ui, boards)
  if (!nodes.length) return
  const view: CardView = nodes.length === 1 ? nodes[0]! : { type: 'column', children: nodes }
  return parseUi(view).ok ? view : undefined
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
      for (const [, path] of source.matchAll(HOLE)) add(path!, blank)
    }
    if ('text' in node) holes(node.text, '')
    if (node.type === 'progress') {
      if (typeof node.value === 'string') holes(node.value, 0)
      if (node.label) holes(node.label, '')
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
