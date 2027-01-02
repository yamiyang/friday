import { Column, component, Row } from '@kinyo/ui'
import { ShieldAlert } from 'lucide'
import { Alert, Button, Card, Disclosure, Txt } from '../components/ui'
import { agentErrorCode } from '../conversation/agent'
import type { Approval } from '../conversation/timeline'
import { visible } from './ConsentCard'
export type Vote = (id: string, allow: boolean) => Promise<void>
export const ApprovalControl = component<{ request: Approval; vote: Vote }>(({ signal }) => {
  const choice = signal<boolean | undefined>(undefined)
  const failed = signal('')
  return ({ request, vote }) => {
    const { id, name, title, args, note } = request
    async function submit(allow: boolean) {
      failed.value = ''
      choice.value = allow
      try {
        await vote(id, allow)
      } catch (error) {
        failed.value =
          agentErrorCode(error) === 'APPROVAL_EXPIRED'
            ? '授权请求已过期，请重新发送消息。'
            : '授权失败，请重试'
        choice.value = undefined
      }
    }
    return (
      <Card padding={8}>
        <Disclosure
          open
          title={visible(title ?? name)}
          icon={ShieldAlert}
          status={choice.value === undefined ? '需要授权' : choice.value ? '已允许' : '已拒绝'}
        >
          <Column className="gap-1.5">
            <Txt selectable mono fontSize="xs">
              {visible(JSON.stringify(args, null, 2))}
            </Txt>
            {note && <Txt>{visible(note)}</Txt>}
          </Column>
        </Disclosure>
        {failed.value && <Alert text={failed.value} />}
        {choice.value === undefined && (
          <Row className="gap-2 justify-end">
            <Button small onClick={() => void submit(false)}>
              拒绝
            </Button>
            <Button small tone="primary" onClick={() => void submit(true)}>
              允许一次
            </Button>
          </Row>
        )}
      </Card>
    )
  }
})
