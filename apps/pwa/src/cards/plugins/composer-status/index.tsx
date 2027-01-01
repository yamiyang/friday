import { Column, mot, Paint, Row } from 'motmot'
import { Line, Tap, Txt } from '../../../components/ui'
import { loadComposerState, type ComposerState } from '../../../personal'
import { palette, SANS } from '../../../theme'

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
  const percent = share === undefined ? '—' : Math.round(share * 100) + '%'
  return (
    <Paint
      className="w-9 h-9 shrink-0"
      semantics={{
        role: 'img',
        name:
          share === undefined
            ? '上下文尚无测量'
            : `上下文历史占用 ${percent}，${context!.used} / ${context!.limit} UTF-16 单位`,
      }}
      render={({ ctx, width, height }) => {
        const x = width / 2
        const y = height / 2
        const arc = (length: number, color: string) => {
          ctx.beginPath()
          ctx.arc(x, y, x - 3, -Math.PI / 2, length * 2 * Math.PI - Math.PI / 2)
          ctx.strokeStyle = color
          ctx.stroke()
        }
        ctx.lineWidth = 2.5
        ctx.lineCap = 'round'
        arc(1, c.line)
        if (share) arc(share, share >= 0.85 ? c.warn : c.ok)
        ctx.fillStyle = c.fg
        ctx.font = '600 9px ' + SANS
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(percent, x, y)
      }}
    />
  )
}

export const ComposerStatus = mot<Props>(({ signal, onMount }) => {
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
        className="shrink-0 items-center gap-2 px-4 py-1.5 border-t"
        backgroundColor={c.bg}
        borderColor={c.line}
      >
        <Column className="items-center shrink-0">
          <Ring context={value?.context} />
          <Txt fontSize={10} lineHeight={12} muted>
            上下文
          </Txt>
        </Column>
        <Column className="flex-1 min-w-0 gap-0.5">
          <Line size={12} weight={600} minWidth={0}>{`模型 · ${model}`}</Line>
          <Txt fontSize={11} muted>{`思考强度 · ${effort}`}</Txt>
        </Column>
        <Tap label={`Body 权限，${body}`} onClick={props.onBody} maxWidth="46%" flexShrink={1}>
          <Column className="gap-0.5 px-2 py-1">
            <Txt fontSize={11} muted>
              Body 权限
            </Txt>
            <Line size={12} weight={600} minWidth={0}>
              {body}
            </Line>
          </Column>
        </Tap>
      </Row>
    )
  }
})
