import { Column, component, Row, signal, View } from '@kinyo/ui'
import type { OrganizationMember } from '../../../../server/organization'
import { Button, Heading, Txt } from '../components/ui'
import { postPersonal } from '../personal'
import { viewport } from '../theme'
import { TreeDiagram } from './TreeDiagram'

type Candidate = Pick<OrganizationMember, 'id' | 'kind' | 'name'>

export const OrganizationPanel = component<{ candidates: readonly Candidate[] }>(
  ({ onMount, onCleanup }) => {
    const lifetime = new AbortController()
    onCleanup(() => lifetime.abort())
    const members = signal<OrganizationMember[]>([])
    const active = signal<string | undefined>(undefined)
    const failed = signal(false)
    const busy = signal(false)

    async function update(input: object) {
      busy.value = true
      failed.value = false
      try {
        const response = await postPersonal('organization', input, lifetime.signal)
        if (!response.ok) throw Error('ORGANIZATION_UNAVAILABLE')
        const data = (await response.json()) as { members: OrganizationMember[] }
        members.value = data.members
      } catch {
        failed.value = true
      } finally {
        busy.value = false
      }
    }
    const reload = () => update({ op: 'list' })
    onMount(() => {
      void reload()
    })
    return ({ candidates }) => {
      const roster = members.value
      const selected = roster.find(({ id }) => id === active.value)
      const manager = roster.find(({ id }) => id === selected?.parent)
      const peers = roster.filter(
        ({ id, parent }) => id !== selected?.id && parent === selected?.parent,
      )
      const reports = roster.filter(({ parent }) => parent === selected?.id)
      const available = candidates.filter(
        ({ id, kind }) =>
          !roster.some((member) =>
            kind === 'human' ? member.address === 'human:' + id : member.id === id,
          ),
      )
      return (
        <Column className="gap-3">
          <Row className="items-center gap-2">
            <Txt muted flex={1}>
              将成员卡片拖到新的直属上级卡片上。
            </Txt>
            <Button disabled={busy.value} onClick={reload}>
              刷新组织架构
            </Button>
          </Row>
          {failed.value && <Txt>组织架构操作失败，请重试。</Txt>}
          {roster.length ? (
            <TreeDiagram
              width={Math.max(1, Math.min(viewport.value.width - 64, 580))}
              members={roster.map((member) => ({
                ...member,
                label: member.name + (member.kind === 'being' ? ' · Being' : ' · 人员'),
              }))}
              selected={active.value}
              onSelect={(id) => {
                active.value = id
              }}
              onMove={(id, parent) => {
                void update({ op: 'move', id, parent })
              }}
            />
          ) : (
            <Txt muted>组织中还没有成员。</Txt>
          )}
          {selected && (
            <Column className="gap-1">
              <Heading>{selected.name}</Heading>
              <Txt>{'直属上级 ' + (manager?.name ?? '无')}</Txt>
              <Txt>{'平级 ' + (peers.map(({ name }) => name).join('、') || '无')}</Txt>
              <Txt>{'直属下属 ' + (reports.map(({ name }) => name).join('、') || '无')}</Txt>
            </Column>
          )}
          {available.length > 0 && (
            <Column className="gap-2">
              <Heading>添加成员</Heading>
              {available.map((candidate) => (
                <View key={candidate.id}>
                  <Button disabled={busy.value} onClick={() => update({ op: 'add', ...candidate })}>
                    {'添加 ' + candidate.name}
                  </Button>
                </View>
              ))}
            </Column>
          )}
        </Column>
      )
    }
  },
)
