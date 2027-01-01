import { Column, component, Row } from '@kinyo/ui'
import { ShieldAlert } from 'lucide'
import type { ConsentMessage } from '../direct'
import { palette } from '../theme'
import { Alert, Button, Card, Icon, Txt } from '../components/ui'

/** Reveal characters that could make a command look different from what will run. */
export const visible = (text: string) =>
  text.replace(
    /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,
    (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  )

const Detail = ({ label, value }: { key?: string; label: string; value: string }) => (
  <Column className="gap-0.5">
    <Txt muted fontSize={12}>
      {label}
    </Txt>
    <Txt mono selectable fontSize={12}>
      {visible(value)}
    </Txt>
  </Column>
)

/** The owner of a Body decides here. Everything the signature covers and that matters is shown. */
export const ConsentCard = component<{
  request: ConsentMessage
  from: string
  known: boolean
  decide: (allow: boolean) => Promise<void>
}>(({ signal }) => {
  const busy = signal(false)
  const failed = signal(false)
  return ({ request, from, known, decide }) => {
    const { details, path, allowed } = request
    const c = palette.value
    const { name, args } = details.action
    const expired = details.expiresAt <= Date.now()
    const status =
      allowed !== undefined
        ? allowed
          ? '已允许'
          : '已拒绝'
        : expired
          ? '已过期'
          : known
            ? ''
            : '添加为联系人后才能处理。'
    async function submit(allow: boolean) {
      busy.value = true
      failed.value = false
      try {
        await decide(allow)
      } catch {
        failed.value = true
      }
      busy.value = false
    }
    return (
      <Card color={status ? c.line : c.warn}>
        <Row className="gap-2 items-center">
          <Icon icon={ShieldAlert} color={status ? c.muted : c.warn} />
          <Txt fontWeight={600}>{visible(from) + ' 请求你授权'}</Txt>
        </Row>
        {path.length > 1 && (
          <Txt key="path" fontSize={12} color={c.warn}>
            这个请求来自另一个 Being，由 {visible(from)} 转达。不确定时请拒绝。
          </Txt>
        )}
        <Detail label="操作" value={name} />
        {Object.entries(args).map(([label, value]) => (
          <Detail key={'arg:' + label} label={visible(label)} value={value} />
        ))}
        <Detail label="Body" value={details.bodyId} />
        <Detail label="使用者" value={details.principal} />
        {status ? (
          <Txt key="status" muted fontSize={13}>
            {status}
          </Txt>
        ) : (
          <Row key="actions" className="gap-2 justify-end">
            <Button small disabled={busy.value} onClick={() => void submit(false)}>
              拒绝
            </Button>
            <Button small tone="primary" disabled={busy.value} onClick={() => void submit(true)}>
              允许这一次
            </Button>
          </Row>
        )}
        {failed.value && <Alert key="failed" text="没有发送成功，请重试。" />}
      </Card>
    )
  }
})
