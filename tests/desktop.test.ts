import { EventEmitter } from 'node:events'
import { join, parse, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { desktopLink, browserLink } from '../server/agent-link'
import { startChat } from '../server/host'
import { spawn } from 'node:child_process'
import runtime from 'node:process'

vi.mock('../server/agent-link', () => ({ desktopLink: vi.fn(), browserLink: vi.fn() }))
const boot = vi.hoisted(() => vi.fn())
vi.mock('friday-being/client', () => ({ ensureRuntime: boot }))
vi.mock('../server/host', () => ({ startChat: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: vi.fn() }))
vi.mock('node:os', () => ({ homedir: () => resolve('../../work/desktop-home') }))
vi.mock('node:process', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    default: Object.assign(new EventEmitter(), {
      env: {},
      argv: [],
      cwd: vi.fn(),
      chdir: vi.fn(),
      platform: 'linux',
      exitCode: undefined,
    }),
  }
})

const browserTicket = crypto.randomUUID()
const binding = { owner: '', pair: vi.fn() }
const basicOptions = {
  runtime: expect.any(Object),
  managedChannels: true,
  localRelay: true,
  agent: undefined,
  binding,
}
const launch = () => import('../scripts/desktop')
const home = resolve('../../work/desktop-home')
const close = vi.fn(async () => {})
const shell = Object.assign(new EventEmitter(), { unref: vi.fn() })

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  boot.mockResolvedValue({ call: vi.fn(async () => 'ws://127.0.0.1:7123/relay') })
  vi.mocked(runtime.cwd).mockReturnValue(resolve('.'))
  Object.assign(runtime, {
    argv: ['node', 'friday-chat'],
    platform: 'linux',
    env: {},
    exitCode: undefined,
  })
  vi.mocked(browserLink).mockReturnValue({ ticket: browserTicket, binding })
  vi.mocked(startChat).mockResolvedValue({ port: 8080, close })
  vi.mocked(spawn).mockReturnValue(shell as unknown as ReturnType<typeof spawn>)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  runtime.removeAllListeners()
  shell.removeAllListeners()
  vi.restoreAllMocks()
})

it('launches only the local personal server and opens the original workspace-independent URL', async () => {
  Object.assign(runtime.env, {
    HOST: '0.0.0.0',
    FRIDAY_RELAY: 'wss://relay.example/relay',
    FRIDAY_API_KEY: 'ignored',
    FRIDAY_WITH_AGENT: '1',
    FRIDAY_CHAT_ORIGIN: 'http://remote.invalid',
    FRIDAY_DB: '/ignored',
    FRIDAY_WORKSPACE: '/',
  })
  await launch()
  expect(startChat).toHaveBeenCalledExactlyOnceWith(
    {
      HOST: '127.0.0.1',
      PORT: '8080',
      FRIDAY_CHAT_ORIGIN: 'http://localhost:8080',
      FRIDAY_PERSONAL: '1',
      FRIDAY_DB: join(home, '.friday-chat', 'messages.db'),
      FRIDAY_RELAY: 'wss://relay.example/relay',
    },
    resolve('apps/pwa/dist'),
    { ...basicOptions, localRelay: false },
  )
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('http://localhost:8080'))
  expect(spawn).toHaveBeenCalledWith(
    'xdg-open',
    ['http://localhost:8080/#/link?ticket=' + browserTicket],
    expect.objectContaining({ shell: false, detached: true, stdio: 'ignore' }),
  )
  expect(shell.unref).toHaveBeenCalledOnce()
  shell.emit('exit', 0)
  expect(console.error).not.toHaveBeenCalled()
  runtime.emit('SIGINT')
  runtime.emit('SIGTERM')
  expect(close).toHaveBeenCalledOnce()
  expect(runtime.listenerCount('SIGTERM')).toBe(0)
})

it('uses the user directory when a launcher starts at the OS root', async () => {
  vi.mocked(runtime.cwd).mockReturnValue(parse(resolve('.')).root)
  await launch()
  expect(runtime.chdir).toHaveBeenCalledExactlyOnceWith(home)
  expect(startChat).toHaveBeenCalledOnce()
})

it('supports a custom home, environment port, --no-open and SIGTERM', async () => {
  runtime.env.FRIDAY_CHAT_HOME = home
  runtime.env.PORT = '8700'
  runtime.argv.push('--no-open')
  await launch()
  expect(startChat).toHaveBeenCalledWith(
    expect.objectContaining({
      PORT: '8700',
      FRIDAY_RELAY: 'ws://127.0.0.1:7123/relay',
      FRIDAY_CHAT_ORIGIN: 'http://localhost:8700',
      FRIDAY_DB: join(home, 'messages.db'),
    }),
    expect.any(String),
    basicOptions,
  )
  expect(spawn).not.toHaveBeenCalled()
  runtime.emit('SIGTERM')
  expect(close).toHaveBeenCalledOnce()
})

it.each([
  ['darwin', 'open', ['http://localhost:9988/#/link?ticket=' + browserTicket]],
  [
    'win32',
    'rundll32.exe',
    ['url.dll,FileProtocolHandler', 'http://localhost:9988/#/link?ticket=' + browserTicket],
  ],
] as const)(
  'passes the chosen port to the native launcher on %s',
  async (platform, command, args) => {
    Object.assign(runtime, { platform })
    runtime.env.PORT = '9000'
    runtime.argv.push('--port', '9988')
    await launch()
    expect(startChat).toHaveBeenCalledWith(
      expect.objectContaining({ PORT: '9988' }),
      expect.any(String),
      basicOptions,
    )
    expect(spawn).toHaveBeenCalledWith(command, args, expect.objectContaining({ shell: false }))
  },
)

it.each(['exit', 'error', 'throw'])(
  'keeps the server usable after a browser launcher %s',
  async (mode) => {
    if (mode === 'throw')
      vi.mocked(spawn).mockImplementation(() => {
        throw Error('launcher not available')
      })
    await launch()
    if (mode === 'exit') shell.emit('exit', 1)
    if (mode === 'error') shell.emit('error', Error('unavailable'))
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('http://localhost:8080'))
    expect(runtime.exitCode).toBeUndefined()
    runtime.emit('SIGINT')
    expect(close).toHaveBeenCalledOnce()
  },
)

it('prints help without opening the browser, storage or network', async () => {
  runtime.argv.push('--help')
  await launch()
  expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/friday-chat.*--port.*--no-open/s))
  expect(startChat).not.toHaveBeenCalled()
  expect(spawn).not.toHaveBeenCalled()
  expect(runtime.exitCode).toBeUndefined()
})

it.each([
  ['--port'],
  ['--port', '0'],
  ['--port', '65536'],
  ['--port', '22.5'],
  ['--port', '9090;'],
  ['--token', 'private'],
])('rejects invalid options %s', async (...args) => {
  runtime.argv.push(...args)
  await launch()
  expect(runtime.exitCode).toBe(1)
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('--port'))
  expect(vi.mocked(console.error).mock.calls.flat().join('')).not.toContain('private')
  expect(startChat).not.toHaveBeenCalled()
})

it('rejects malformed PORT from the environment', async () => {
  runtime.env.PORT = 'remote.invalid'
  await launch()
  expect(runtime.exitCode).toBe(1)
  expect(startChat).not.toHaveBeenCalled()
})

it.each([
  ['EADDRINUSE', '占用'],
  ['EACCES', '启动失败'],
])('reports %s without exposing private error details', async (code, label) => {
  vi.mocked(startChat).mockRejectedValueOnce(Object.assign(Error('private'), { code }))
  await launch()
  expect(runtime.exitCode).toBe(1)
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining(label))
  expect(vi.mocked(console.error).mock.calls.flat().join('')).not.toContain('private')
  expect(spawn).not.toHaveBeenCalled()
})

it('sets a failure exit code if graceful shutdown fails', async () => {
  close.mockRejectedValueOnce(Error('failed'))
  await launch()
  runtime.emit('SIGTERM')
  await Promise.resolve()
  expect(runtime.exitCode).toBe(1)
  expect(console.error).toHaveBeenCalled()
})

it('suggests a different port when 8081 itself is occupied', async () => {
  runtime.argv.push('--port', '8081')
  vi.mocked(startChat).mockRejectedValueOnce(Object.assign(Error('busy'), { code: 'EADDRINUSE' }))
  await launch()
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('friday-chat --port 8082'))
})

it('uses canonical browser origin for the HTTP default port', async () => {
  runtime.argv.push('--port', '80')
  await launch()
  expect(startChat).toHaveBeenCalledWith(
    expect.objectContaining({ PORT: '80', FRIDAY_CHAT_ORIGIN: 'http://localhost' }),
    expect.any(String),
    basicOptions,
  )
  expect(spawn).toHaveBeenCalledWith(
    'xdg-open',
    ['http://localhost/#/link?ticket=' + browserTicket],
    expect.any(Object),
  )
})

it.each([true, false])(
  'gives a single browser a local pairing link with --no-open=%s',
  async (noOpen) => {
    const agent = {
      baseURL: 'https://provider.invalid',
      model: 'fixture',
      apiKey: 'sensitive-key',
      owner: '',
      pair: vi.fn(),
    }
    const ticket = crypto.randomUUID()
    vi.mocked(desktopLink).mockReturnValueOnce({ agent, ticket })
    runtime.env.FRIDAY_API_KEY = agent.apiKey
    if (noOpen) runtime.argv.push('--no-open')
    await launch()
    expect(desktopLink).toHaveBeenCalledWith(home, join(home, '.friday-chat'), runtime.env, 'linux')
    expect(startChat).toHaveBeenCalledWith(expect.any(Object), expect.any(String), {
      ...basicOptions,
      agent,
      binding: agent,
    })
    const url = 'http://localhost:8080/#/link?ticket=' + ticket
    if (noOpen) {
      expect(spawn).not.toHaveBeenCalled()
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining(url))
    } else {
      expect(spawn).toHaveBeenCalledWith('xdg-open', [url], expect.anything())
      expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining(ticket))
    }
    expect(
      JSON.stringify([vi.mocked(console.log).mock.calls, vi.mocked(spawn).mock.calls]),
    ).not.toContain(agent.apiKey)
    runtime.emit('SIGTERM')
  },
)

it.each(['--trust', '--workspace'])('rejects removed personal host flag %s', async (flag) => {
  runtime.argv.push(flag, '.')
  await launch()
  expect(runtime.exitCode).toBe(1)
  expect(startChat).not.toHaveBeenCalled()
})

it('launches the bundled Being without forwarding command line inputs', async () => {
  boot.mockImplementation(async (_home, launch) => {
    launch()
    return { call: vi.fn(async () => 'ws://127.0.0.1:7123/relay') }
  })
  await launch()
  expect(spawn).toHaveBeenCalledWith(
    runtime.execPath,
    [expect.stringMatching(/being.mjs$/), 'serve'],
    { detached: true, stdio: 'ignore' },
  )
})

it.each(['NO_CHANNEL_ADAPTER', 'BAD_REQUEST'])(
  'gives a safe upgrade hint when an older runtime returns %s',
  async (reason) => {
    boot.mockResolvedValue({ call: vi.fn().mockRejectedValue(Error(reason)) })
    await launch()
    expect(startChat).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('friday-being shutdown'))
    expect(runtime.exitCode).toBe(1)
  },
)
it('checks the Being plugin before connecting to an external relay', async () => {
  runtime.env.FRIDAY_RELAY = 'wss://relay.example/relay'
  boot.mockResolvedValue({ call: vi.fn(async () => false) })
  await launch()
  expect(startChat).not.toHaveBeenCalled()
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('friday-being shutdown'))
})
