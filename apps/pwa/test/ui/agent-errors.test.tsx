import { Column, component } from '@kinyo/ui'
import { afterEach, expect, it, vi } from 'vitest'
import { Button } from '../../src/components/ui'
import { createConversations } from '../../src/conversation/conversations'
import { click, close, exposed, mount, see, shown } from './canvas'
import { Answer } from '../../src/conversation/Thread'

const secret = 'test-only-private-material'
const link = {
  config: { url: 'https://agent.example', token: 'x'.repeat(32) },
  info: { name: 'Test', model: 'mock', tools: [] },
}
const http = vi.fn<typeof fetch>()
const stream = (body: BodyInit) =>
  new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } })
const Chat = component(() => {
  const { send, vote, threads } = createConversations(() => undefined)
  const allow = (id: string, yes: boolean) => vote('agent', link, id, yes)
  return () => {
    const turn = threads.value.agent?.messages[1]
    return (
      <Column>
        <Button onClick={() => void send('agent', link, 'hello')}>send</Button>
        {turn && (
          <Answer
            message={turn}
            memory={new Map()}
            approval={threads.value.agent?.approval}
            vote={allow}
            reuse={vi.fn()}
          />
        )}
      </Column>
    )
  }
})
async function start() {
  vi.stubGlobal('fetch', http)
  mount(<Chat />)
  await click('send')
}
afterEach(() => {
  close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  http.mockReset()
})

it.each([
  [401, /Being 身份验证失败/],
  [403, /Being 拒绝访问/],
  [409, /模型配置.*对话.*稍后重试/],
  [502, /Being 服务请求失败/],
] as const)('reports agent HTTP %s without forwarding response details', async (status, notice) => {
  http.mockResolvedValueOnce(new Response(secret, { status }))
  await start()
  await see(notice)
  expect(exposed()).not.toContain(secret)
})

it('shows the explanation of the agent as it is, even for a code it has never seen', async () => {
  const text = 'The model service is unavailable.'
  const error = { type: 'error', code: 'SOMETHING_NEW', text, details: secret }
  http.mockResolvedValueOnce(stream(JSON.stringify({ ...error, retry: true })))
  await start()
  await see(text)
  await shown('button', '重试')
  expect(exposed()).not.toContain(secret)
})

it('keeps its own label for a failure of the connection', async () => {
  http.mockResolvedValueOnce(stream(JSON.stringify({ type: 'error', code: 'TIMEOUT' })))
  await start()
  await see(/本轮对话超时/)
  await shown('button', '重试')
})

it('rejects malformed error codes without showing their payload or reporting an outage', async () => {
  http.mockResolvedValueOnce(stream(JSON.stringify({ type: 'error', code: secret })))
  await start()
  await see(/Being 返回的数据格式无效/)
  expect(exposed()).not.toContain(secret)
})

it('discards incomplete output when the stream stops without a terminal frame', async () => {
  http.mockResolvedValueOnce(
    stream('{"type":"text","text":"partial"}\n{"type":"reasoning","text":""}\n'),
  )
  await start()
  await see(/Being 响应不完整/)
  expect(exposed()).not.toContain('partial')
})

it('reports a real transport outage without reflecting the raw failure', async () => {
  http.mockRejectedValueOnce(new Error(secret))
  await start()
  await see('连接中断，请检查 Being')
  expect(exposed()).not.toContain(secret)
})

it('reports a stale approval in place without confusing it with a busy conversation', async () => {
  const call = {
    type: 'approval',
    id: crypto.randomUUID(),
    name: 'fs.write',
    args: { path: 'notes' },
  }
  http
    .mockResolvedValueOnce(
      stream(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(call) + '\n'))
          },
        }),
      ),
    )
    .mockResolvedValueOnce(new Response(secret, { status: 409 }))
  await start()
  await click('允许一次')
  await see(/授权请求已过期/)
  expect(exposed()).not.toContain(secret)
})
