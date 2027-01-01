import { Column, Control, mot, Row, View } from 'motmot'
import { Image } from 'motmot-ui'
import QRCode from 'qrcode'
import { probe, type AgentConfig, type AgentInfo } from './conversation/agent'
import { Alert, Avatar, Button, Choice, CopyButton, Disclosure, Field, Txt } from './components/ui'
import { restoreIdentity, type Direct } from './direct'

export type Connection = {
  config: AgentConfig
  info: Omit<AgentInfo, 'tools'> & { tools?: string[] }
}

const Hint = ({ children }: { children: string; key?: string }) => (
  <Txt muted fontSize={12}>
    {children}
  </Txt>
)

export const Connect = mot<{ link?: Connection; onChange: (v?: Connection) => void }>(
  ({ signal, onCleanup }) => {
    const url = signal(location.origin + '/agent')
    const token = signal('')
    const failed = signal(false)
    const busy = signal(false)
    const abort = new AbortController()
    onCleanup(() => abort.abort())
    return ({ link, onChange }) => {
      if (link)
        return (
          <Column className="gap-2.5">
            <Txt fontWeight={600}>{link.info.name}</Txt>
            <Txt mono selectable fontSize={12}>
              {link.config.url}
            </Txt>
            <Txt>模型 · {link.info.model}</Txt>
            {link.info.tools && <Txt>可用工具 · {link.info.tools.join('、') || '仅对话'}</Txt>}
            <Hint>断开将清除本页的令牌和 Being 对话。</Hint>
            <Button onClick={() => onChange()}>断开连接</Button>
          </Column>
        )
      const config = { url: url.value.trim(), token: token.value.trim() }
      const ready = !!config.url && !!config.token && !busy.value
      async function submit() {
        if (!ready || busy.value) return
        failed.value = false
        busy.value = true
        try {
          const info = await probe(config, abort.signal)
          if (!abort.signal.aborted) onChange({ config, info })
        } catch {
          if (abort.signal.aborted) return
          failed.value = true
          busy.value = false
        }
      }
      return (
        <Column className="gap-3">
          <Txt>连接自己的 Friday Being 网关。请输入服务地址，或使用反向代理提供的同源地址。</Txt>
          <Field
            label="服务地址"
            value={url.value}
            disabled={busy.value}
            onChange={(value) => {
              url.value = value
            }}
            onSubmit={() => void submit()}
          />
          <Field
            label="访问令牌"
            testId="token"
            placeholder="FRIDAY_CHAT_TOKEN"
            password
            value={token.value}
            disabled={busy.value}
            onChange={(value) => {
              token.value = value
            }}
            onSubmit={() => void submit()}
          />
          <Hint>
            仅本页有效。请勿填入模型 API Key。Being 服务和模型提供方可读取发给它们的内容。
          </Hint>
          {failed.value && (
            <Alert key="alert" text="连接失败，请检查网关地址、令牌和允许的来源。" />
          )}
          <Button key="submit" tone="primary" disabled={!ready} onClick={() => void submit()}>
            {busy.value ? '验证中…' : '验证并连接'}
          </Button>
        </Column>
      )
    }
  },
)

export const Invite = mot<{ link: string }>(({ signal, onMount }) => {
  const image = signal('')
  let target = ''
  onMount(() => {
    void QRCode.toDataURL(target, { width: 380, margin: 2 }).then(
      (url) => {
        image.value = url
      },
      () => {},
    )
  })
  return ({ link }) => {
    target = link
    return (
      <Column className="gap-3">
        <Txt>分享给想聊天的人。对方打开链接后，确认添加即可开始加密私聊。</Txt>
        {image.value && (
          <Control
            key="code"
            component={Image}
            props={{ src: image.value, radius: 8, fit: 'contain' }}
            semantics={{ role: 'img', name: '邀请二维码' }}
            className="w-[190px] h-[190px]"
            alignSelf="center"
          />
        )}
        <Txt key="link" mono selectable fontSize={12} testId="invite-link">
          {link}
        </Txt>
        <CopyButton key="copy" value={link} label="复制邀请链接" />
      </Column>
    )
  }
})

export const Add = mot<{ direct: Direct; invite: string; open: (id: string) => void }>(
  ({ signal }) => {
    const typed = signal<string | undefined>(undefined)
    const alias = signal('')
    const failed = signal(false)
    return ({ direct, invite, open }) => {
      const id = typed.value ?? invite
      async function submit() {
        failed.value = false
        try {
          open(await direct.add(id, alias.value))
        } catch {
          failed.value = true
        }
      }
      return (
        <Column className="gap-3">
          <Txt>请通过可信渠道核对对方的公钥，双方需要使用同一消息中继。</Txt>
          <Field
            label="邀请链接或公钥"
            placeholder="https://… 或 npub1…"
            value={id}
            onChange={(value) => {
              typed.value = value
            }}
            onSubmit={() => void submit()}
          />
          <Field
            label="备注名"
            placeholder="可选，仅自己可见"
            maxLength={64}
            value={alias.value}
            onChange={(value) => {
              alias.value = value
            }}
            onSubmit={() => void submit()}
          />
          {failed.value && (
            <Alert key="alert" text="无法添加，请检查是否为有效的他人公钥或邀请链接。" />
          )}
          <Button
            key="submit"
            tone="primary"
            testId="add-confirm"
            disabled={!id.trim()}
            onClick={() => void submit()}
          >
            添加联系人
          </Button>
        </Column>
      )
    }
  },
)

const Restore = mot<{ reload: () => void }>(({ signal }) => {
  const secret = signal('')
  const consent = signal(false)
  const failed = signal(false)
  return ({ reload }) => {
    const ready = consent.value && !!secret.value.trim()
    function submit() {
      if (!ready) return
      try {
        restoreIdentity(secret.value)
        reload()
      } catch {
        failed.value = true
      }
    }
    return (
      <Column className="gap-3">
        <Txt>
          此操作会替换当前身份并重新载入页面。请先备份当前密钥，联系人和历史记录可能无法恢复。
        </Txt>
        <Field
          label="恢复密钥"
          placeholder="助记词或 nsec"
          password
          value={secret.value}
          onChange={(value) => {
            secret.value = value
          }}
          onSubmit={submit}
        />
        <Choice
          label="确认替换此设备上的身份"
          value={consent.value}
          onChange={(value) => {
            consent.value = value
          }}
        />
        {failed.value && <Alert key="alert" text="无效的恢复密钥" />}
        <Button key="submit" tone="danger" disabled={!ready} onClick={submit}>
          确认恢复
        </Button>
      </Column>
    )
  }
})

export const Profile = mot<{ direct: Direct; close: () => void; reload: () => void }>(
  ({ signal }) => {
    const typed = signal<string | undefined>(undefined)
    const shown = signal(false)
    const failed = signal(false)
    return ({ direct, close, reload }) => {
      const name = typed.value ?? direct.name
      async function save() {
        if (!name.trim()) return
        failed.value = false
        try {
          await direct.setName(name)
          close()
        } catch {
          failed.value = true
        }
      }
      return (
        <Column className="gap-3">
          <Row className="gap-2.5 items-center">
            <Avatar seed={direct.identity.pubkey} />
            <Txt mono selectable fontSize={12} flex={1}>
              {direct.identity.npub}
            </Txt>
            <CopyButton value={direct.identity.npub} />
          </Row>
          <Field
            label="我的昵称"
            maxLength={64}
            value={name}
            onChange={(value) => {
              typed.value = value
            }}
            onSubmit={() => void save()}
          />
          {failed.value && <Alert key="alert" text="无法保存昵称，请重试。" />}
          <Button key="save" tone="primary" disabled={!name.trim()} onClick={() => void save()}>
            保存昵称
          </Button>
          <Hint key="hint">
            身份保存在本机。清理浏览器前请离线备份恢复密钥，切勿发送给任何人或 Being。
          </Hint>
          <Button key="reveal" onClick={() => shown.update((value) => !value)}>
            {shown.value ? '隐藏恢复密钥' : '显示恢复密钥'}
          </Button>
          {shown.value && (
            // The recovery key is painted only. It never enters the page or its semantics.
            <View key="secret" semantics={{ private: true }}>
              <Txt mono selectable fontSize={12}>
                {direct.backup()}
              </Txt>
            </View>
          )}
          <Disclosure key="restore" title="恢复已有身份">
            <Restore reload={reload} />
          </Disclosure>
        </Column>
      )
    }
  },
)
