import { Column, component, Row, signal } from '@kinyo/ui'
import type { OrganizationMember } from '../../../../server/organization'
import { Avatar, Button, Heading, Txt } from '../components/ui'
import { agentSeed, postPersonal } from '../personal'
import { viewport } from '../theme'
import { TreeDiagram } from './TreeDiagram'

type Owner = { key: string; name: string }
type Being = Pick<OrganizationMember, 'id' | 'name'>

function rosterOf(owner: Owner, beings: readonly Being[], saved: readonly OrganizationMember[]) {
  const root = {
    id: 'owner',
    name: owner.name,
    kind: 'human' as const,
    address: 'human:' + owner.key,
    parent: null,
  }
  const existing = saved.filter(({ id }) => id !== root.id)
  return [
    root,
    ...existing.map((member) => ({ ...member, parent: member.parent ?? root.id })),
    ...beings
      .filter((being) => !existing.some((member) => member.id === being.id))
      .map((being) => ({ ...being, kind: 'being' as const, address: null, parent: root.id })),
  ]
}

export const OrganizationPanel = component<{ owner: Owner; beings: readonly Being[] }>(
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
    let identity: Owner
    const reload = () => update({ op: 'list', owner: identity })
    onMount(() => {
      void reload()
    })
    return ({ owner, beings }) => {
      identity = owner
      const roster = rosterOf(owner, beings, members.value)
      const selected = roster.find(({ id }) => id === active.value)
      const manager = roster.find(({ id }) => id === selected?.parent)
      const peers = roster.filter(
        ({ id, parent }) => id !== selected?.id && parent === selected?.parent,
      )
      const reports = roster.filter(({ parent }) => parent === selected?.id)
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
          <TreeDiagram
            width={Math.max(1, Math.min(viewport.value.width - 64, 1160))}
            maxHeight={Math.max(1, viewport.value.height - 240)}
            renderMarker={(id, size) => {
              const member = roster.find((item) => item.id === id)!
              const seed =
                member.kind === 'being' ? agentSeed(id) : (member.address ?? 'human:' + id).slice('human:'.length)
              return <Avatar seed={seed} size={size} shape={member.kind === 'being' ? 'square' : 'circle'} />
            }}
            members={roster.map((member) => ({
              ...member,
              label:
                member.name +
                (member.id === 'owner'
                  ? ' · 我'
                  : member.kind === 'being'
                    ? ' · Being'
                    : ' · 人员'),
            }))}
            selected={active.value}
            onSelect={(id) => {
              active.value = id
            }}
            onMove={(id, parent) => {
              void update({ op: 'move', id, parent })
            }}
          />
          {selected && (
            <Column className="gap-1">
              <Heading>{selected.name}</Heading>
              <Txt>{'直属上级 ' + (manager?.name ?? '无')}</Txt>
              <Txt>{'平级 ' + (peers.map(({ name }) => name).join('、') || '无')}</Txt>
              <Txt>{'直属下属 ' + (reports.map(({ name }) => name).join('、') || '无')}</Txt>
            </Column>
          )}
        </Column>
      )
    }
  },
)
