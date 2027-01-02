import { Column, component, Paint, Row, ScrollView, View } from '@kinyo/ui'
import { X } from 'lucide'
import { showLayer } from '../host'
import { palette, viewport } from '../theme'
import { Heading, IconButton, Rule } from './ui'

/** Rendered on the dialog canvas. The page keeps focus and semantics inside it. */
export const Dialog = component<{
  title: string
  onClose: () => void
  wide?: boolean
  maxWidth?: number
}>(({ onMount }) => {
  let title: string
  let close: () => void
  onMount(() => {
    const hide = showLayer(title)
    const onKey = (e: KeyboardEvent) => {
      // Kinyo opens menus on a canvas of their own. Escape closes an open menu first.
      const menu = document.querySelector('body > canvas')
      if (e.key === 'Escape' && !e.isComposing && !menu) close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      hide()
    }
  })
  return (props) => {
    title = props.title
    close = props.onClose
    const c = palette.value
    const { width, height } = viewport.value
    return (
      <Column width={width} height={height} className="items-center justify-center">
        <Paint
          className="absolute left-0 top-0 right-0 bottom-0"
          backgroundColor={c.backdrop}
          onClick={close}
          render={() => {}}
        />
        <View
          width={Math.min(width - 24, props.maxWidth ?? (props.wide ? 620 : 460))}
          maxHeight={height - 32}
          className="p-[1px] rounded-[13px]"
          backgroundColor={c.lineStrong}
        >
          <Column className="rounded-xl" backgroundColor={c.surface}>
            <Row className="p-0 h-13 pl-[18px] pr-2.5 items-center shrink-0">
              <Heading flex={1} fontSize="md">
                {title}
              </Heading>
              <IconButton icon={X} label="关闭" onClick={close} />
            </Row>
            <Rule />
            <ScrollView className="p-[18px] gap-3" semantics={{ name: title }}>
              {props.children}
            </ScrollView>
          </Column>
        </View>
      </Column>
    )
  }
})
