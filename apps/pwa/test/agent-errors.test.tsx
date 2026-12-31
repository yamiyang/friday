// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useConversations } from '../src/conversations'
import { AgentTurn } from '../src/Thread'

const secret = 'test-only-private-material'
const link = {
  config: { url: 'https://agent.example', token: 'x'.repeat(32) },
  info: { name: 'Test', model: 'mock', tools: [] },
}
const http = vi.fn<typeof fetch>()
const stream = (body: BodyInit) =>
  new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } })
function Chat() {
  const { send, vote, threads } = useConversations()
  const turn = threads.agent?.turns[0]
  return (
    <>
      <button onClick={() => void send('agent', link, 'hello')}>send</button>
      {turn && (
        <AgentTurn
          turn={turn}
          vote={(id, allow) => vote('agent', link, id, allow)}
          reuse={vi.fn()}
        />
      )}
    </>
  )
}
function start() {
  vi.stubGlobal('fetch', http)
  render(<Chat />)
  fireEvent.click(screen.getByText('send'))
}
afterEach(() => {
  cleanup()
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
  start()
  await screen.findByText(notice)
  expect(document.body.textContent).not.toContain(secret)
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
  ['BODY_UNAVAILABLE', /本机权限/],
] as const)('renders provider code %s using a fixed actionable label', async (code, notice) => {
  http.mockResolvedValueOnce(stream(JSON.stringify({ type: 'error', code, details: secret })))
  start()
  await screen.findByText(notice)
  expect(document.body.textContent).not.toContain(secret)
})

it('rejects unknown wire errors without showing their payload or reporting an outage', async () => {
  http.mockResolvedValueOnce(stream(JSON.stringify({ type: 'error', code: secret })))
  start()
  await screen.findByText(/Being 返回的数据格式无效/)
  expect(document.body.textContent).not.toContain(secret)
})

it('preserves partial output when the stream stops without a terminal frame', async () => {
  http.mockResolvedValueOnce(
    stream('{"type":"text","text":"partial"}\n{"type":"reasoning","text":""}\n'),
  )
  start()
  await screen.findByText(/Being 响应不完整/)
  expect(screen.getByText('partial')).toBeTruthy()
})

it('distinguishes a local timeout from a network outage', async () => {
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort())
  start()
  await screen.findByText(/本轮对话超时/)
  expect(http).not.toHaveBeenCalled()
})

it('reports a real transport outage without reflecting the raw failure', async () => {
  http.mockRejectedValueOnce(new Error(secret))
  start()
  await screen.findByText('连接中断，请检查 Being')
  expect(document.body.textContent).not.toContain(secret)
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
  start()
  fireEvent.click(await screen.findByRole('button', { name: '允许一次' }))
  await screen.findByText(/授权请求已过期/)
  expect(document.body.textContent).not.toContain(secret)
})
