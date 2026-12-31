import { Column, mot } from 'motmot'
import { afterEach, expect, it, vi } from 'vitest'
import { Button } from '../../src/components/ui'
import { createConversations } from '../../src/conversations'
import { AgentTurn } from '../../src/Thread'
import { click, close, exposed, mount, see } from './canvas'

const secret = 'test-only-private-material'
const link = {
  config: { url: 'https://agent.example', token: 'x'.repeat(32) },
  info: { name: 'Test', model: 'mock', tools: [] },
}
const http = vi.fn<typeof fetch>()
const stream = (body: BodyInit) =>
  new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } })
const Chat = mot(() => {
  const { send, vote, threads } = createConversations()
  return () => {
    const turn = threads.value.agent?.turns[0]
    return (
      <Column>
        <Button onClick={() => void send('agent', link, 'hello')}>send</Button>
        {turn && (
          <AgentTurn
            turn={turn}
            vote={(id, allow) => vote('agent', link, id, allow)}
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

it.each([
  ['PROVIDER_AUTH', /请检查 API Key/],
  ['PROVIDER_RATE_LIMIT', /限流/],
  ['PROVIDER_UNAVAILABLE', /模型服务暂时不可用/],
  ['PROVIDER_RESPONSE', /模型服务返回了无法解析/],
  ['PROVIDER_REQUEST', /模型服务拒绝了请求/],
  ['PROVIDER_NETWORK', /Being 无法连接模型服务/],
  ['TIMEOUT', /本轮对话超时/],
  ['STEP_LIMIT_REACHED', /达到步数上限/],
  ['BUDGET_EXHAUSTED', /输出 token 预算已用完/],
  ['CONTEXT_LIMIT', /上下文已满/],
  ['BODY_UNAVAILABLE', /Body 权限/],
] as const)('renders provider code %s using a fixed actionable label', async (code, notice) => {
  http.mockResolvedValueOnce(stream(JSON.stringify({ type: 'error', code, details: secret })))
  await start()
  await see(notice)
  expect(exposed()).not.toContain(secret)
})

it('rejects unknown wire errors without showing their payload or reporting an outage', async () => {
  http.mockResolvedValueOnce(stream(JSON.stringify({ type: 'error', code: secret })))
  await start()
  await see(/Being 返回的数据格式无效/)
  expect(exposed()).not.toContain(secret)
})

it('preserves partial output when the stream stops without a terminal frame', async () => {
  http.mockResolvedValueOnce(
    stream('{"type":"text","text":"partial"}\n{"type":"reasoning","text":""}\n'),
  )
  await start()
  await see(/Being 响应不完整/)
  await see('partial')
})

it('distinguishes a local timeout from a network outage', async () => {
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort())
  await start()
  await see(/本轮对话超时/)
  expect(http).not.toHaveBeenCalled()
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
