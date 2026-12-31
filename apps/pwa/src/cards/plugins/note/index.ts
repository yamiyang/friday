import type { Card } from '@friday/schema'
import type { Scope } from '../../host/types'

export default (scope: Scope): Card => ({
  name: '留言',
  slot: 'composer.top',
  ui: { type: 'markdown', text: `{{${scope}.message}}` },
})
