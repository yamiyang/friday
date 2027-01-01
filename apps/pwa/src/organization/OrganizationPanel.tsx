import { Column, component, Paint, Row, signal, View } from '@kinyo/ui'
import type { OrganizationMember } from '../../../../server/organization'
import { Button, Heading, Txt } from '../components/ui'
import { postPersonal } from '../personal'
import { palette } from '../theme'
import { drag, rowHeight } from './drag'

type Candidate = Pick<OrganizationMember, 'id' | 'kind' | 'name'>

function tree(members: readonly OrganizationMember[], parent: string | null, level = 0) {
  const rows: { member: OrganizationMember; level: number }[] = []
  for (const member of members) {
    if (member.parent === parent)
      rows.push({ member, level }, ...tree(members, member.id, level + 1))
  }
  return rows
}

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
    const pointer = drag(
      (id, parent) => {
        void update({ op: 'move', id, parent })
      },
      (id) => {
        active.value = id
      },
    )
    return ({ candidates }) => {
      const c = palette.value
      const roster = members.value
      const rows = tree(roster, null)
      const visible = rows.map(({ member }) => member)
      const selected = roster.find(({ id }) => id === active.value)
      const manager = roster.find(({ id }) => id === selected?.parent)
      const peers = roster.filter(
        ({ id, parent }) => id !== selected?.id && parent === selected?.parent,
      )
      const reports = roster.filter(({ parent }) => parent === selected?.id)
      const available = candidates.filter(
        ({ id, kind }) =>
          !roster.some((member) => member.id === (kind === 'human' ? 'human:' + id : id)),
      )
      return (
        <Column className="gap-3">
          <Row className="items-center gap-2">
            <Txt muted flex={1}>
              把成员拖到直属上级所在的行。
            </Txt>
            <Button disabled={busy.value} onClick={reload}>
              刷新组织架构
            </Button>
          </Row>
          {failed.value && <Txt>组织架构操作失败，请重试。</Txt>}
          {rows.length ? (
            <Column className="relative" backgroundColor={c.bg} borderRadius={8}>
              <Row className="items-center px-2" height={rowHeight}>
                <Txt muted>拖到这里移至顶层</Txt>
              </Row>
              {rows.map(({ member, level }) => (
                <Row
                  key={member.id}
                  className="items-center"
                  height={rowHeight}
                  paddingLeft={8 + Math.min(level, 10) * 14}
                  backgroundColor={active.value === member.id ? c.surface : c.bg}
                >
                  <Txt>{member.name + (member.kind === 'being' ? ' · Being' : ' · 人员')}</Txt>
                </Row>
              ))}
              <Paint
                className="absolute inset-0"
                render={() => {}}
                onPointerDown={({ y }) => pointer.down(visible, y)}
                onPointerUp={({ y }) => pointer.up(visible, y)}
                onPointerCancel={pointer.cancel}
              />
            </Column>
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
