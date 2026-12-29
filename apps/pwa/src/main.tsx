import { createRoot } from 'react-dom/client'
import { App } from './App'
import { createDirect } from './direct'
import './styles.css'
import './agent.css'
const root = createRoot(document.getElementById('root')!)
try {
  const direct = createDirect()
  root.render(<App direct={direct} reload={() => location.reload()} />)
} catch {
  root.render(
    <p role="alert">
      无法打开本地身份。请使用 HTTPS 或 localhost，并允许本地存储。请勿清除未备份的浏览器数据。
    </p>,
  )
}
