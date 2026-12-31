import type { Card } from '@friday/schema'
import type { Scope } from '../../host/types'

export default (scope: Scope): Card => ({
  name: '进度',
  slot: 'composer.top',
  when: scope + '.goal.name',
  ui: {
    type: 'progress',
    value: `{{${scope}.goal.progress}}`,
    label: `{{${scope}.goal.name}} {{${scope}.goal.progress | percent}}`,
  },
})
