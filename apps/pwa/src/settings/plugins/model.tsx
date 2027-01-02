import { Column, component, Link, Row } from '@kinyo/ui'
import { z } from 'zod'
import { Alert, Button, Card, Field, Txt } from '../../components/ui'
import { loadPersonal, request, type AgentProfile, type PersonalState } from '../../personal'
import { themeOf } from '../../theme'
import type { SettingsPlugin } from '../plugin'

const providerInfo = z.object({
  id: z.string(),
  label: z.string(),
  title: z.string(),
  description: z.string(),
  origin: z.url(),
})
const accountInfo = z.object({ provider: z.string(), id: z.string(), label: z.string() })
const selectionInfo = z.object({ provider: z.string(), account: z.string(), model: z.string() })
const profileInfo = z.object({ baseURL: z.string(), model: z.string() })
const overviewSchema = z.object({
  providers: z.array(providerInfo),
  accounts: z.array(accountInfo),
  profile: profileInfo.nullable(),
})
const agentSchema = z.object({
  providers: z.array(providerInfo),
  accounts: z.array(accountInfo),
  selection: selectionInfo.nullable(),
})
const modelList = z.object({ models: z.array(z.string()) })
const login = z.object({ url: z.url() })

type ProviderInfo = z.infer<typeof providerInfo>
type AccountInfo = z.infer<typeof accountInfo>
type Selection = z.infer<typeof selectionInfo>
type Overview = z.infer<typeof overviewSchema>

function call(input: Record<string, unknown>) {
  return request('plugins/model', input)
}

function validEndpoint(value: string) {
  if (!/^https?:\/\/[^\s/?#\\]+(?:\/[^\s?#\\]*)?$/i.test(value) || !URL.canParse(value))
    return false
  const url = new URL(value)
  return (
    !url.username &&
    !url.password &&
    (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
}

function ProviderCard({
  provider,
  accounts,
  busy,
  url,
  onLogin,
  onDisconnect,
}: {
  key?: string
  provider: ProviderInfo
  accounts: AccountInfo[]
  busy: boolean
  url?: string
  onLogin: () => void
  onDisconnect: (account: string) => void
}) {
  return (
    <Card>
      <Column className="gap-2">
        <Txt fontWeight={600}>{provider.title}</Txt>
        <Txt muted fontSize="xs">
          {provider.description}
        </Txt>
        <Row className="gap-2">
          <Button small disabled={busy} onClick={onLogin}>
            {'Continue with ' + provider.label}
          </Button>
        </Row>
        {url && (
          <Link
            href={url}
            text={'打开 ' + provider.label + ' 授权页面'}
            theme={themeOf('field')}
          />
        )}
        {accounts
          .filter((account) => account.provider === provider.id)
          .map(({ id, label }) => (
            <Row key={id} className="gap-2">
              <Button small disabled={busy} onClick={() => onDisconnect(id)}>
                {'断开 ' + label}
              </Button>
            </Row>
          ))}
      </Column>
    </Card>
  )
}

const ModelAgent = component<{
  agent: AgentProfile
  onChange: (state: PersonalState) => void
}>(({ signal }) => {
  const state = signal<z.infer<typeof agentSchema> | undefined>(undefined)
  const active = signal<{ provider: string; account: string; models: string[] } | undefined>(
    undefined,
  )
  const url = signal<{ provider: string; url: string } | undefined>(undefined)
  const busy = signal(false)
  const error = signal('')
  function perform(work: () => Promise<void>) {
    busy.value = true
    error.value = ''
    void work()
      .catch(() => {
        error.value = '订阅账号连接或设置失败，请检查授权后重试。'
      })
      .finally(() => {
        busy.value = false
      })
  }
  async function load(agent: AgentProfile) {
    state.value = agentSchema.parse(await call({ op: 'agent', agent: agent.id }))
  }
  return ({ agent, onChange }) => {
    const selected: Selection | undefined = state.value?.selection ?? undefined
    return (
      <Column className="gap-2">
        <Txt fontWeight={600}>订阅账号</Txt>
        {state.value === undefined ? (
          <Button small disabled={busy.value} onClick={() => perform(() => load(agent))}>
            查看订阅账号
          </Button>
        ) : (
          state.value.providers.map((provider) => (
            <Card key={provider.id}>
              <Column className="gap-2">
                <Txt fontWeight={600}>{provider.title}</Txt>
                <Txt muted fontSize="xs">
                  {selected?.provider === provider.id
                    ? '当前模型 · ' + selected.model
                    : provider.description}
                </Txt>
                <Row className="gap-2">
                  <Button small disabled={busy.value} onClick={() => perform(() => load(agent))}>
                    刷新账号
                  </Button>
                  <Button
                    small
                    disabled={busy.value}
                    onClick={() =>
                      perform(async () => {
                        const next = login.parse(
                          await call({ op: 'login', provider: provider.id }),
                        ).url
                        if (new URL(next).origin !== provider.origin) throw Error('PLAN_ORIGIN')
                        url.value = { provider: provider.id, url: next }
                      })
                    }
                  >
                    {'Continue with ' + provider.label}
                  </Button>
                </Row>
                {url.value?.provider === provider.id && (
                  <Link
                    href={url.value.url}
                    text={'打开 ' + provider.label + ' 授权页面'}
                    theme={themeOf('field')}
                  />
                )}
                {state.value!.accounts
                  .filter((account) => account.provider === provider.id)
                  .map(({ id, label }) => (
                    <Row key={id} className="gap-2">
                      <Button
                        small
                        disabled={busy.value}
                        onClick={() =>
                          perform(async () => {
                            const models = modelList.parse(
                              await call({ op: 'models', provider: provider.id, account: id }),
                            ).models
                            active.value = { provider: provider.id, account: id, models }
                          })
                        }
                      >
                        {label +
                          (selected?.provider === provider.id && selected.account === id
                            ? ' · 当前账号'
                            : '')}
                      </Button>
                      <Button
                        small
                        disabled={busy.value}
                        onClick={() =>
                          perform(async () => {
                            await call({ op: 'disconnect', provider: provider.id, account: id })
                            active.value = undefined
                            await load(agent)
                            onChange(await loadPersonal())
                          })
                        }
                      >
                        断开账号
                      </Button>
                    </Row>
                  ))}
                {active.value?.provider === provider.id &&
                  active.value.models.map((model) => (
                    <Button
                      key={model}
                      small
                      disabled={busy.value}
                      onClick={() =>
                        perform(async () => {
                          await call({
                            op: 'select',
                            agent: agent.id,
                            provider: provider.id,
                            account: active.value!.account,
                            model,
                          })
                          active.value = undefined
                          await load(agent)
                          onChange(await loadPersonal())
                        })
                      }
                    >
                      {model}
                    </Button>
                  ))}
                {selected?.provider === provider.id && (
                  <Button
                    small
                    disabled={busy.value}
                    onClick={() =>
                      perform(async () => {
                        await call({ op: 'clear', agent: agent.id })
                        await load(agent)
                        onChange(await loadPersonal())
                      })
                    }
                  >
                    恢复默认模型
                  </Button>
                )}
              </Column>
            </Card>
          ))
        )}
        {error.value && <Alert text={error.value} />}
      </Column>
    )
  }
})

const ModelScreen = component<{ onChange: (state: PersonalState) => void }>(
  ({ signal, onMount }) => {
    const overview = signal<Overview | undefined>(undefined)
    const url = signal<string | undefined>(undefined)
    const name = signal<string | undefined>(undefined)
    const key = signal('')
    const link = signal<{ provider: string; url: string } | undefined>(undefined)
    const busy = signal(false)
    const error = signal('')
    let alive = true
    function perform(work: () => Promise<void>) {
      busy.value = true
      error.value = ''
      void work()
        .catch(() => {
          error.value = '模型设置或账号连接失败，请检查后重试。'
        })
        .finally(() => {
          busy.value = false
        })
    }
    async function load() {
      overview.value = overviewSchema.parse(await call({ op: 'overview' }))
    }
    async function refresh(onChange: (state: PersonalState) => void) {
      await load()
      onChange(await loadPersonal())
    }
    onMount(() => {
      void load().catch(() => {
        if (alive) error.value = '模型设置或账号连接失败，请检查后重试。'
      })
      return () => {
        alive = false
      }
    })
    return ({ onChange }) => {
      const profile = overview.value?.profile
      const address = url.value ?? profile?.baseURL ?? ''
      const modelName = name.value ?? profile?.model ?? ''
      const needsKey = !profile || address.trim() !== profile.baseURL
      function submit() {
        const baseURL = address.trim()
        const apiKey = key.value.trim()
        if (!validEndpoint(baseURL)) {
          error.value =
            '请填写有效的 Base URL。仅本机地址可使用 HTTP，请勿在地址中包含密钥或查询参数。'
          return
        }
        if ((needsKey && !apiKey) || /[^!-~]/.test(apiKey)) {
          error.value = '请填写有效的 API Key，密钥中不能包含空格。'
          return
        }
        if (!modelName.trim()) {
          error.value = '请填写模型名称。'
          return
        }
        perform(async () => {
          await call({
            op: 'save-profile',
            baseURL,
            model: modelName.trim(),
            ...(apiKey && { apiKey }),
          })
          key.value = ''
          url.value = undefined
          name.value = undefined
          await refresh(onChange)
        })
      }
      return (
        <Column className="gap-3">
          <Txt fontWeight={600}>默认模型</Txt>
          <Txt>支持 OpenAI 兼容接口。未选择订阅账号的 Being 使用此模型。</Txt>
          <Field
            label="Base URL"
            testId="base-url"
            placeholder="https://api.openai.com/v1"
            maxLength={2048}
            disabled={busy.value}
            value={address}
            onChange={(value) => {
              key.value = ''
              url.value = value
            }}
            onSubmit={submit}
          />
          <Field
            label="API Key"
            testId="model-key"
            placeholder={needsKey ? '粘贴模型服务商提供的密钥' : '已保存，留空沿用原密钥'}
            password
            maxLength={8192}
            disabled={busy.value}
            value={key.value}
            onChange={(value) => {
              key.value = value
            }}
            onSubmit={submit}
          />
          <Field
            label="模型名称"
            testId="model-name"
            placeholder="例如 gpt-4.1-mini"
            maxLength={256}
            disabled={busy.value}
            value={modelName}
            onChange={(value) => {
              name.value = value
            }}
            onSubmit={submit}
          />
          <Txt muted fontSize="xs">
            密钥保存在本机 Friday Being 的私有文件中，不会回显。
          </Txt>
          <Button tone="primary" testId="save-model" disabled={busy.value} onClick={submit}>
            {busy.value ? '保存中…' : '保存并启用'}
          </Button>
          {profile && (
            <Button
              tone="danger"
              disabled={busy.value}
              onClick={() =>
                perform(async () => {
                  await call({ op: 'clear-profile' })
                  url.value = undefined
                  name.value = undefined
                  key.value = ''
                  await refresh(onChange)
                })
              }
            >
              清除默认模型
            </Button>
          )}
          <Txt fontWeight={600}>订阅账号</Txt>
          {overview.value === undefined
            ? null
            : overview.value.providers.map((provider) => (
                <ProviderCard
                  key={provider.id}
                  provider={provider}
                  accounts={overview.value!.accounts}
                  busy={busy.value}
                  url={link.value?.provider === provider.id ? link.value.url : undefined}
                  onLogin={() =>
                    perform(async () => {
                      const next = login.parse(
                        await call({ op: 'login', provider: provider.id }),
                      ).url
                      if (new URL(next).origin !== provider.origin) throw Error('PLAN_ORIGIN')
                      link.value = { provider: provider.id, url: next }
                    })
                  }
                  onDisconnect={(account) =>
                    perform(async () => {
                      await call({ op: 'disconnect', provider: provider.id, account })
                      await refresh(onChange)
                    })
                  }
                />
              ))}
          {error.value && <Alert text={error.value} />}
        </Column>
      )
    }
  },
)

export const modelPlugin: SettingsPlugin = {
  id: 'model',
  label: '模型',
  screen: (props) => <ModelScreen {...props} />,
  agent: (props) => <ModelAgent {...props} />,
}
