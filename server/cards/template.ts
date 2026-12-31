import type { Template } from '../../packages/schema/src/index'

export const own = (path: string, filter = '') =>
  `{{session.being.${path}${filter && ' | ' + filter}}}`
export const title = (text: string): Template => ({ type: 'text', text, strong: true })
export const note = (text: string, when?: string): Template => ({
  type: 'text',
  text,
  tone: 'neutral',
  ...(when && { when }),
})
export const metrics = (root: string, names: Record<string, string>, bars = false): Template => ({
  type: 'grid',
  children: Object.entries(names).map(([key, label]) => ({
    type: 'metric',
    label,
    text: own(`${root}.${key}`, bars ? 'percent' : ''),
    ...(bars && { value: own(`${root}.${key}`) }),
  })),
})
