import { Column, mot } from 'motmot'
import { z } from 'zod'
import type { TracePage } from '@friday/schema'
import type { MessagePlugin, MessageContext } from '../../host/message'
import { Dialog } from '../../../components/Dialog'
import { Button, Disclosure, Txt } from '../../../components/ui'
import { postPersonal } from '../../../personal'
import { clock } from '../../../lib/format'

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
const History = mot<{ context: MessageContext }>(({ signal, onMount }) => {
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
        {data?.incomplete && <Txt muted>部分记录未保存或已截断。</Txt>}
        {data?.items.map((item) => (
          <Column key={item.seq} gap={4}>
            <Txt muted fontSize={12}>
              {clock(item.at)} · 第 {item.run} 次执行
            </Txt>
            {item.detail ? (
              <Disclosure title={item.title} status={item.failed ? '失败' : undefined}>
                <Column gap={4}>
                  {item.detail.match(/[\s\S]{1,1600}/gu)!.map((piece, index) => (
                    <Txt key={index} selectable mono fontSize={12}>
                      {piece}
                    </Txt>
                  ))}
                </Column>
              </Disclosure>
            ) : (
              <Txt>{item.title}</Txt>
            )}
          </Column>
        ))}
        {loading.value ? (
          <Txt muted>正在读取执行过程…</Txt>
        ) : error.value ? (
          <Column gap={6}>
            <Txt muted>执行记录暂不可用或已过期。</Txt>
            <Button small onClick={() => void load(data?.next ?? 0)}>
              重试
            </Button>
          </Column>
        ) : (
          data?.next && (
            <Button small onClick={() => void load(data.next!)}>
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
  slot: 'message.before',
  render(context) {
    if (
      context.senderId !== context.agent ||
      context.status === 'running' ||
      context.status === 'waiting'
    )
      return null
    return (
      <Button
        key="execution-history"
        small
        tone="ghost"
        alignSelf="start"
        onClick={() => context.show(<History context={context} />)}
      >
        查看执行过程
      </Button>
    )
  },
} satisfies MessagePlugin
