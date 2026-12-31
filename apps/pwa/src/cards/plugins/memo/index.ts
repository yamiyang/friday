import type { Card, Template } from '@friday/schema'
import type { Scope } from '../../host/types'

export default (scope: Scope): Card => ({
  name: '备忘录',
  slot: 'composer.top',
  ui: list(scope + '.memo', '备忘录'),
})

function list(path: string, title: string): Template {
  return {
    type: 'column',
    // The first entry decides whether the title is worth showing.
    when: path + '.0',
    children: [
      { type: 'text', text: title, tone: 'neutral' },
      { type: 'each', of: path, ui: { type: 'text', text: '· {{item}}', when: 'item' } },
    ],
  }
}
