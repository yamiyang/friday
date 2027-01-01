import { Column, component, Link, Row } from '@kinyo/ui'
import { z } from 'zod'
import { Alert, Button, Card, Txt } from './components/ui'
import {
  loadPersonal,
  loadPlanAccounts,
  loadPlanProviders,
  request,
  type AgentProfile,
  type PersonalState,
  type PlanProviderInfo,
  type PlanSelection,
} from './personal'
import { themeOf } from './theme'

const modelList = z.object({ models: z.array(z.string()) })
const login = z.object({ url: z.url() })

export const PlanSettings = component<{
  agent: AgentProfile
  selected?: PlanSelection
  update: (state: PersonalState) => void
}>(({ signal }) => {
  const providers = signal<PlanProviderInfo[] | undefined>(undefined)
  const accounts = signal<Awaited<ReturnType<typeof loadPlanAccounts>> | undefined>(undefined)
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
  async function load() {
    providers.value = await loadPlanProviders()
    accounts.value = await loadPlanAccounts()
  }
  async function refresh() {
    accounts.value = await loadPlanAccounts()
  }
  return ({ agent, selected, update }) => (
    <Column className="gap-2">
      <Txt fontWeight={600}>订阅账号</Txt>
      {providers.value === undefined ? (
        <Button small disabled={busy.value} onClick={() => perform(load)}>
          查看订阅账号
        </Button>
      ) : (
        providers.value.map((provider) => (
          <Card key={provider.id}>
            <Column className="gap-2">
              <Txt fontWeight={600}>{provider.title}</Txt>
              <Txt muted fontSize={12}>
                {selected?.provider === provider.id
                  ? '当前模型 · ' + selected.model
                  : provider.description}
              </Txt>
              <Row className="gap-2">
                <Button small disabled={busy.value} onClick={() => perform(refresh)}>
                  刷新账号
                </Button>
                <Button
                  small
                  disabled={busy.value}
                  onClick={() =>
                    perform(async () => {
                      const next = login.parse(
                        await request('plans', { op: 'login', provider: provider.id }),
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
              {accounts.value
                ?.filter((account) => account.provider === provider.id)
                .map(({ id, label }) => (
                  <Row key={id} className="gap-2">
                    <Button
                      small
                      disabled={busy.value}
                      onClick={() =>
                        perform(async () => {
                          const models = modelList.parse(
                            await request('plans', {
                              op: 'models',
                              provider: provider.id,
                              account: id,
                            }),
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
                          await request('plans', {
                            op: 'disconnect',
                            provider: provider.id,
                            account: id,
                          })
                          active.value = undefined
                          await refresh()
                          update(await loadPersonal())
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
                        await request('plans', {
                          op: 'select',
                          agent: agent.id,
                          provider: provider.id,
                          account: active.value!.account,
                          model,
                        })
                        active.value = undefined
                        update(await loadPersonal())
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
                      await request('plans', { op: 'clear', agent: agent.id })
                      update(await loadPersonal())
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
})
