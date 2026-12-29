// @vitest-environment jsdom
import { createIdentity } from '@friday/core'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Composer } from '../src/components/Composer'
import { LocalDraft } from '../src/lib/drafts'

function memoryStorage() {
  const records = new Map<string, string>()
  return {
    get length() {
      return records.size
    },
    key: (index: number) => Array.from(records.keys())[index] ?? null,
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => {
      records.set(key, value)
    },
    removeItem: (key: string) => {
      records.delete(key)
    },
  }
}

afterEach(cleanup)
const box = () => screen.getByRole('textbox', { name: '消息' }) as HTMLTextAreaElement
const change = (value: string) => fireEvent.change(box(), { target: { value } })
const enter = () => fireEvent.keyDown(box(), { key: 'Enter' })
function setup() {
  const identity = createIdentity().identity
  const storage = memoryStorage()
  const onSend = vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true)
  const props = {
    draft: new LocalDraft(storage, identity, 'alice'),
    onSend,
    onCancelReply: vi.fn(),
  }
  const ui = render(<Composer {...props} />)
  return { ...ui, props, storage, identity, onSend }
}
it('immediately persists encrypted multiline input, restores after remount and isolates conversations/accounts', () => {
  const { unmount, props, storage } = setup()
  change('  私密草稿\n第二行  ')
  expect(storage.length).toBe(1)
  const raw = storage.getItem(storage.key(0)!)!
  expect(raw).not.toContain('私密草稿')
  expect(raw).not.toContain(props.draft.identity.nsec)
  unmount()
  const ui = render(
    <Composer
      {...props}
      draft={new LocalDraft(props.draft.storage, props.draft.identity, 'bob')}
    />,
  )
  expect(box().value).toBe('')
  change('Bob 草稿')
  ui.rerender(<Composer {...props} />)
  expect(box().value).toBe('  私密草稿\n第二行  ')
  ui.rerender(
    <Composer {...props} draft={new LocalDraft(storage, createIdentity().identity, 'alice')} />,
  )
  expect(box().value).toBe('')
  ui.rerender(<Composer {...props} />)
  expect(box().value).toBe('  私密草稿\n第二行  ')
})
it('keeps failed/rejected sends and newer edits, clearing only an unchanged successfully sent draft', async () => {
  const { props, onSend, rerender, storage } = setup()
  change('failed')
  onSend.mockResolvedValueOnce(false)
  await act(async () => enter())
  expect(box().value).toBe('failed')
  onSend.mockRejectedValueOnce(new Error('failure'))
  await act(async () => enter())
  expect(box().value).toBe('failed')
  let release!: (ok: boolean) => void
  onSend.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  enter()
  change('new during send')
  await act(async () => release(true))
  expect(box().value).toBe('new during send')
  rerender(
    <Composer
      {...props}
      draft={new LocalDraft(props.draft.storage, props.draft.identity, 'bob')}
    />,
  )
  rerender(<Composer {...props} />)
  expect(box().value).toBe('new during send')
  await act(async () => enter())
  expect(box().value).toBe('')
  expect(storage.length).toBe(0)
})
it('does not let a pending send in one chat clear a draft entered elsewhere', async () => {
  const { props, onSend, rerender } = setup()
  let release!: (ok: boolean) => void
  onSend.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  change('Alice sending')
  enter()
  rerender(
    <Composer
      {...props}
      draft={new LocalDraft(props.draft.storage, props.draft.identity, 'bob')}
    />,
  )
  change('Bob unsent')
  await act(async () => release(true))
  expect(box().value).toBe('Bob unsent')
  rerender(<Composer {...props} />)
  expect(box().value).toBe('')
})
it('preserves an edited-then-reverted draft while an older send is pending', async () => {
  const { onSend } = setup()
  let release!: (ok: boolean) => void
  onSend.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  change('same')
  enter()
  change('edited')
  change('same')
  await act(async () => release(true))
  expect(box().value).toBe('same')
})
it('preserves edits made after remount while an old component send finishes', async () => {
  const { props, onSend, unmount } = setup()
  let release!: (ok: boolean) => void
  onSend.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  change('old pending')
  enter()
  unmount()
  const ui = render(<Composer {...props} />)
  expect(box().value).toBe('old pending')
  change('new after reload')
  await act(async () => release(true))
  ui.unmount()
  render(<Composer {...props} />)
  expect(box().value).toBe('new after reload')
})
it('does not silently erase or reveal corrupted encrypted drafts', () => {
  const { storage, props, unmount } = setup()
  change('private')
  const key = storage.key(0)!
  storage.setItem(key, '{corrupt')
  unmount()
  render(<Composer {...props} />)
  expect(box().value).toBe('')
  expect(screen.getByRole('alert').textContent).toContain('本地草稿保存或读取失败')
  expect(storage.getItem(key)).toBe('{corrupt')
})

it('warns on blocked storage without plaintext fallback and keeps unsaved input after sending', async () => {
  const { storage } = setup()
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('quota')
  })
  change('不能落盘的草稿')
  expect(screen.getByRole('alert').textContent).toContain('本地草稿保存或读取失败')
  expect(storage.length).toBe(0)
  await act(async () => enter())
  expect(box().value).toBe('不能落盘的草稿')
})

it('persists IME updates and does not send with composing Enter or Safari 229', async () => {
  const { onSend } = setup()
  fireEvent.compositionStart(box())
  change('中文\n草稿')
  fireEvent.keyDown(box(), { key: 'Enter' })
  fireEvent.compositionEnd(box())
  fireEvent.keyDown(box(), { key: 'Enter', keyCode: 229 })
  fireEvent.keyDown(box(), { key: 'Enter', isComposing: true })
  fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true })
  expect(onSend).not.toHaveBeenCalled()
  await act(async () => enter())
  expect(onSend).toHaveBeenCalledWith('中文\n草稿')
})

it('clears the unchanged restored composer when a send from its previous mount succeeds', async () => {
  const { props, onSend, unmount } = setup()
  let release!: (ok: boolean) => void
  onSend.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  change('1')
  enter()
  unmount()
  render(<Composer {...props} />)
  expect(box().value).toBe('1')
  await act(async () => release(true))
  expect(box().value).toBe('')
})

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

it('keeps the original reply and send controls, limits text and prevents duplicate sends', async () => {
  const { props, rerender, onSend } = setup()
  rerender(<Composer {...props} reply={{ name: 'Alice', text: 'previous message' }} />)
  expect(screen.getByText('Alice').closest('.composer-reply')?.textContent).toContain(
    'previous message',
  )
  fireEvent.click(button('取消回复'))
  expect(props.onCancelReply).toHaveBeenCalledOnce()
  expect(box().maxLength).toBe(12000)
  expect(screen.getByTestId('composer')).toBe(box())
  expect(button('发送').closest('.composer-image-actions')).not.toBeNull()
  expect(button('发送').classList.contains('icon-btn')).toBe(true)
  change('   ')
  enter()
  expect(button('发送').disabled).toBe(true)
  expect(onSend).not.toHaveBeenCalled()
  let finish!: (ok: boolean) => void
  onSend.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  change('  a message  ')
  fireEvent.click(button('发送'))
  expect(box().getAttribute('aria-busy')).toBe('true')
  expect(button('发送').disabled).toBe(true)
  enter()
  expect(onSend).toHaveBeenCalledExactlyOnceWith('a message')
  await act(async () => finish(true))
  expect(box().value).toBe('')
  expect(box().getAttribute('aria-busy')).toBe('false')
})

it('preserves the next draft while streaming and uses the action button to stop generation', async () => {
  const { props, rerender, onSend } = setup()
  const stop = vi.fn()
  rerender(<Composer {...props} onStop={stop} />)
  expect(box().getAttribute('aria-busy')).toBe('true')
  expect(screen.queryByRole('button', { name: '发送' })).toBeNull()
  change('next')
  enter()
  fireEvent.click(button('停止生成'))
  expect(stop).toHaveBeenCalledOnce()
  expect(onSend).not.toHaveBeenCalled()
  expect(props.draft.read().text).toBe('next')
  rerender(<Composer {...props} />)
  await act(async () => enter())
  expect(onSend).toHaveBeenCalledExactlyOnceWith('next')
})

it('keeps IME composition in progress when clicking send and removes empty drafts', () => {
  const { storage, onSend } = setup()
  change('typing')
  fireEvent.compositionStart(box())
  fireEvent.click(button('发送'))
  fireEvent.keyDown(box(), { key: 'ArrowDown' })
  fireEvent.compositionEnd(box())
  expect(onSend).not.toHaveBeenCalled()
  change('')
  expect(storage.length).toBe(0)
})

it('retains the text and reports a local error if sent ciphertext cannot be removed', async () => {
  const { storage, props } = setup()
  change('please keep')
  vi.spyOn(storage, 'removeItem').mockImplementationOnce(() => {
    throw Error('storage denied')
  })
  await act(async () => enter())
  expect(screen.getByRole('alert').textContent).toContain('本地草稿')
  expect(box().value).toBe('please keep')
  expect(props.draft.read().text).toBe('please keep')
})

it('rejects bad draft formats and encrypted content copied between conversations', () => {
  const { props, storage, identity } = setup()
  for (const data of [
    { v: 2, chunks: [] },
    { v: 1, chunks: null },
    { v: 1, chunks: [3] },
  ]) {
    storage.setItem(props.draft.key, JSON.stringify(data))
    expect(() => props.draft.read()).toThrow('Invalid local draft')
  }
  const other = new LocalDraft(storage, identity, 'another')
  const version = other.write('another secret').version!
  storage.setItem(props.draft.key, version)
  expect(() => props.draft.read()).toThrow('Invalid local draft context')
  expect(other.clearSent(version)).toBe(true)
})

it('clears only matching views when another editor already changed the stored revision', () => {
  const { props } = setup()
  change('one')
  const second = render(<Composer {...props} />)
  const [firstBox, secondBox] = screen.getAllByRole('textbox') as HTMLTextAreaElement[]
  fireEvent.change(secondBox!, { target: { value: 'two' } })
  const { version } = props.draft.read()
  act(() => {
    props.draft.clearSent(version)
  })
  expect(firstBox!.value).toBe('one')
  expect(secondBox!.value).toBe('')
  second.unmount()
})

it('restores a long encrypted draft from browser localStorage after a fresh instance', () => {
  const identity = createIdentity().identity
  const draft = new LocalDraft(localStorage, identity, 'agent/main')
  const text = '草稿'.repeat(6000)
  const props = { onSend: vi.fn(), onCancelReply: vi.fn() }
  try {
    const ui = render(<Composer draft={draft} {...props} />)
    change(text)
    expect(localStorage.getItem(draft.key)).not.toContain('草稿')
    expect(draft.key).toContain('agent%2Fmain')
    ui.unmount()
    render(<Composer draft={new LocalDraft(localStorage, identity, 'agent/main')} {...props} />)
    expect(box().value).toBe(text)
  } finally {
    localStorage.removeItem(draft.key)
  }
})
