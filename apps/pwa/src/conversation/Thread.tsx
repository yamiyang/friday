import { Column, mot, Row, Control } from 'motmot'
import { Spinner } from 'motmot-ui'
import { CircleAlert } from 'lucide'
import type { ChatMessage } from '@friday/schema'
import { Markdown } from '../components/Markdown'
import { Button, Icon, TextButton, Txt } from '../components/ui'
import { ApprovalControl, type Vote } from '../controls/Approval'
import type { Memory } from '../lib/memory'
import type { OptionsReplyHandler } from '../lib/options'
import { palette, themeOf } from '../theme'
import type { Approval } from './timeline'

const errors = new Map(
  Object.entries({
    TIMEOUT: '本轮对话超时，请缩短输入或稍后重试。',
    OUTPUT_LIMIT: '输出超过限制',
    STOP: '已停止生成',
    INTERRUPTED: '回复中断，未收到完整回答。操作可能已执行。请先检查结果。',
    HISTORY_UNAVAILABLE: '无法保存历史消息。请检查本机存储和已执行的操作。',
    RUN_FAILED: '本轮执行失败。',
    EMPTY_RESPONSE: '没有收到可显示的回复，请重试。',
    INVALID_ENDPOINT: 'Being 地址无效，请使用 HTTPS 或本机地址。',
    INVALID_REQUEST: '消息为空或过长，本机 Being 每次最多接收 4096 个字符。',
    INVALID_RESPONSE: 'Being 返回的数据格式无效，请检查网关地址和版本。',
    TRUNCATED_RESPONSE: 'Being 响应不完整，请重试或检查网关连接。',
    UNAUTHORIZED: 'Being 身份验证失败，请重新连接并检查访问令牌。',
    FORBIDDEN: 'Being 拒绝访问，请检查当前站点的访问权限。',
    BUSY: '请检查模型配置。若对话正在处理中，请稍后重试。',
    HTTP_ERROR: 'Being 服务请求失败，请检查服务状态后重试。',
  }),
)
const Waiting = mot<{ stop?: () => void }>(({ signal, onMount }) => {
  const seconds = signal(0)
  onMount(() => {
    const start = Date.now()
    const timer = setInterval(() => {
      seconds.value = Math.floor((Date.now() - start) / 1000)
    }, 1000)
    return () => clearInterval(timer)
  })
  return ({ stop }) => (
    <Column className="gap-1.5">
      <Row className="gap-2 items-center">
        <Control
          component={Spinner}
          props={{ theme: themeOf('outline') }}
          className="w-[18px] h-[18px] shrink-0"
        />
        <Txt muted fontSize={13}>
          等待模型响应…
        </Txt>
      </Row>
      {seconds.value >= 10 && (
        <Row className="gap-2 items-center">
          <Txt muted fontSize={12}>
            已等待 {seconds.value} 秒
          </Txt>
          {stop && <TextButton label="停止等待" onClick={stop} />}
        </Row>
      )}
    </Column>
  )
})
export function Answer({
  message,
  approval,
  memory,
  vote,
  reuse,
  stop,
  reply,
}: {
  message: ChatMessage
  approval?: Approval
  memory: Memory
  vote: Vote
  reuse: (resume?: string) => void
  stop?: () => void
  reply?: OptionsReplyHandler
}) {
  const { content, status, error, errorText, retry, resume } = message
  const c = palette.value
  const again = retry || resume || (!errorText && error === 'TIMEOUT')
  return (
    <Column className="gap-2">
      {content.length > 0 && (
        <Markdown
          key="text"
          text={content}
          onOptionsReply={status === 'completed' ? reply : undefined}
          memory={memory}
        />
      )}
      {approval && <ApprovalControl key={approval.id} request={approval} vote={vote} />}
      {status === 'running' && !content && <Waiting key="waiting" stop={stop} />}
      {error && (
        <Column key="failure" className="gap-1.5 items-start">
          <Row className="gap-2">
            <Icon icon={CircleAlert} color={c.err} />
            <Txt fontSize={13} color={c.err} flexShrink={1}>
              {errorText ?? errors.get(error) ?? '连接中断，请检查 Being'}
            </Txt>
          </Row>
          {again && (
            <Button small onClick={() => reuse(resume)}>
              {resume ? '继续任务' : '重试'}
            </Button>
          )}
        </Column>
      )}
    </Column>
  )
}
