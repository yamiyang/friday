import { Column, component, signal } from '@kinyo/ui'
import { Alert, Button, Choice, CopyButton, Field, Txt } from './components/ui'
import { createGroup, groupSessionSummary, type GroupSummary, type NewGroupMember } from './groups'
import type { Chat } from './model'

export const NewGroupDialog = component<{ chat: Chat }>(({ signal: local }) => {
  const title = local('')
  const selected = local<string[]>([])
  const busy = local(false)
  const failed = local(false)
  const created = local<{ group: GroupSummary; invite: string } | undefined>(undefined)
  return ({ chat }) => {
    const candidates: (NewGroupMember & { hint: string })[] = [
      ...chat.personal.value!.agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        kind: 'being' as const,
        hint: 'Being',
      })),
      ...chat.snapshot.value.peers.map((peer) => ({
        id: peer.pubkey,
        name: peer.name,
        kind: 'human' as const,
        hint: '联系人',
      })),
    ]
    const chosen = () => candidates.filter((member) => selected.value.includes(member.id))
    const ready = !!title.value.trim() && selected.value.length > 0 && !busy.value
    function toggle(id: string) {
      selected.value = selected.value.includes(id)
        ? selected.value.filter((value) => value !== id)
        : [...selected.value, id]
    }
    async function submit() {
      busy.value = true
      failed.value = false
      try {
        created.value = await createGroup(
          title.value.trim(),
          chosen().map(({ id, name, kind }) => ({ id, name, kind })),
        )
      } catch {
        failed.value = true
      } finally {
        busy.value = false
      }
    }
    if (created.value) {
      const result = created.value
      return (
        <Column className="gap-3">
          <Txt>群聊已创建：{result.group.title}</Txt>
          <Txt muted fontSize="xs">
            邀请链接
          </Txt>
          <Txt mono selectable fontSize="xs" testId="group-invite">
            {result.invite}
          </Txt>
          <CopyButton value={result.invite} label="复制邀请链接" />
          <Button
            tone="primary"
            testId="group-enter"
            onClick={() => {
              chat.openUnified(groupSessionSummary(result.group))
              chat.show()
              chat.notify('已创建群聊')
            }}
          >
            进入群聊
          </Button>
        </Column>
      )
    }
    return (
      <Column className="gap-3">
        <Txt>选择联系人和 Being，创建一个群聊。</Txt>
        <Field
          label="群标题"
          testId="group-title"
          placeholder="例如 读书会"
          maxLength={64}
          disabled={busy.value}
          value={title.value}
          onChange={(value) => {
            title.value = value
          }}
        />
        <Txt muted fontSize="xs">
          成员
        </Txt>
        {candidates.map((member) => (
          <Choice
            key={member.id}
            testId={'group-member-' + member.id}
            label={member.name}
            hint={member.hint}
            disabled={busy.value}
            value={selected.value.includes(member.id)}
            onChange={() => {
              toggle(member.id)
            }}
          />
        ))}
        {selected.value.length > 0 && (
          <Txt key="selected" muted fontSize="xs">
            {'已选：' + chosen().map((member) => member.name).join('、')}
          </Txt>
        )}
        {failed.value && <Alert key="failed" text="无法创建群聊，请检查标题和成员。" />}
        <Button
          key="create"
          tone="primary"
          testId="group-create"
          disabled={!ready}
          onClick={() => void submit()}
        >
          {busy.value ? '创建中…' : '创建群聊'}
        </Button>
      </Column>
    )
  }
})
