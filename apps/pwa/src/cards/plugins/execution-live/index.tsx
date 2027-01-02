import { component, Row, ScrollView } from '@kinyo/ui'
import { z } from 'zod'
import type { MessagePlugin } from '../../host/message'
import { Card, Line, Txt } from '../../../components/ui'
import { palette } from '../../../theme'
import { createFeed } from './feed'

const projection = z.object({
  execution: z.object({
    turnId: z.string(),
    messageId: z.string(),
    calls: z.int(),
    detail: z.string().max(2000),
    truncated: z.boolean(),
    recent: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          status: z.string(),
          preview: z.string().optional(),
        }),
      )
      .max(5),
  }),
})
type Snapshot = z.infer<typeof projection>['execution']

const Execution = component<{ live: Snapshot }>(({ signal, ref, onCleanup }) => {
  const scroller = ref()
  const feed = createFeed()
  const rows = signal(feed.rows.slice())
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  let pending: Snapshot | undefined
  let previous: Snapshot | undefined
  let frame = 0
  let following = true
  let moving = false
  let trimming = false
  let target = 0
  let lastFrame = 0

  function animate(now: number) {
    frame = 0
    if (pending) feed.update(pending, now)
    const changed = feed.advance(reduced ? Infinity : now) || !!pending
    pending = undefined
    // Evicting a row moves the scroll anchor; it is not a manual scroll.
    trimming = rows.value.length > 0 && rows.value[0] !== feed.rows[0]
    if (changed) rows.value = feed.rows.slice()
    const { scrollTop, scrollHeight, clientHeight } = scroller.current!.scrollMetrics()!
    const gap = scrollHeight - clientHeight - scrollTop
    if (following && gap > 0) {
      const dt = Math.max(1, Math.min(now - lastFrame, 48))
      moving = true
      target = scrollTop + (reduced || gap < 1 ? gap : gap * (1 - Math.exp(-dt / 65)))
      scroller.current!.scrollTo(target)
      moving = false
    }
    lastFrame = now
    // Measure once after the last text commit, then sleep until another snapshot arrives.
    if (changed || (following && gap >= 1)) frame = requestAnimationFrame(animate)
  }
  onCleanup(() => cancelAnimationFrame(frame))
  return ({ live }) => {
    if (live !== previous) {
      previous = pending = live
      if (!frame) {
        lastFrame = performance.now()
        frame = requestAnimationFrame(animate)
      }
    }
    return (
      <Card padding={10} paddingTop={6} gap={4} height={182} flexShrink={0}>
        <Row className="justify-between items-center shrink-0">
          <Txt fontSize="xs" fontWeight={500}>
            执行中
          </Txt>
          <Txt muted fontSize="xs">
            工具调用 {live.calls} 次
          </Txt>
        </Row>
        <ScrollView
          ref={scroller}
          className="flex-1 gap-1.5"
          semantics={{ name: '实时执行过程' }}
          maintainVisibleContentPosition
          onScroll={({ scrollTop, scrollHeight, clientHeight }) => {
            if (moving || trimming) return
            if (following && Math.abs(scrollTop - target) < 1) return
            following = scrollHeight - clientHeight - scrollTop < 4
          }}
        >
          {rows.value.map((row) =>
            'call' in row ? (
              <Row key={row.key} className="gap-2 items-center justify-between">
                <Txt fontSize="sm" fontWeight={600} maxWidth="48%">
                  {row.call.name}
                </Txt>
                {!!row.call.preview && (
                  <Line flex={1} minWidth={0} size="sm" color={palette.value.muted}>
                    {row.call.preview}
                  </Line>
                )}
                <Txt muted fontSize="xs" flexShrink={0}>
                  {row.call.status}
                </Txt>
              </Row>
            ) : (
              <Txt key={row.key} muted selectable fontSize="sm">
                {row.text}
              </Txt>
            ),
          )}
        </ScrollView>
      </Card>
    )
  }
})

export default {
  id: 'execution-live',
  name: '实时执行卡片',
  slot: 'message.active',
  render({ senderId, agent, data, turnId, messageId }) {
    if (senderId !== agent) return null
    const state = projection.safeParse(data.being)
    if (!state.success) return null
    const { execution: live } = state.data
    if (live.turnId !== turnId || live.messageId !== messageId) return null
    return <Execution key={'execution-live:' + messageId} live={live} />
  },
} satisfies MessagePlugin
