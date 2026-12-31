import { Column, Row } from 'motmot'
import { z } from 'zod'
import type { MessagePlugin } from '../../host/message'
import { Card, Txt } from '../../../components/ui'

const projection = z.object({
  status: z.string(),
  execution: z.object({
    turnId: z.string(),
    messageId: z.string(),
    calls: z.int(),
    detail: z.string().max(2000),
    truncated: z.boolean(),
    recent: z.array(z.object({ id: z.string(), name: z.string(), status: z.string() })).max(5),
  }),
})
export default {
  id: 'execution-live',
  name: '实时执行卡片',
  slot: 'message.active',
  render({ senderId, agent, data, turnId, messageId }) {
    if (senderId !== agent) return null
    const state = projection.safeParse(data.being)
    if (!state.success) return null
    const { execution: live, status } = state.data
    if (live.turnId !== turnId || live.messageId !== messageId) return null
    return (
      <Card key="execution-live" padding={10}>
        <Column gap={6}>
          <Row justifyContent="space-between">
            <Txt fontWeight={600}>{status}</Txt>
            <Txt muted fontSize={12}>
              工具调用 {live.calls} 次
            </Txt>
          </Row>
          {live.recent.map((call) => (
            <Row key={call.id} gap={10}>
              <Txt flex={1} fontSize={12}>
                {call.name}
              </Txt>
              <Txt muted fontSize={12}>
                {call.status}
              </Txt>
            </Row>
          ))}
          {live.detail && (
            <Txt muted selectable fontSize={13}>
              {live.truncated ? '…' : ''}
              {live.detail}
            </Txt>
          )}
        </Column>
      </Card>
    )
  },
} satisfies MessagePlugin
