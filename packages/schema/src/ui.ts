import { z } from 'zod'

export const UI_MAX_DEPTH = 8
export const UI_MAX_NODES = 200

export const ToneSchema = z.enum(['neutral', 'info', 'success', 'warning', 'danger'])
export type Tone = z.infer<typeof ToneSchema>

export type UiNode =
  | { type: 'text'; text: string; tone?: Tone }
  | { type: 'markdown'; text: string }
  | { type: 'badge'; text: string; tone?: Tone }
  | { type: 'progress'; value: number; label?: string }
  | { type: 'button'; label: string; action: string }
  | { type: 'row'; children: UiNode[] }
  | { type: 'column'; children: UiNode[] }

const shortText = z.string().max(2000)

export const UiNodeSchema: z.ZodType<UiNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: shortText, tone: ToneSchema.optional() }),
    z.object({ type: z.literal('markdown'), text: z.string().max(8000) }),
    z.object({ type: z.literal('badge'), text: z.string().max(64), tone: ToneSchema.optional() }),
    z.object({ type: z.literal('progress'), value: z.number().min(0).max(1), label: z.string().max(200).optional() }),
    z.object({ type: z.literal('button'), label: z.string().max(64), action: z.string().regex(/^[a-z0-9_.:-]{1,64}$/) }),
    z.object({ type: z.literal('row'), children: z.array(UiNodeSchema).max(32) }),
    z.object({ type: z.literal('column'), children: z.array(UiNodeSchema).max(32) }),
  ]),
)

function measure(node: UiNode, depth: number): { depth: number; nodes: number } {
  if (node.type !== 'row' && node.type !== 'column') return { depth, nodes: 1 }
  let maxDepth = depth
  let nodes = 1
  for (const child of node.children) {
    const m = measure(child, depth + 1)
    maxDepth = Math.max(maxDepth, m.depth)
    nodes += m.nodes
  }
  return { depth: maxDepth, nodes }
}

/** Validates shape plus global limits (depth / node count) that a schema cannot express. */
export function parseUi(input: unknown): { ok: true; ui: UiNode } | { ok: false; error: string } {
  const parsed = UiNodeSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: parsed.error.message }
  const { depth, nodes } = measure(parsed.data, 1)
  if (depth > UI_MAX_DEPTH) return { ok: false, error: `ui too deep (${depth} > ${UI_MAX_DEPTH})` }
  if (nodes > UI_MAX_NODES) return { ok: false, error: `ui too large (${nodes} > ${UI_MAX_NODES})` }
  return { ok: true, ui: parsed.data }
}
