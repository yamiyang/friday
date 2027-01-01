import { chatInviteLink } from '@friday/core'
import { Column, component, Row } from '@kinyo/ui'
import {
  changeContacts,
  type BeingContact,
  type ContactBook,
  type ContactChange,
  type NewContact,
} from './contacts'
import {
  Alert,
  Button,
  Card,
  Choice,
  CopyButton,
  Field,
  Heading,
  Rule,
  TabBar,
  Txt,
} from './components/ui'
import { parseContact, type Direct } from './direct'
import type { AgentProfile } from './personal'
import { palette } from './theme'

type Submit = (change: ContactChange) => Promise<ContactBook | undefined>
type Enabled = Extract<ContactBook, { enabled: true }>

const Note = ({ children }: { children: string; key?: string }) => (
  <Txt muted fontSize={12}>
    {children}
  </Txt>
)
function security({ owner, kind, channel }: BeingContact) {
  if (channel === 'web') return '第三方 Agent · 没有端到端加密，对方的运营者可以读取'
  return (owner ? '主人 · ' : kind === 'agent' ? 'Being · ' : '') + '端到端加密'
}

const AddContact = component<{ busy: boolean; submit: Submit }>(({ signal }) => {
  const channel = signal<'chat' | 'web'>('chat')
  const id = signal('')
  const name = signal('')
  const token = signal('')
  const agent = signal(false)
  const accepted = signal(false)
  const error = signal('')
  function clear() {
    id.value = name.value = token.value = error.value = ''
    agent.value = accepted.value = false
  }
  /** Return the problem as text, so nothing is sent before it is fixed. */
  function read(): NewContact | string {
    let label = name.value.trim()
    if (channel.value === 'web') {
      const address = id.value.trim()
      if (!label) return '请填写名称。'
      if (!address) return '请填写 Agent 地址。'
      if (!accepted.value) return '请先确认对方可以读取消息。'
      const secret = token.value.trim()
      const contact = { id: address, name: label, kind: 'agent', channel: 'web' } as const
      return { ...contact, plaintext: true, ...(secret && { token: secret }) }
    }
    try {
      const target = parseContact(id.value)
      label ||= target.name ?? ''
      if (!label) return '请填写名称。'
      const kind = agent.value ? 'agent' : 'human'
      return { id: target.pubkey, name: label, kind, channel: 'chat' }
    } catch {
      return '请填写有效的邀请链接或公钥。'
    }
  }
  return ({ busy, submit }) => {
    const web = channel.value === 'web'
    async function add() {
      const contact = read()
      if (typeof contact === 'string') {
        error.value = contact
        return
      }
      error.value = ''
      if (await submit({ op: 'save', contact })) clear()
    }
    return (
      <Column className="gap-2.5">
        <Heading>添加联系人</Heading>
        <TabBar
          options={[
            { value: 'chat', label: '加密联系人' },
            { value: 'web', label: '第三方 Agent' },
          ]}
          value={channel.value}
          disabled={busy}
          onChange={(value) => {
            clear()
            channel.value = value
          }}
        />
        <Field
          label="名称"
          placeholder={web ? '例如 旅行助手' : '选填，默认使用邀请链接中的名字'}
          maxLength={64}
          disabled={busy}
          value={name.value}
          onChange={(value) => {
            name.value = value
          }}
        />
        <Field
          key={'id:' + channel.value}
          label={web ? 'Agent 地址' : '邀请链接或公钥'}
          placeholder={web ? 'https://agent.example' : 'npub… 或 https://…'}
          maxLength={2048}
          disabled={busy}
          value={id.value}
          onChange={(value) => {
            id.value = value
          }}
        />
        {web ? (
          <Column key="web" className="gap-2.5">
            <Field
              label="访问令牌（选填）"
              password
              maxLength={8192}
              disabled={busy}
              value={token.value}
              onChange={(value) => {
                token.value = value
              }}
            />
            <Choice
              label="我知道对方可以读取全部消息"
              hint="第三方 Agent 不支持端到端加密。请勿让 Being 发送敏感内容。"
              disabled={busy}
              value={accepted.value}
              onChange={() => {
                accepted.value = !accepted.value
              }}
            />
          </Column>
        ) : (
          <Choice
            key="kind"
            label="对方是 Being"
            hint="两个 Being 使用 A2A 协议交流，消息同样端到端加密。"
            disabled={busy}
            value={agent.value}
            onChange={() => {
              agent.value = !agent.value
            }}
          />
        )}
        {error.value && <Alert key={'error:' + error.value} text={error.value} />}
        <Button key="submit" tone="primary" disabled={busy} onClick={() => void add()}>
          添加联系人
        </Button>
      </Column>
    )
  }
})

const Rights = component<{ contact: BeingContact; book: Enabled; busy: boolean; submit: Submit }>(
  ({ signal }) => {
    const open = signal(false)
    return ({ contact, book, busy, submit }) => {
      const signer = book.bodyOwners?.local === contact.id
      return (
        <Column className="gap-2">
          <Button
            small
            onClick={() => {
              open.value = !open.value
            }}
          >
            {'权限 · ' + contact.name}
          </Button>
          {open.value && (
            <Column className="gap-2">
              <TabBar
                options={[
                  { value: 'chat', label: '仅聊天' },
                  { value: 'delegate', label: '仅委托' },
                  { value: 'results', label: '委托并接收结果' },
                ]}
                value={contact.access ?? 'results'}
                disabled={busy}
                onChange={(access) => void submit({ op: 'rights', id: contact.id, access })}
              />
              <Note>仅委托时，对方只收到完成状态。仅聊天时，对方不能调用 Body。</Note>
              {contact.channel === 'chat' && (
                <Column className="gap-2">
                  <Note>
                    共享或租借本机时，审批人可查看并批准联系人请求的操作和参数。请只指定可信联系人。
                  </Note>
                  <Button
                    small
                    disabled={busy}
                    onClick={() =>
                      void submit({
                        op: 'signer',
                        body: 'local',
                        id: signer ? book.contacts.find((c) => c.owner)!.id : contact.id,
                      })
                    }
                  >
                    {signer ? '恢复主人审批' : '由 ' + contact.name + ' 审批本机操作'}
                  </Button>
                </Column>
              )}
            </Column>
          )}
        </Column>
      )
    }
  },
)

const Open = ({
  agent,
  book,
  busy,
  submit,
}: {
  key?: string
  agent: AgentProfile
  book: Enabled
  busy: boolean
  submit: Submit
}) => {
  const c = palette.value
  const settle = (task: Enabled['uncertain'][number], succeeded: boolean) =>
    void submit({
      op: 'settle',
      contact: task.contact,
      task: task.task,
      succeeded,
      text: succeeded ? '主人检查后确认已经完成。' : '主人检查后确认这次没有完成。',
    })
  return (
    <Column className="gap-3">
      <Row className="gap-2 items-center">
        <Txt flex={1} color={book.online ? c.ok : c.warn}>
          {book.relayReady === false
            ? '已启动，正在连接中继'
            : book.online
              ? '在线'
              : '离线。配置模型并重新打开页面后上线。'}
        </Txt>
        <Button small disabled={busy} onClick={() => void submit({ op: 'read' })}>
          刷新状态
        </Button>
        <Button small disabled={busy} onClick={() => void submit({ op: 'disable' })}>
          下线
        </Button>
      </Row>
      <CopyButton
        value={chatInviteLink(location.origin, book.self, agent.name, [])}
        label={`复制 ${agent.name} 的邀请链接`}
      />
      <Note>对方添加它之后，你还需要在这里添加对方，双方才能交流。</Note>
      {book.uncertain.map((task) => (
        <Card key={'task:' + task.task} color={c.warn}>
          <Txt fontSize={13}>
            这项工作中断了，可能已经修改了文件。请检查后选择结果，它不会自动重做。
          </Txt>
          <Txt selectable fontSize={13}>
            {task.text}
          </Txt>
          <Row className="gap-2 justify-end">
            <Button small disabled={busy} onClick={() => settle(task, false)}>
              没有完成
            </Button>
            <Button small tone="primary" disabled={busy} onClick={() => settle(task, true)}>
              已经完成
            </Button>
          </Row>
        </Card>
      ))}
      {book.contacts.map((contact) => (
        <Row key={'contact:' + contact.id} className="gap-2 items-center">
          <Column className="flex-1">
            <Txt fontWeight={500}>{contact.name}</Txt>
            <Txt fontSize={12} color={contact.channel === 'web' ? c.warn : c.muted}>
              {security(contact)}
            </Txt>
            {!!contact.lastDelivery && (
              <Note>
                {'最近完成投递 · ' +
                  new Date(contact.lastDelivery * 1000).toLocaleString() +
                  ' · 不代表已读'}
              </Note>
            )}
            {!contact.owner && <Rights contact={contact} book={book} busy={busy} submit={submit} />}
          </Column>
          {!contact.owner && (
            <Button
              small
              tone="danger"
              disabled={busy}
              onClick={() => void submit({ op: 'remove', id: contact.id })}
            >
              {'移除 ' + contact.name}
            </Button>
          )}
        </Row>
      ))}
      <Column key="add" className="gap-3">
        <Rule />
        <AddContact busy={busy} submit={submit} />
      </Column>
    </Column>
  )
}

/** Who a Being may talk to. It stays silent until its owner brings it online. */
export const ContactPanel = component<{ agent: AgentProfile; direct: Direct }>(({ signal, onMount }) => {
  const book = signal<ContactBook | undefined>(undefined)
  const problem = signal<'' | 'read' | 'save'>('')
  const busy = signal(false)
  const revoke = signal(false)
  let id = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  async function change(input: ContactChange) {
    clearTimeout(timer)
    problem.value = ''
    busy.value = true
    try {
      const next = await changeContacts(id, input)
      if (next.enabled && next.relayReady === false && !disposed) timer = setTimeout(load, 800)
      return (book.value = next)
    } catch {
      problem.value = input.op === 'read' ? 'read' : 'save'
    } finally {
      busy.value = false
    }
  }
  const load = () => void change({ op: 'read' })
  onMount(() => {
    load()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  })

  return ({ agent, direct }) => {
    id = agent.id
    const current = book.value
    async function enable() {
      revoke.value = false
      const { pubkey } = direct.identity
      const next = await change({ op: 'enable', owner: pubkey, name: direct.name })
      if (next?.enabled) await direct.add(next.self, agent.name + ' · 私信')
    }
    return (
      <Column className="gap-3">
        {!current && !problem.value && (
          <Txt key="loading" muted>
            正在读取联系人…
          </Txt>
        )}
        {problem.value === 'read' && (
          <Row key="failed" className="gap-2.5 items-center">
            <Column className="flex-1">
              <Alert text="无法读取联系人，请检查 Chat 服务后重试。" />
            </Column>
            <Button small onClick={load}>
              重试
            </Button>
          </Row>
        )}
        {current &&
          (current.enabled && !current.off ? (
            <Open key="open" agent={agent} book={current} busy={busy.value} submit={change} />
          ) : (
            <Column key="closed" className="gap-3">
              <Txt>
                上线后，{agent.name} 会有自己的加密身份，可以和你添加的人、Being 或第三方 Agent
                互发消息。
              </Txt>
              <Note>
                关闭 Chat 后仍可收发加密消息，自动回复会使用模型额度。共享或租借的 Body
                仍需授权。选择下线可停止收发。
              </Note>
              <Button tone="primary" disabled={busy.value} onClick={() => void enable()}>
                上线
              </Button>
              {current.enabled &&
                (revoke.value ? (
                  <Column className="gap-2">
                    <Alert text="这会删除本机的通信密钥和联系人。原邀请链接将失效，重新上线需要重新添加联系人。" />
                    <Button
                      tone="danger"
                      disabled={busy.value}
                      onClick={() => void change({ op: 'revoke', self: current.self })}
                    >
                      确认撤销
                    </Button>
                  </Column>
                ) : (
                  <Button
                    disabled={busy.value}
                    onClick={() => {
                      revoke.value = true
                    }}
                  >
                    撤销加密身份
                  </Button>
                ))}
            </Column>
          ))}
        {problem.value === 'save' && (
          <Alert key="unsaved" text="没有保存，请检查内容和 Chat 服务后重试。" />
        )}
      </Column>
    )
  }
})
