import { Column, mot, Paint, Row, ScrollView, View } from 'motmot'
import { X } from 'lucide'
import { showLayer } from '../host'
import { palette, viewport } from '../theme'
import { Heading, IconButton, Rule } from './ui'

/** Rendered on the dialog canvas. The page keeps focus and semantics inside it. */
export const Dialog = mot<{ title: string; onClose: () => void; wide?: boolean }>(({ onMount }) => {
  let title: string
  let close: () => void
  onMount(() => {
    const hide = showLayer(title)
    const onKey = (e: KeyboardEvent) => {
      // Motmot opens menus on a canvas of their own. Escape closes an open menu first.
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
      <Column width={width} height={height} alignItems="center" justifyContent="center">
        <Paint
          position="absolute"
          left={0}
          top={0}
          right={0}
          bottom={0}
          backgroundColor={c.backdrop}
          onClick={close}
          render={() => {}}
        />
        <View
          width={Math.min(width - 24, props.wide ? 620 : 460)}
          maxHeight={height - 32}
          padding={1}
          borderRadius={13}
          backgroundColor={c.lineStrong}
        >
          <Column borderRadius={12} backgroundColor={c.surface}>
            <Row
              height={52}
              padding={0}
              paddingLeft={18}
              paddingRight={10}
              alignItems="center"
              flexShrink={0}
            >
              <Heading flex={1} fontSize={16}>
                {title}
              </Heading>
              <IconButton icon={X} label="关闭" onClick={close} />
            </Row>
            <Rule />
            <ScrollView padding={18} gap={12} semantics={{ name: title }}>
              {props.children}
            </ScrollView>
          </Column>
        </View>
      </Column>
    )
  }
})
