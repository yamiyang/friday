import type { Card } from '../../packages/schema/src/index'
import badge from './plugins/badge'
import about from './plugins/about'
import state from './plugins/state'
import memory from './plugins/memory'
import dreams from './plugins/dreams'

export const cards: Card[] = [badge, about, state, memory, dreams]
