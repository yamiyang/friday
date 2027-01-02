import { Column, component } from '@kinyo/ui'
import { z } from 'zod'
import type { TracePage } from '@friday/schema'
import type { MessagePlugin, MessageContext } from '../../host/message'
import { Dialog } from '../../../components/Dialog'
import { Button, Disclosure, TextTap, Txt } from '../../../components/ui'
import { postPersonal } from '../../../personal'
import { clock } from '../../../lib/format'
import { palette } from '../../../theme'

const schema = z.object({
  items: z.array(
    z.object({
      seq: z.int(),
      at: z.int(),
      run: z.int(),
      title: z.string(),
      detail: z.string().optional(),
      failed: z.literal(true).optional(),
    }),
  ),
  next: z.int().optional(),
  incomplete: z.literal(true).optional(),
})
const History = component<{ context: MessageContext }>(({ signal, onMount }) => {
  const page = signal<TracePage | undefined>(undefined)
  const loading = signal(false),
    error = signal(false)
  const control = new AbortController()
  let context: MessageContext
  async function load(after: number) {
    loading.value = true
    error.value = false
    try {
      const { agent, sessionId: session, turnId } = context
      const res = await postPersonal(
        'trace',
        { agent, session, turnId, after },
        AbortSignal.any([control.signal, AbortSignal.timeout(12000)]),
      )
      if (!res.ok) throw Error()
      page.value = schema.parse(await res.json())
    } catch {
      error.value = true
    } finally {
      loading.value = false
    }
  }
  onMount(() => {
    void load(0)
    return () => control.abort()
  })
  return (props) => {
    context = props.context
    const data = page.value
    return (
      <Dialog title="执行过程" wide onClose={() => context.show()}>
        {data?.incomplete && (
          <Txt key="incomplete" muted>
            部分记录未保存或已截断。
          </Txt>
        )}
        {data?.items.map((item) => (
          <Column key={item.seq} className="gap-1">
            <Txt muted fontSize="xs">
              {clock(item.at)} · 第 {item.run} 次执行
            </Txt>
            {item.detail ? (
              <Disclosure title={item.title} status={item.failed ? '失败' : undefined}>
                <Column className="gap-1">
                  {item.detail.match(/[\s\S]{1,1600}/gu)!.map((piece, index) => (
                    <Txt key={index} selectable mono fontSize="xs">
                      {piece}
                    </Txt>
                  ))}
                </Column>
              </Disclosure>
            ) : (
              <Txt key="plain">{item.title}</Txt>
            )}
          </Column>
        ))}
        {loading.value ? (
          <Txt key="loading" muted>
            正在读取执行过程…
          </Txt>
        ) : error.value ? (
          <Column key="error" className="gap-1.5">
            <Txt muted>执行记录暂不可用或已过期。</Txt>
            <Button small onClick={() => void load(data?.next ?? 0)}>
              重试
            </Button>
          </Column>
        ) : (
          data?.next && (
            <Button key="next" small onClick={() => void load(data.next!)}>
              下一页
            </Button>
          )
        )}
      </Dialog>
    )
  }
})
export default {
  id: 'execution-history',
  name: '历史过程入口',
  slot: 'message.header',
  render(context) {
    if (
      context.senderId !== context.agent ||
      context.status === 'running' ||
      context.status === 'waiting'
    )
      return null
    const label = '查看执行过程'
    return (
      <TextTap
        key="execution-history"
        label={label}
        color={palette.value.subtle}
        paddingLeft={4}
        paddingRight={4}
        renderLabel={(color) => (
          <Txt fontSize="xs" color={color}>
            {label}
          </Txt>
        )}
        onClick={() => context.show(<History context={context} />)}
      />
    )
  },
} satisfies MessagePlugin
