import {
  Button as NativeButton,
  Column,
  component,
  Icon as IconElement,
  Image,
  Input,
  Pressable,
  Row,
  Select,
  signal,
  Text,
  Typography,
  typographyTier,
  type FontSize,
  View,
  type Children,
  type EditorProps,
  type Semantics,
  type Style,
  type ToggleProps,
} from '@kinyo/ui'
import { usePressable } from '@kinyo/ui/layers'
import { ChevronRight, type IconNode } from 'lucide'
import { announce } from '../host'
import { avatarUrl } from '../lib/avatar'
import { iconPath } from '../lib/icons'
import { recall, type Memory } from '../lib/memory'
import { MONO, palette, SANS, themeOf, type Tone } from '../theme'

type Label = string | number | false | undefined | readonly Label[]
type TxtProps = Style & {
  fontSize?: FontSize
  children?: Label
  muted?: boolean
  mono?: boolean
  selectable?: boolean
  semantics?: Semantics
  testId?: string
  key?: string | number
}

export function Txt({ muted, mono, fontSize = 'sm', ...props }: TxtProps) {
  const c = palette.value
  return (
    <Text
      fontSize={fontSize}
      fontFamily={mono ? MONO : SANS}
      color={muted ? c.muted : c.fg}
      {...props}
    />
  )
}

export function Heading(props: TxtProps) {
  return <Txt fontWeight={600} semantics={{ role: 'heading' }} {...props} />
}

/** A single line that ends in an ellipsis. */
export function Line({
  children,
  size = 'sm',
  weight = 400,
  color = palette.value.fg,
  role = 'text',
  ...style
}: Style & {
  children: string
  size?: FontSize
  weight?: number
  color?: string
  role?: 'text' | 'heading'
}) {
  const tier = typographyTier(size)
  return (
    <Typography
      text={children}
      font={`${weight} ${tier.size}pr ${SANS}`}
      color={color}
      lineHeight={tier.lineHeight}
      maxLines={1}
      semantics={{ role, name: children }}
      height={tier.lineHeight}
      {...style}
    />
  )
}

export function Icon({
  icon,
  size = 16,
  color = palette.value.muted,
}: {
  icon: IconNode
  size?: number
  color?: string
}) {
  return (
    <IconElement
      path={iconPath(icon)}
      color={color}
      strokeWidth={2}
      width={size}
      height={size}
      className="shrink-0"
    />
  )
}

export function Avatar({
  seed,
  size = 32,
  shape = 'circle',
}: {
  key?: string
  seed: string
  size?: number
  shape?: 'circle' | 'square'
}) {
  const c = palette.value
  const radius = shape === 'square' ? Math.round(size * 0.22) : size / 2
  const image = (
    <Image
      src={avatarUrl(seed)}
      radius={radius}
      alt=""
      theme={{ soft: c.hover, muted: 'transparent' }}
      width={size}
      height={size}
      className="shrink-0"
    />
  )
  return (
    <View
      width={size}
      height={size}
      borderRadius={radius}
      borderWidth={1}
      borderColor={c.line}
      overflow="hidden"
      className="shrink-0"
    >
      {image}
    </View>
  )
}

export type TapProps = Style & {
  label: string
  onClick: () => void
  disabled?: boolean
  testId?: string
  children?: Children
  key?: string | number
}

export function Tap({
  label,
  onClick,
  disabled,
  testId,
  children,
  key,
  variant = 'surface',
  onHoverChange,
  ...style
}: TapProps & { variant?: 'surface' | 'text' | 'plain'; onHoverChange?: (hovered: boolean) => void }) {
  return (
    <Pressable
      key={key}
      label={label}
      onClick={onClick}
      disabled={disabled}
      testId={testId}
      theme={themeOf('outline')}
      style={style}
      className={
        variant === 'text'
          ? 'hover:bg-transparent active:bg-transparent'
          : variant === 'plain'
            ? 'active:bg-transparent'
            : undefined
      }
      onHoverChange={onHoverChange}
    >
      {children}
    </Pressable>
  )
}

export const TextTap = component<
  Omit<TapProps, 'children' | 'disabled'> & { renderLabel: (color: string) => Children }
>(({ signal }) => {
  const hovered = signal(false)
  return ({ renderLabel, color, ...props }) => {
    const c = palette.value
    return (
      <Tap {...props} variant="text" onHoverChange={(value) => (hovered.value = value)}>
        {renderLabel(hovered.value ? c.fg : (color ?? c.muted))}
      </Tap>
    )
  }
})

export function TextButton(props: Pick<TapProps, 'label' | 'onClick' | 'key'>) {
  return (
    <TextTap
      {...props}
      alignSelf="start"
      flexShrink={0}
      paddingLeft={4}
      paddingRight={4}
      renderLabel={(color) => (
        <Txt fontSize="xs" fontWeight={500} color={color}>
          {props.label}
        </Txt>
      )}
    />
  )
}

export function IconButton({
  icon,
  size = 18,
  color,
  ...props
}: Omit<TapProps, 'children'> & { icon: IconNode; size?: number; color?: string }) {
  const c = palette.value
  return (
    <Tap width={32} height={32} flexShrink={0} {...props}>
      <Column className="flex-1 items-center justify-center">
        <Icon icon={icon} size={size} color={props.disabled ? c.lineStrong : (color ?? c.muted)} />
      </Column>
    </Tap>
  )
}

export function Button({
  tone = 'outline',
  small,
  children,
  ...props
}: Style & {
  tone?: Tone
  small?: boolean
  children: string
  onClick: () => void
  disabled?: boolean
  testId?: string
  key?: string
}) {
  return (
    <NativeButton
      variant={tone === 'primary' ? 'solid' : 'outline'}
      theme={themeOf(tone)}
      height={small ? 32 : 38}
      className="shrink-0"
      {...props}
    >
      {children}
    </NativeButton>
  )
}

export function Field({ label, ...props }: Style & EditorProps & { label: string }) {
  return (
    <Column className="gap-[5px]">
      <Txt fontSize="sm" semantics={{ private: !props.password }}>
        {label}
      </Txt>
      <Input label={label} theme={themeOf('field')} height={40} {...props} />
    </Column>
  )
}

/** Speak the message when it appears. The text itself stays in the canvas semantics. */
export const Alert = component<{ text: string; color?: string }>(({ onMount }) => {
  let latest = ''
  onMount(() => announce(latest))
  return ({ text, color = palette.value.err }) => {
    latest = text
    return (
      <Txt fontSize="sm" color={color}>
        {text}
      </Txt>
    )
  }
})

export const Rule = () => <View className="h-[1px] shrink-0" backgroundColor={palette.value.line} />

/** Inset the card contents by one pixel to reveal the border. */
export function Card({
  children,
  color = palette.value.line,
  fill = palette.value.surface,
  ...style
}: Omit<Style, 'color'> & { children?: Children; color?: string; fill?: string }) {
  return (
    <View backgroundColor={color} className="p-[1px] rounded-[10px]">
      <Column backgroundColor={fill} className="p-3 rounded-[9px] gap-2" {...style}>
        {children}
      </Column>
    </View>
  )
}

export function Track({ value, height = 5 }: { value: number; height?: number }) {
  const c = palette.value
  // Keep the painted share consistent with the rounded value in the label.
  const share = Math.round(Math.max(0, Math.min(1, value)) * 100)
  return (
    <View height={height} borderRadius={height / 2} backgroundColor={c.line}>
      {share > 0 && (
        <View
          width={`${share}%`}
          minWidth={height}
          height={height}
          borderRadius={height / 2}
          backgroundColor={c.ok}
        />
      )}
    </View>
  )
}

/** Keep a manual toggle until the requested state itself changes. */
export const Disclosure = component<{
  open?: boolean
  title: string
  detail?: string
  icon?: IconNode
  status?: string
  statusColor?: string
  memory?: Memory
}>(() => {
  const own: Memory = new Map()
  return ({ open: base = false, title, detail, icon, status, statusColor, memory, children }) => {
    const manual = recall(memory ?? own, 'open', () =>
      signal<{ base: boolean; open: boolean } | undefined>(undefined),
    )
    const open = manual.value?.base === base ? manual.value.open : base
    return (
      <Column className="gap-1.5">
        <Tap
          label={(open ? '收起' : '展开') + [title, detail, status].filter(Boolean).join('，')}
          onClick={() => {
            manual.value = { base, open: !open }
          }}
        >
          <Row className="p-1.5 gap-2 items-center">
            {icon && <Icon icon={icon} size={15} />}
            <Column className="flex-1">
              <Line size="sm" weight={500}>
                {title}
              </Line>
              {detail && (
                <Txt muted fontSize="xs">
                  {detail}
                </Txt>
              )}
            </Column>
            {status && (
              <Txt fontSize="xs" flexShrink={0} color={statusColor}>
                {status}
              </Txt>
            )}
            <Icon icon={open ? chevronDown : ChevronRight} size={14} />
          </Row>
        </Tap>
        {open && children}
      </Column>
    )
  }
})
const chevronDown: IconNode = [['path', { d: 'm6 9 6 6 6-6' }]]

interface ChoiceProps extends ToggleProps {
  round?: boolean
}
// Whole-row toggles use the same press and focus behavior as Kinyo's Checkbox.
const ChoiceLayer = component<ChoiceProps>(
  'layer',
  (scope) => {
    const ui = usePressable(scope)
    ui.activate = () => ui.props.onChange(!ui.props.value)
    return (b) => {
      const { value, round, disabled } = ui.props
      const { height, width } = ui.config
      const t = ui.props.theme!
      const globalAlpha = disabled ? 0.5 : 1
      const y = height / 2 - 8
      if (!disabled && (ui.hovered || ui.focused))
        b.circleRect([0, 0, width, height, 8], { fillStyle: t.accent, globalAlpha: 0.06 })
      b.circleRect([8, y, 16, 16, round ? 8 : 4], {
        fillStyle: value ? t.accent : t.surface,
        strokeStyle: value ? t.accent : t.border,
        lineWidth: 1.5 * ui.PR,
        globalAlpha,
      })
      const pen = { strokeStyle: t.surface, lineWidth: 2 * ui.PR, lineCap: 'round' as const }
      if (value && round) b.circle([16, height / 2, 3], { fillStyle: t.surface })
      else if (value) {
        b.line([12, y + 8, 15, y + 11], pen)
        b.line([15, y + 11, 20, y + 5], pen)
      }
      if (ui.showFocus)
        b.circleRect([1, 1, width - 2, height - 2, 7], {
          strokeStyle: t.accent,
          lineWidth: 1.5 * ui.PR,
        })
    }
  },
  { focusable: true },
)

export function Choice({
  label,
  hint,
  testId,
  ...props
}: Omit<ChoiceProps, 'theme'> & {
  label: string
  hint?: string
  testId?: string
  key?: string | number
}) {
  return (
    <View>
      <Row semantics={{ private: true }} className="p-2 pl-[34px]">
        <Column className="flex-1">
          <Txt>{label}</Txt>
          {hint && (
            <Txt muted fontSize="xs">
              {hint}
            </Txt>
          )}
        </Column>
      </Row>
      <ChoiceLayer
        {...props}
        testId={testId}
        semantics={{
          role: 'checkbox',
          checked: props.value,
          name: hint ? label + '，' + hint : label,
        }}
        theme={themeOf('field')}
        position="absolute"
        coverPadding
      />
    </View>
  )
}

export function Picker({
  label,
  ...props
}: {
  label: string
  options: readonly { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  key?: string
}) {
  const current = props.options.find((option) => option.value === props.value)!
  return (
    <Column className="gap-[5px]">
      <Txt fontSize="sm" semantics={{ private: true }}>
        {label}
      </Txt>
      <Select
        {...props}
        semantics={{ name: label + '，' + current.label }}
        theme={themeOf('field')}
        height={40}
      />
    </Column>
  )
}

export function TabBar<T extends string>({
  options,
  value,
  onChange,
  disabled,
}: {
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
  disabled?: boolean
}) {
  const c = palette.value
  return (
    <Row className="p-[3px] gap-1 rounded-[9px]" backgroundColor={c.hover}>
      {options.map((tab) => {
        const active = tab.value === value
        return (
          <Tap
            key={tab.value}
            label={tab.label}
            disabled={disabled}
            onClick={() => onChange(tab.value)}
            flex={1}
            height={32}
            borderRadius={7}
            backgroundColor={active ? c.surface : undefined}
          >
            <Row className="flex-1 gap-1.5 items-center justify-center">
              <Txt fontSize="sm" fontWeight={active ? 600 : 400} color={active ? c.fg : c.muted}>
                {tab.label}
              </Txt>
            </Row>
          </Tap>
        )
      })}
    </Row>
  )
}

export const CopyButton = component<{ value: string; label?: string }>(({ signal, onCleanup }) => {
  const status = signal('')
  let timer: ReturnType<typeof setTimeout>
  onCleanup(() => clearTimeout(timer))
  function show(text: string) {
    status.value = text
    announce(text)
    clearTimeout(timer)
    timer = setTimeout(() => {
      status.value = ''
    }, 1800)
  }
  return ({ value, label }) => {
    const copy = () =>
      void navigator.clipboard.writeText(value).then(
        () => show('已复制'),
        () => show('复制失败，请手动复制'),
      )
    return (
      <Button small={!label} tone={label ? 'outline' : 'ghost'} onClick={copy}>
        {status.value || label || '复制'}
      </Button>
    )
  }
})
