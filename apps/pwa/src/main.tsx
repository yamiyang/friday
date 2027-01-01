import { Column } from '@kinyo/ui'
import { Dialogs, Main } from './App'
import { Alert } from './components/ui'
import { createDirect } from './direct'
import { mountCanvases } from './host'
import { createShell } from './model'

try {
  const shell = createShell(createDirect(), location.reload.bind(location))
  const unmount = mountCanvases(<Main shell={shell} />, <Dialogs shell={shell} />)
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return
    unmount()
    shell.dispose()
  })
} catch {
  mountCanvases(
    <Column className="p-6">
      <Alert text="无法打开本地身份。请使用 HTTPS 或 localhost，并允许本地存储。请勿清除未备份的浏览器数据。" />
    </Column>,
    undefined,
  )
}
