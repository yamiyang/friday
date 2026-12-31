import type { Card } from '@friday/schema'
import type { Scope } from '../../host/types'

export default (scope: Scope): Card => ({
  name: '状态',
  slot: 'name.right',
  ui: { type: 'badge', text: `{{${scope}.status}}`, tone: 'info' },
})
