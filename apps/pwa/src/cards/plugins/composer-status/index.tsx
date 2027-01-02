import { component, Paint, Row } from '@kinyo/ui'
import { ChevronRight } from 'lucide'
import { Icon, Line, TextTap } from '../../../components/ui'
import { loadComposerState, type ComposerState } from '../../../personal'
import { palette } from '../../../theme'

const effortLabel = { low: '低', medium: '中', high: '高' }
const bodyLabel = { local: '本机', docker: 'Docker', ssh: 'SSH', remote: '远程' }
const accessLabel = { none: '未授权', shared: '共享', private: '完全授权', borrowed: '租借' }

type Props = {
  agent: string
  session?: string
  model?: string
  onBody: () => void
}

function Ring({ context }: { context?: ComposerState['context'] }) {
  const c = palette.value
  const share = context && context.limit > 0 ? Math.min(1, context.used / context.limit) : undefined
  return (
    <Paint
      className="w-4 h-4 shrink-0"
      semantics={{
        role: 'img',
        name:
          share === undefined
            ? '上下文尚无测量'
            : `上下文历史占用 ${Math.round(share * 100)}%，${context!.used} / ${context!.limit} UTF-16 单位`,
      }}
      render={({ ctx, width, height }) => {
        const x = width / 2
        const y = height / 2
        const arc = (length: number, color: string) => {
          ctx.beginPath()
          ctx.arc(x, y, x - 1.5, -Math.PI / 2, length * 2 * Math.PI - Math.PI / 2)
          ctx.strokeStyle = color
          ctx.stroke()
        }
        ctx.lineWidth = 1.5
        ctx.lineCap = 'round'
        arc(1, c.lineStrong)
        if (share) arc(share, share >= 0.85 ? c.warn : c.ok)
      }}
    />
  )
}

export const ComposerStatus = component<Props>(({ signal, onMount }) => {
  const status = signal<ComposerState | undefined>(undefined)
  let agent: string
  let session: string | undefined
  onMount(() => {
    const request = new AbortController()
    const deadline = AbortSignal.any([request.signal, AbortSignal.timeout(12000)])
    void loadComposerState(agent, session, deadline).then(
      (value) => {
        if (!request.signal.aborted) status.value = value
      },
      () => {},
    )
    return () => request.abort()
  })

  return (props) => {
    agent = props.agent
    session = props.session
    const value = status.value
    const authorized = value?.bodies.filter(({ active }) => active) ?? []
    const local = value?.bodies.find(({ type }) => type === 'local')
    const bodies = authorized.length ? authorized : local ? [local] : []
    const body =
      bodies
        .map(
          ({ type, relationship, available }) =>
            `${bodyLabel[type]} · ${available ? (relationship ? accessLabel[relationship] : '待选择') : '不可用'}`,
        )
        .join(' / ') || '—'
    const model = props.model ?? '未配置'
    const effort = value?.effort ? effortLabel[value.effort] : '—'
    const c = palette.value
    return (
      <Row
        // Kinyo's textarea places the first glyph 13 px from its edge.
        className="h-8 shrink-0 items-center gap-2.5 px-[13px]"
        semantics={{ role: 'group', name: '会话状态' }}
      >
        <Row className="flex-1 min-w-0 items-center gap-3">
          <Line size="xs" color={c.muted} minWidth={0} flexShrink={1}>
            {model}
          </Line>
          <Line size="xs" color={c.muted} flexShrink={0}>{`思考 ${effort}`}</Line>
        </Row>
        <TextTap
          label={`Body 权限，${body}`}
          onClick={props.onBody}
          maxWidth="40%"
          flexShrink={0}
          renderLabel={(color) => (
            <Row className="h-8 items-center gap-1 min-w-0">
              <Line size="xs" color={color} minWidth={0} flexShrink={1}>
                {body}
              </Line>
              <Icon icon={ChevronRight} size={10} />
            </Row>
          )}
        />
        <Ring context={value?.context} />
      </Row>
    )
  }
})
