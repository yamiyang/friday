#!/usr/bin/env node
import { ensureRuntime } from '@kinyo/being/client'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { parse, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { browserLink } from '../server/agent-link'
import { startChat } from '../server/host'
import { groupBridgeSecret } from '../server/group-bridge'

const help = `用法：friday-chat [--port 端口] [--no-open] [--help]

  --port    设置本地端口（默认 8080，也可设置 PORT）
  --no-open 启动后不自动打开浏览器
  --help    显示帮助

按 Ctrl+C 停止服务。`

function openBrowser(url: string) {
  const fail = () => console.error(`无法打开默认浏览器，请手动访问 ${url}`)
  const command =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'rundll32.exe'
        : 'xdg-open'
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
  try {
    const child = spawn(command, args, {
      shell: false,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: Object.fromEntries(
        [
          'PATH',
          'HOME',
          'USER',
          'SystemRoot',
          'APPDATA',
          'LOCALAPPDATA',
          'DISPLAY',
          'WAYLAND_DISPLAY',
          'XDG_RUNTIME_DIR',
          'DBUS_SESSION_BUS_ADDRESS',
        ].map((name) => [name, process.env[name]]),
      ),
    })
    child.once('error', fail)
    child.once('exit', (code) => {
      if (code !== 0) fail()
    })
    child.unref()
  } catch {
    fail()
  }
}

async function main() {
  let port: string
  let noOpen: boolean
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        port: { type: 'string' },
        'no-open': { type: 'boolean' },
        help: { type: 'boolean' },
      },
    })
    if (values.help) {
      console.log(help)
      return
    }
    port = values.port ?? process.env.PORT ?? '8080'
    if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) throw new Error()
    noOpen = Boolean(values['no-open'])
  } catch {
    console.error('参数无效，请使用 --port 指定 1 到 65535 的整数端口。\n' + help)
    process.exitCode = 1
    return
  }

  const origin = new URL('http://localhost:' + port).origin
  const home = process.env.FRIDAY_CHAT_HOME || resolve(homedir(), '.friday-chat')
  const assets = fileURLToPath(new URL('../apps/pwa/dist', import.meta.url))
  try {
    const cwd = process.cwd()
    // A desktop launcher may inherit the OS root, which is not a Body workspace.
    if (cwd === parse(cwd).root) process.chdir(homedir())
    const { ticket, binding } = browserLink(home)
    const url = origin + '/#/link?ticket=' + ticket
    const bridgeEnv = {
      FRIDAY_BEING_GROUP_BRIDGE_URL: origin + '/local/v1/group-bridge',
      FRIDAY_BEING_GROUP_BRIDGE_TOKEN: groupBridgeSecret(home),
      FRIDAY_BEING_GROUP_BRIDGE_BEING:
        process.env.FRIDAY_BEING_GROUP_BRIDGE_BEING || 'Friday',
      FRIDAY_BEING_GROUP_POLL_MS: '1000',
    }
    const runtime = await ensureRuntime(homedir(), () => {
      const worker = fileURLToPath(new URL('./being.mjs', import.meta.url))
      spawn(process.execPath, [worker, 'serve'], {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, ...bridgeEnv },
      }).unref()
    })
    if (!(await runtime.call({ op: 'hasChannels' }))) throw Error('NO_CHANNEL_ADAPTER')
    const host = await startChat(
      {
        HOST: '127.0.0.1',
        PORT: port,
        FRIDAY_CHAT_ORIGIN: origin,
        FRIDAY_PERSONAL: '1',
        FRIDAY_DB: resolve(home, 'messages.db'),
        FRIDAY_RELAY:
          process.env.FRIDAY_RELAY ||
          (await runtime.call({ op: 'relay', path: resolve(home, 'messages.db') })),
      },
      assets,
      {
        binding,
        runtime,
        managedChannels: true,
        localRelay: !process.env.FRIDAY_RELAY,
      },
    )
    function stop() {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
      void host.close().catch(() => {
        console.error('Friday Chat 未能正常关闭。')
        process.exitCode = 1
      })
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    if (noOpen)
      console.log(`请在两分钟内打开本机配对链接，请勿分享。\n${url}\n按 Ctrl+C 停止服务。`)
    else console.log(`Friday Chat 已启动，访问 ${origin}，按 Ctrl+C 停止服务。`)
    if (!noOpen) openBrowser(url)
  } catch (error) {
    console.error(
      ['NO_CHANNEL_ADAPTER', 'BAD_REQUEST'].includes((error as Error).message)
        ? '当前 Being Runtime 缺少加密通道。请在任务结束后执行 friday-being shutdown，再启动 friday-chat。'
        : (error as NodeJS.ErrnoException)?.code === 'EADDRINUSE'
          ? `端口 ${port} 已被占用，请用 friday-chat --port ${port === '8081' ? '8082' : '8081'} 切换端口。`
          : 'Friday Chat 启动失败，请检查 应用文件和本地数据目录的权限。',
    )
    process.exitCode = 1
  }
}

await main()
