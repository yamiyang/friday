import QRCode from 'qrcode'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { probe } from '../../src/conversation/agent'
import { Dialog } from '../../src/components/Dialog'
import { CopyButton } from '../../src/components/ui'
import { Add, Connect, Invite, Profile, type Connection } from '../../src/Dialogs'
import { restoreIdentity, type Direct } from '../../src/direct'
import {
  absent,
  announced,
  click,
  close,
  count,
  exposed,
  fill,
  fillAfter,
  focus,
  gone,
  mount,
  one,
  press,
  see,
  shown,
  tap,
  type,
} from './canvas'
import { deferred, fakeDirect, live } from './fixture'

vi.mock('../../src/conversation/agent', async (original) => ({
  ...(await original<typeof import('../../src/conversation/agent')>()),
  probe: vi.fn(),
}))
vi.mock('../../src/direct', async (original) => ({
  ...(await original<typeof import('../../src/direct')>()),
  restoreIdentity: vi.fn(),
}))

const info = { name: 'Friday', model: 'fixture', tools: ['fs.read', 'fs.write'] }
const config = { url: 'https://agent.example/bridge', token: 'x'.repeat(32) }
let clipboard: ReturnType<typeof vi.spyOn>
const disabled = async (name: string) => expect.element(await one('button', name)).toBeDisabled()

beforeEach(() => {
  vi.resetAllMocks()
  clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
})
afterEach(() => {
  close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('closes a dialog by its button, Escape or the backdrop, but not from its contents', async () => {
  const onClose = vi.fn()
  mount(
    <></>,
    <Dialog title="Account" wide onClose={onClose}>
      Details
    </Dialog>,
  )
  const dialog = (await shown('dialog', 'Account')).element()
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  await press('x')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }))
  const box = (await one('heading', 'Account')).element().getBoundingClientRect()
  await tap('layer', box.x + 2, box.y + 2)
  expect(onClose).not.toHaveBeenCalled()
  await press('{Escape}')
  await tap('layer', 5, 5)
  await click('关闭')
  expect(onClose).toHaveBeenCalledTimes(3)
  close()
  await press('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(3)
})

it('keeps a failed connection editable and connects after a successful retry', async () => {
  const onChange = vi.fn()
  const first = deferred<typeof info>()
  vi.mocked(probe).mockReturnValueOnce(first.promise).mockResolvedValueOnce(info)
  mount(<Connect onChange={onChange} />)
  await fill('服务地址', '')
  await press('{Enter}')
  await disabled('验证并连接')
  await type(config.url)
  await fillAfter('服务地址', ' ' + config.token + ' ')
  await click('验证并连接')
  await disabled('验证中…')
  first.reject(new Error('unexpected secret'))
  await see(/连接失败/)
  expect(announced()).toContain('连接失败')
  expect(exposed()).not.toContain('unexpected secret')
  expect(onChange).not.toHaveBeenCalled()
  await focus('服务地址')
  await press('{Enter}')
  await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith({ config, info }))
  expect(probe).toHaveBeenCalledWith(config, expect.any(AbortSignal))
  await gone(/连接失败/)
})

it.each(['success', 'failure'])(
  'aborts verification on close and ignores a late %s',
  async (end) => {
    const onChange = vi.fn()
    const check = deferred<typeof info>()
    vi.mocked(probe).mockReturnValueOnce(check.promise)
    mount(<Connect onChange={onChange} />)
    await fillAfter('服务地址', config.token)
    await press('{Enter}')
    await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce())
    close()
    expect(vi.mocked(probe).mock.calls[0]![1]!.aborted).toBe(true)
    if (end === 'success') check.resolve(info)
    else check.reject(new Error())
    await check.promise.catch(() => {})
    expect(onChange).not.toHaveBeenCalled()
  },
)

it('lists the available tools without exposing the token', async () => {
  const onChange = vi.fn()
  const link: Connection = { config, info }
  const ui = live({ link }, (props) => <Connect {...props} onChange={onChange} />)
  await see('可用工具 · fs.read、fs.write')
  ui.set({ link: { config, info: { ...info, tools: [] } } })
  await see('可用工具 · 仅对话')
  ui.set({ link: { config, info: { name: info.name, model: info.model } } })
  await gone(/可用工具/)
  ui.set({ link: { config, info: { name: info.name } } })
  await see('模型 · 未配置')
  expect(exposed()).not.toContain(config.token)
  await click('断开连接')
  expect(onChange).toHaveBeenCalledExactlyOnceWith()
})

it('shows an invitation QR code and still offers the link when it cannot be drawn', async () => {
  const url = 'https://chat.example/#/add?u=npub123'
  const qr = vi.spyOn(QRCode, 'toDataURL') as unknown as Mock<
    (text: string, options: object) => Promise<string>
  >
  qr.mockResolvedValueOnce('data:image/png;base64,AA').mockRejectedValueOnce(Error('QR error'))
  mount(<Invite link={url} />)
  await shown('img', '邀请二维码')
  expect(qr).toHaveBeenCalledWith(url, { width: 380, margin: 2 })
  await see(url)
  close()
  mount(<Invite link={url + '4'} />)
  await see(url + '4')
  await click('复制邀请链接')
  expect(clipboard).toHaveBeenCalledWith(url + '4')
  await absent('img', '邀请二维码')
})

it('lets the user correct an invalid invitation and keep a private alias', async () => {
  const direct = fakeDirect()
  direct.add.mockRejectedValueOnce(Error('invalid')).mockResolvedValueOnce('friend')
  const open = vi.fn()
  mount(<Add direct={direct as unknown as Direct} invite="bad" open={open} />)
  await click('添加联系人')
  await see(/无法添加/)
  expect(open).not.toHaveBeenCalled()
  await fill('邀请链接或公钥', '  ')
  await disabled('添加联系人')
  await type('npub123')
  await fill('备注名', 'Alice')
  await press('{Enter}')
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith('friend'))
  expect(direct.add).toHaveBeenLastCalledWith('npub123', 'Alice')
  direct.add.mockResolvedValueOnce('again')
  await focus('邀请链接或公钥')
  await press('{Enter}')
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith('again'))
})

function profile() {
  const direct = { ...fakeDirect(), backup: vi.fn(() => 'private key') }
  const onClose = vi.fn()
  const reload = vi.fn()
  mount(<Profile direct={direct as unknown as Direct} close={onClose} reload={reload} />)
  return { direct, onClose, reload }
}

it('saves a changed nickname and reports a failed save', async () => {
  const { direct, onClose } = profile()
  await fill('我的昵称', '  ')
  await press('{Enter}')
  await disabled('保存昵称')
  expect(direct.setName).not.toHaveBeenCalled()
  await type('June')
  direct.setName.mockRejectedValueOnce(new Error('private'))
  await press('{Enter}')
  await see('无法保存昵称，请重试。')
  expect(onClose).not.toHaveBeenCalled()
  await click('保存昵称')
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(direct.setName).toHaveBeenLastCalledWith('June')
})

it('paints the recovery key on demand without putting it in the page', async () => {
  const { direct } = profile()
  await shown('button', '显示恢复密钥')
  expect(direct.backup).not.toHaveBeenCalled()
  await click('显示恢复密钥')
  await shown('button', '隐藏恢复密钥')
  expect(direct.backup).toHaveBeenCalled()
  expect(exposed()).not.toContain('private key')
  await click('隐藏恢复密钥')
  await shown('button', '显示恢复密钥')
})

it('replaces the identity only after consent and with a valid key', async () => {
  const { reload } = profile()
  await click('展开恢复已有身份')
  const consent = await one('checkbox', '确认替换此设备上的身份')
  // The key field stays out of the accessibility tree, so reach it from the field after it.
  const secret = async (value: string) => {
    await (await one('checkbox', '确认替换此设备上的身份')).click()
    await press('{Shift>}{Tab}{/Shift}')
    await type(value)
  }
  await secret('bad')
  await consent.click()
  await press('{Shift>}{Tab}{/Shift}')
  await press('{Enter}')
  await disabled('确认恢复')
  expect(restoreIdentity).not.toHaveBeenCalled()
  await consent.click()
  vi.mocked(restoreIdentity).mockImplementationOnce(() => {
    throw Error('Invalid')
  })
  await click('确认恢复')
  await see('无效的恢复密钥')
  expect(reload).not.toHaveBeenCalled()
  await press('{Shift>}{Tab}{Tab}{/Shift}')
  await type('fixture-secret')
  await press('{Enter}')
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(restoreIdentity).toHaveBeenLastCalledWith('fixture-secret')
  expect(exposed()).not.toContain('fixture-secret')
  await count('button', '确认恢复', 1)
})

it('reports a clipboard failure and clears the feedback', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  clipboard.mockRejectedValueOnce(Error('denied'))
  mount(<CopyButton value="share this" label="复制链接" />)
  await vi.advanceTimersByTimeAsync(0)
  const press = () => (document.querySelector('#stage button') as HTMLButtonElement).click()
  const label = () => document.querySelector('#stage button')!.textContent
  const settle = async () => {
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
  }
  await settle()
  press()
  await settle()
  expect(label()).toBe('复制失败，请手动复制')
  press()
  await settle()
  expect(clipboard).toHaveBeenCalledWith('share this')
  expect(label()).toBe('已复制')
  expect(announced()).toBe('已复制')
  vi.advanceTimersByTime(1800)
  await settle()
  expect(label()).toBe('复制链接')
})
