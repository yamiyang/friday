import { RefreshCw } from 'lucide'
import { component, Row } from '@kinyo/ui'
import type { Chat } from '../../model'
import { agentSeed } from '../../personal'
import { Page, pagesOf } from './Cards'
import { Dialog } from '../../components/Dialog'
import { Alert, Avatar, Button, IconButton, Line, TabBar, Txt } from '../../components/ui'

/** The page somebody designs with cards. Chat adds nothing to it but a name and the tabs. */
export const CardPanel = component<{ chat: Chat; onClose: () => void }>(({ signal, onMount }) => {
  const page = signal('')
  const status = signal<'loading' | 'failed' | 'ready'>('ready')
  let chat: Chat
  let closed = false

  async function refresh() {
    status.value = 'loading'
    try {
      await chat.refreshBoards()
      if (!closed) status.value = 'ready'
    } catch {
      if (!closed) status.value = 'failed'
    }
  }
  onMount(() => {
    if (chat.profileOf()) void refresh()
    return () => {
      closed = true
    }
  })

  return (props) => {
    chat = props.chat
    const id = chat.selected.value!
    const profile = chat.profileOf()
    const boards = chat.boardsOf(id)
    const pages = pagesOf(boards)
    const current = pages.includes(page.value) ? page.value : pages[0]
    return (
      <Dialog title="主页" wide onClose={props.onClose}>
        <Row className="gap-2.5 items-center">
          <Avatar seed={profile ? agentSeed(id) : id} size={38} shape={profile ? 'square' : 'circle'} />
          <Line flex={1} weight={600}>
            {(profile ?? chat.peerOf())!.name}
          </Line>
          {profile && (
            <IconButton
              icon={RefreshCw}
              size={16}
              label="刷新主页"
              disabled={status.value === 'loading'}
              onClick={() => void refresh()}
            />
          )}
        </Row>
        {pages.length > 1 && (
          <TabBar
            key="tabs"
            options={pages.map((name) => ({ value: name, label: name }))}
            value={current!}
            onChange={(name) => {
              page.value = name
            }}
          />
        )}
        {status.value === 'failed' && (
          <Row key="failed" className="gap-2.5 items-center justify-between">
            <Alert text="读取失败，请重试。" />
            <Button small onClick={() => void refresh()}>
              重试
            </Button>
          </Row>
        )}
        {current ? (
          <Page key={'page:' + current} boards={boards!} name={current} />
        ) : (
          <Txt key="none" muted>
            暂无内容
          </Txt>
        )}
      </Dialog>
    )
  }
})
