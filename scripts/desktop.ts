#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { resolve, dirname } from 'node:path'
import { realpathSync, statSync } from 'node:fs'
import { readCatalog } from '../apps/bridge/src/capabilities'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { desktopLink, browserLink } from '../server/agent-link'
import { startChat } from '../server/host'

const help = `用法：friday-chat [--port 端口] [--no-open] [--workspace 目录] [--trust] [--help]

  --port    设置本地端口（默认 8080，也可设置 PORT）
  --no-open 启动后不自动打开浏览器
  --workspace  给已配对浏览器的所有 Agent 指定共享工作区，默认各自独立
  --trust   完全信任本次启动的本机操作，终端命令可访问工作区以外的文件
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
  let workspace: string | undefined
  let trust: boolean
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        port: { type: 'string' },
        workspace: { type: 'string' },
        trust: { type: 'boolean' },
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
    trust = Boolean(values.trust)
    if (values.workspace !== undefined) {
      workspace = realpathSync(values.workspace)
      if (dirname(workspace) === workspace || !statSync(workspace).isDirectory()) throw Error()
    }
  } catch {
    console.error('参数无效，请检查工作区目录或使用 --port 指定 1 到 65535 的整数端口。\n' + help)
    process.exitCode = 1
    return
  }

  const origin = new URL('http://localhost:' + port).origin
  const home = process.env.FRIDAY_CHAT_HOME || resolve(homedir(), '.friday-chat')
  const assets = fileURLToPath(new URL('../apps/pwa/dist', import.meta.url))
  try {
    const link = desktopLink(homedir(), home, process.env, process.platform)
    const { ticket, binding } = link
      ? { ticket: link.ticket, binding: link.agent }
      : browserLink(home)
    const url = origin + '/#/link?ticket=' + ticket
    const catalog = readCatalog(home)
    const local = { exec: (process.env.FRIDAY_LOCAL_EXEC ?? '1') === '1', trust, workspace }
    const host = await startChat(
      {
        HOST: '127.0.0.1',
        PORT: port,
        FRIDAY_CHAT_ORIGIN: origin,
        FRIDAY_PERSONAL: '1',
        FRIDAY_DB: resolve(home, 'messages.db'),
      },
      assets,
      { agent: link?.agent, binding, catalog, local },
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
    if (trust) console.log('完全信任模式已开启，本机命令和文件操作无需确认。')
    if (noOpen)
      console.log(`请在两分钟内打开本机配对链接，请勿分享。\n${url}\n按 Ctrl+C 停止服务。`)
    else console.log(`Friday Chat 已启动，访问 ${origin}，按 Ctrl+C 停止服务。`)
    if (!noOpen) openBrowser(url)
  } catch (error) {
    console.error(
      (error as NodeJS.ErrnoException)?.code === 'EADDRINUSE'
        ? `端口 ${port} 已被占用，请用 friday-chat --port ${port === '8081' ? '8082' : '8081'} 切换端口。`
        : 'Friday Chat 启动失败，请检查 capabilities.json、应用文件和本地数据目录的权限。',
    )
    process.exitCode = 1
  }
}

await main()
