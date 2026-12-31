// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Add, Connect, Invite, Modal, Profile } from '../src/Dialogs'
import { AgentTurn, CopyButton } from '../src/Thread'
import { restoreIdentity, type Direct } from '../src/direct'
import { probe } from '../src/agent'
import type { Tool, Turn } from '../src/timeline'

vi.mock('../src/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/agent')>()),
  probe: vi.fn(),
}))
vi.mock('../src/direct', () => ({ restoreIdentity: vi.fn() }))
const qr = vi.hoisted(() =>
  vi.fn<(text: string, options: { width: number; margin: number }) => Promise<string>>(),
)
vi.mock('qrcode', () => ({ default: { toDataURL: qr } }))

const info = { name: 'Friday', model: 'fixture', tools: ['fs.read', 'fs.write'] }
const config = { url: 'https://agent.example/bridge', token: 'x'.repeat(32) }
const clipboard = vi.fn()
const button = (name: string) => screen.getByRole('button', { name })
const edit = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

beforeEach(() => {
  vi.resetAllMocks()
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboard },
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('opens the Friday dialog with an accessible name and closes by click or cancel', () => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  const close = vi.fn()
  render(
    <Modal title="Account" close={close}>
      Details
    </Modal>,
  )
  const dialog = screen.getByRole('dialog', { name: 'Account' })
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  fireEvent.keyDown(window, { key: 'Escape' })
  fireEvent.keyDown(window, { key: 'x' })
  fireEvent.mouseDown(dialog)
  fireEvent.mouseDown(dialog.parentElement!)
  fireEvent.click(button('关闭'))
  expect(close).toHaveBeenCalledTimes(3)
})

it('keeps failed probes editable and connects only after a successful retry', async () => {
  const onChange = vi.fn()
  vi.mocked(probe).mockRejectedValueOnce(new Error('unexpected secret')).mockResolvedValueOnce(info)
  render(<Connect onChange={onChange} />)
  edit('服务地址', config.url)
  edit('访问令牌', ' ' + config.token + ' ')
  fireEvent.click(button('验证并连接'))
  expect(button('验证中…').hasAttribute('disabled')).toBe(true)
  expect((await screen.findByRole('alert')).textContent).not.toContain('secret')
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.click(button('验证并连接'))
  await waitFor(() => expect(onChange).toHaveBeenCalledWith({ config, info }))
  expect(probe).toHaveBeenCalledWith(config, expect.any(AbortSignal))
  expect(screen.queryByRole('alert')).toBeNull()
})

it('aborts verification on close and ignores late success', async () => {
  const onChange = vi.fn()
  vi.mocked(probe).mockResolvedValue(info)
  const view = render(<Connect onChange={onChange} />)
  edit('访问令牌', config.token)
  fireEvent.click(button('验证并连接'))
  view.unmount()
  await act(async () => {})
  expect(vi.mocked(probe).mock.calls[0]![1]!.aborted).toBe(true)
  expect(onChange).not.toHaveBeenCalled()
})

it('shows the current tool permissions without exposing owner credentials', () => {
  const onChange = vi.fn()
  const view = render(<Connect link={{ config, info }} onChange={onChange} />)
  expect(screen.getByText(/fs.read、fs.write/)).toBeTruthy()
  view.rerender(<Connect link={{ config, info: { ...info, tools: [] } }} onChange={onChange} />)
  expect(screen.getByText(/仅对话/)).toBeTruthy()
  view.rerender(
    <Connect link={{ config, info: { name: info.name, model: info.model } }} onChange={onChange} />,
  )
  expect(screen.queryByText(/可用工具|仅对话/)).toBeNull()
  expect(view.container.innerHTML).not.toContain(config.token)
  fireEvent.click(button('断开连接'))
  expect(onChange).toHaveBeenCalledExactlyOnceWith()
})

it('generates an invitation QR code and retains a selectable URL if rendering fails', async () => {
  const url = 'https://chat.example/#/add?u=npub123'
  const image = 'data:image/png;base64,AA'
  qr.mockResolvedValueOnce(image).mockRejectedValueOnce(Error('QR error'))
  const view = render(<Invite link={url} />)
  expect((await screen.findByAltText('邀请二维码')).getAttribute('src')).toBe(image)
  expect(qr).toHaveBeenCalledWith(url, { width: 380, margin: 2 })
  const field = screen.getByLabelText('邀请链接') as HTMLInputElement
  fireEvent.focus(field)
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, url.length])
  view.rerender(<Invite link={url + '4'} />)
  await waitFor(() => expect(screen.queryByAltText('邀请二维码')).toBeNull())
  expect(field.value).toBe(url + '4')
})

it('allows correcting an invalid invitation and keeping a private alias', async () => {
  const add = vi.fn().mockRejectedValueOnce(Error('invalid')).mockResolvedValueOnce('friend')
  const open = vi.fn()
  render(<Add direct={{ add } as unknown as Direct} invite="bad" open={open} />)
  fireEvent.click(button('添加联系人'))
  await screen.findByRole('alert')
  expect(open).not.toHaveBeenCalled()
  edit('邀请链接或公钥', 'npub123')
  edit('备注名', 'Alice')
  fireEvent.click(button('添加联系人'))
  await waitFor(() => expect(open).toHaveBeenCalledWith('friend'))
  expect(add).toHaveBeenLastCalledWith('npub123', 'Alice')
})

it('edits a profile, reveals the secret on demand, and reloads only on confirmed recovery', async () => {
  const setName = vi.fn()
  const backup = vi.fn(() => 'offline-secret')
  const direct = {
    name: 'Alice',
    identity: { npub: 'npub123', pubkey: 'a'.repeat(64) },
    setName,
    backup,
  }
  const close = vi.fn(),
    reload = vi.fn()
  render(<Profile direct={direct as unknown as Direct} close={close} reload={reload} />)
  edit('我的昵称', '  ')
  expect(button('保存昵称').hasAttribute('disabled')).toBe(true)
  edit('我的昵称', 'June')
  fireEvent.click(button('保存昵称'))
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(setName).toHaveBeenCalledWith('June')
  expect(backup).not.toHaveBeenCalled()
  fireEvent.click(button('显示恢复密钥'))
  expect(screen.getByText('offline-secret')).toBeTruthy()
  fireEvent.click(button('隐藏恢复密钥'))
  expect(screen.queryByText('offline-secret')).toBeNull()
  fireEvent.click(screen.getByText('恢复已有身份'))
  edit('恢复密钥', 'bad')
  fireEvent.click(button('确认恢复'))
  expect(restoreIdentity).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('checkbox'))
  vi.mocked(restoreIdentity).mockImplementationOnce(() => {
    throw Error('Invalid')
  })
  fireEvent.click(button('确认恢复'))
  expect(screen.getByRole('alert').textContent).toContain('无效')
  expect(reload).not.toHaveBeenCalled()
  edit('恢复密钥', 'fixture-secret')
  fireEvent.click(button('确认恢复'))
  expect(restoreIdentity).toHaveBeenLastCalledWith('fixture-secret')
  expect(reload).toHaveBeenCalledOnce()
})

it('handles clipboard failures and clears transient copy feedback', async () => {
  vi.useFakeTimers()
  clipboard.mockRejectedValueOnce(Error('denied')).mockResolvedValueOnce(undefined)
  render(<CopyButton value="share this" label="复制链接" />)
  const copy = button('复制链接')
  await act(async () => {
    fireEvent.click(copy)
  })
  expect(copy.textContent).toContain('复制失败')
  await act(async () => {
    fireEvent.click(copy)
  })
  expect(clipboard).toHaveBeenCalledWith('share this')
  expect(copy.textContent).toBe('已复制')
  act(() => vi.advanceTimersByTime(1800))
  expect(copy.textContent).toBe('复制链接')
})

function turnView() {
  const vote = vi.fn().mockResolvedValue(undefined)
  const reuse = vi.fn()
  const turn: Turn = { createdAt: 1234, message: 'help', parts: [], thinking: true }
  const node = (next: Partial<Turn>) => (
    <AgentTurn turn={{ ...turn, thinking: false, ...next }} vote={vote} reuse={reuse} />
  )
  const view = render(node(turn))
  return { vote, reuse, update: (next: Partial<Turn>) => view.rerender(node(next)) }
}
const tool: Tool = {
  type: 'tool',
  id: 'call',
  name: 'fs.write',
  args: { path: 'a.txt' },
  status: 'approval',
}

it('shows streaming reasoning, sanitizes markdown media, and isolates links from the opener', () => {
  const { update } = turnView()
  expect(screen.getByText('等待模型响应…')).toBeTruthy()
  const reasoning = { type: 'reasoning', text: 'Checking' } as const
  update({ parts: [reasoning] })
  expect(screen.getByText('Checking').closest('details')!.open).toBe(true)
  const answer = {
    type: 'text',
    text: '**Done** [source](https://example.org) ![diagram](https://example.org/private.png)',
  } as const
  update({ parts: [reasoning, answer] })
  expect(screen.getByText('Checking').closest('details')!.open).toBe(false)
  expect(screen.getByText('Done').tagName).toBe('STRONG')
  expect(screen.getByText(/diagram/).tagName).toBe('A')
  expect(document.querySelector('img[src^=https]')).toBeNull()
  const anchor = screen.getByRole('link', { name: 'source' }) as HTMLAnchorElement
  expect([anchor.target, anchor.rel]).toEqual(['_blank', 'noopener noreferrer nofollow'])
  update({ parts: [reasoning, answer], usage: { steps: 2, used: 15 } })
  expect(screen.getByText('2 步 · 15 tokens')).toBeTruthy()
})

it('reopens a failed approval for a retry and renders tool results, including empty output', async () => {
  const { vote, update } = turnView()
  update({ parts: [{ ...tool, status: 'running' }] })
  expect(screen.getByText('执行中')).toBeTruthy()
  update({ parts: [tool] })
  expect(screen.getByText('需要授权')).toBeTruthy()
  vote.mockRejectedValueOnce(new Error('disconnected'))
  fireEvent.click(button('允许一次'))
  expect(vote).toHaveBeenCalledWith('call', true)
  expect((await screen.findByRole('alert')).textContent).toContain('授权失败')
  fireEvent.click(button('允许一次'))
  expect(screen.getByText('已允许')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  update({ parts: [{ ...tool, status: 'done', result: '' }] })
  expect(screen.getByText('（无输出）')).toBeTruthy()
  update({ parts: [{ ...tool, status: 'done', result: 'written' }] })
  expect(screen.getByText('written')).toBeTruthy()
  await act(async () => {
    fireEvent.click(button('复制'))
  })
  expect(clipboard).toHaveBeenCalledWith('written')
})

it('locks rejected or stale approvals and lets users recover their original prompt', () => {
  const { vote, reuse, update } = turnView()
  update({ parts: [tool] })
  fireEvent.click(button('拒绝'))
  expect(vote).toHaveBeenCalledWith('call', false)
  expect(screen.getByText('已拒绝')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '允许一次' })).toBeNull()
  update({ parts: [tool], error: 'DENIED' })
  expect(screen.getByText('已结束')).toBeTruthy()
  expect(screen.getByText('已拒绝此操作')).toBeTruthy()
  fireEvent.click(button('重试'))
  expect(reuse).toHaveBeenCalledWith('help')
  update({ error: 'unknown' })
  expect(screen.getByText('连接中断，请检查 Being')).toBeTruthy()
})

it.each([true, false])(
  'starts with a usable local identity or displays safe recovery guidance (available=%s)',
  async (available) => {
    vi.resetModules()
    const container = document.createElement('div')
    container.id = 'root'
    document.body.appendChild(container)
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    const createDirect = vi.fn(() => {
      if (!available) throw new Error('sensitive identity material')
      return { name: 'Local identity' }
    })
    const createRoot = vi.fn((target: HTMLElement) => ({
      render: (element: React.ReactElement) => render(element, { container: target }),
    }))
    vi.doMock('react-dom/client', () => ({ createRoot }))
    vi.doMock('../src/direct', () => ({ createDirect }))
    vi.doMock('../src/App', () => ({
      App: ({ direct, reload }: { direct: Direct; reload: () => void }) => (
        <button onClick={reload}>{direct.name}</button>
      ),
    }))
    try {
      await import('../src/main')
      expect(createRoot).toHaveBeenCalledExactlyOnceWith(container)
      expect(createDirect).toHaveBeenCalledOnce()
      if (available) {
        fireEvent.click(button('Local identity'))
        expect(reload).toHaveBeenCalledOnce()
      } else {
        const alert = screen.getByRole('alert')
        expect(alert.textContent).toContain('HTTPS')
        expect(alert.textContent).not.toContain('sensitive')
        expect(reload).not.toHaveBeenCalled()
      }
    } finally {
      vi.doUnmock('react-dom/client')
      vi.doUnmock('../src/direct')
      vi.doUnmock('../src/App')
    }
  },
)

it('warns before approving an unsandboxed host terminal command', () => {
  const { update } = turnView()
  const shell = { ...tool, name: 'sandbox.exec', args: { command: 'pwd' } }
  update({ parts: [shell] })
  expect(screen.getByText('本机终端，命令可访问工作区之外的文件')).toBeTruthy()
  expect(button('允许一次')).toBeTruthy()
  update({ parts: [tool] })
  expect(screen.queryByText(/本机终端/)).toBeNull()
})

it('labels waiting separately from actual reasoning and offers an inline stop after ten seconds', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  const stop = vi.fn()
  const turn: Turn = { createdAt: 0, message: 'hello', parts: [], thinking: true }
  const view = render(<AgentTurn turn={turn} vote={vi.fn()} reuse={vi.fn()} stop={stop} />)
  expect(screen.getByRole('status').textContent).toContain('等待模型响应…')
  expect(screen.queryByText('停止等待')).toBeNull()
  act(() => vi.advanceTimersByTime(10_000))
  expect(screen.getByText(/已等待 10 秒/)).toBeTruthy()
  fireEvent.click(button('停止等待'))
  expect(stop).toHaveBeenCalledOnce()
  view.rerender(
    <AgentTurn
      turn={{ ...turn, thinking: false, parts: [{ type: 'reasoning', text: 'step' }] }}
      vote={vi.fn()}
      reuse={vi.fn()}
      stop={stop}
    />,
  )
  expect(screen.queryByText('停止等待')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['INTERRUPTED', 'STREAM_IDLE'] as const)(
  'manual retry is available on a simple %s without guessing that tools ran',
  (error) => {
    const { reuse, update } = turnView()
    update({ error })
    expect(screen.queryByText(/操作可能已执行/)).toBeNull()
    expect(screen.getByText(error === 'INTERRUPTED' ? /回复中断/ : /模型长时间未响应/)).toBeTruthy()
    expect(reuse).not.toHaveBeenCalled()
    fireEvent.click(button('重试'))
    expect(reuse).toHaveBeenCalledWith('help')
  },
)

it.each(['INTERRUPTED_TOOL', 'STREAM_IDLE_TOOL', 'STREAM_IDLE', 'TIMEOUT', 'STOP'] as const)(
  'flags a possible tool side effect on %s without offering a rerun',
  (error) => {
    const { update } = turnView()
    update({ error, parts: error.endsWith('_TOOL') ? [] : [tool] })
    expect(screen.getByText(/操作可能已执行/)).toBeTruthy()
    expect(screen.queryByText('重试')).toBeNull()
  },
)

it('labels self-observation in chat and keeps any approval request explicit', () => {
  const { update } = turnView()
  const look = { ...tool, name: 'introspect', args: {} }
  update({ parts: [{ ...look, status: 'done', result: 'Content. Well rested.' }] })
  expect(screen.getByText('内省')).toBeTruthy()
  expect(screen.getByText('Content. Well rested.')).toBeTruthy()
  expect(screen.queryByText('调用参数')).toBeNull()
  update({ parts: [look] })
  expect(screen.getByText('需要授权')).toBeTruthy()
  expect(screen.getByText('调用参数')).toBeTruthy()
})

it('offers manual retry for an interrupted memory lookup but keeps the warning after a possible write', () => {
  const { reuse, update } = turnView()
  const lookup: Tool = {
    ...tool,
    id: 'lookup',
    name: 'memory.read',
    args: { ref: 'memory:directory' },
    status: 'running',
  }
  update({ error: 'RUN_FAILED', parts: [lookup] })
  expect(screen.queryByText(/操作可能已执行/)).toBeNull()
  expect(screen.getByText(/查询记忆时未收到回复/)).toBeTruthy()
  expect(reuse).not.toHaveBeenCalled()
  fireEvent.click(button('重试'))
  expect(reuse).toHaveBeenCalledWith('help')
  update({ error: 'RUN_FAILED', parts: [tool, lookup] })
  expect(screen.getByText(/操作可能已执行/)).toBeTruthy()
  expect(screen.queryByText('重试')).toBeNull()
})

it('distinguishes a failed call from a failed conversation', () => {
  const { update } = turnView()
  update({
    parts: [
      { ...tool, status: 'done', failed: true, result: 'CONFLICT' },
      { type: 'text', text: 'No change' },
    ],
    usage: { used: 3, steps: 2 },
  })
  expect(screen.getByText('调用失败')).toBeTruthy()
  expect(screen.getByText('No change')).toBeTruthy()
  expect(screen.queryByText('已完成')).toBeNull()
})
