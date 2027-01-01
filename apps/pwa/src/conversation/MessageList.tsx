import { Column, Control, component, ScrollView, View, type Handle, type Node } from '@kinyo/ui'
import type { Ref } from '@kinyo/ui'
import { selecting } from '../host'
import { Txt } from '../components/ui'
import { palette } from '../theme'
import type { Memory } from '../lib/memory'
import { ScrollTicks, type ScrollIndicator } from './ScrollTicks'

export interface Item {
  key: string
  /** Space above the row. Parts of one bubble use 0 and touch. */
  gap?: number
  /** Rows with a running timer stay mounted. */
  pinned?: boolean
  /** One tick on the left rail for each user message. */
  marker?: boolean
  markerText?: string
  /** A rough height, used until the row has been laid out once. */
  estimate(): number
  render(memory: Memory): Node
}

const FIRST = 12
const FOLLOW = 64

/** This empty layer reports layouts to the virtualized list. */
const Probe = component('layer', () => () => {})

/** Kinyo paints only visible rows but still builds and lays out all of them. Keep the rows
 *  within one screen of the viewport and replace the others with boxes of the same height. */
export const MessageList = component<{ items: Item[]; list: Ref<Handle> }>(
  ({ signal, onMount }) => {
    const mounted = signal<ReadonlySet<string> | undefined>(undefined)
    const hover = signal<{ text: string; y: number; height: number } | null>(null)
    const heights = new Map<string, number>()
    const handles = new Map<string, Handle>()
    const memories = new Map<string, Memory>()
    let items: Item[] = []
    let markerTexts: string[] = []
    let list: Ref<Handle>
    let wanted: ReadonlySet<string> = new Set()
    let shown = wanted
    let width = 0
    let queued = false
    let all = false
    /** A row being read, and its distance from the top of the viewport. */
    let anchor: { key: string; top: number } | undefined
    const indicator: ScrollIndicator = {
      setMarkers: (markers) => {
        indicator.markers = markers
      },
      pointer: () => -1,
      leave: () => -1,
    }

    function check() {
      queued = false
      const view = list.current?.measure()
      if (!view) return
      const held = anchor && handles.get(anchor.key)?.measure()
      // Rows above it got their real heights. Move back before the browser shows the frame.
      if (held) {
        const { scrollTop } = list.current!.scrollMetrics()!
        list.current!.scrollTo(scrollTop + held.y - view.y - anchor!.top)
      }
      anchor = undefined
      const resized = width !== view.width
      if (resized) heights.clear()
      width = view.width
      const rows = items.map(({ key }) => handles.get(key)!)
      for (const key of shown) heights.set(key, handles.get(key)!.measure()!.height)
      /** Index of the first row that ends below y. */
      const after = (y: number) => {
        let low = 0
        let high = rows.length
        while (low < high) {
          const mid = (low + high) >> 1
          const box = rows[mid]!.measure()!
          if (box.y + box.height <= y) low = mid + 1
          else high = mid
        }
        return low
      }
      const near = (margin: number) =>
        items
          .slice(after(view.y - margin), after(view.y + view.height + margin) + 1)
          .map((item) => item.key)
      // Unmounting a selected row would drop the selection.
      const keep = all || selecting()
      const far = new Set(near(view.height * 2))
      const covered = near(view.height / 2).every((key) => shown.has(key))
      if (!resized && covered && (keep || [...wanted].every((key) => far.has(key)))) return
      const { scrollTop, scrollHeight, clientHeight } = list.current!.scrollMetrics()!
      // Kinyo itself keeps the end in view. Elsewhere it would hold a row of guessed height.
      if (scrollHeight - clientHeight - scrollTop > FOLLOW) {
        const visible = items.slice(after(view.y), after(view.y + view.height) + 1)
        const key = visible.find((item) => shown.has(item.key))?.key
        if (key) anchor = { key, top: handles.get(key)!.measure()!.y - view.y }
      }
      mounted.value = new Set([...(keep ? shown : []), ...near(view.height)])
    }
    function queue() {
      if (queued) return
      queued = true
      queueMicrotask(check)
    }

    onMount(() => {
      const events = new AbortController()
      // Selecting everything reads the mounted rows. Mount them all before Kinyo sees the key.
      window.addEventListener(
        'keydown',
        (event) => {
          if (!(event.target instanceof HTMLCanvasElement)) return
          if (!(event.metaKey || event.ctrlKey) || !/^(a|home|end)$/i.test(event.key)) return
          all = true
          setTimeout(() => {
            all = false
          })
          mounted.value = new Set(items.map((item) => item.key))
        },
        { capture: true, signal: events.signal },
      )
      return () => events.abort()
    })

    return (props) => {
      items = props.items
      list = props.list
      markerTexts = items.filter((item) => item.marker).map((item) => item.markerText ?? '')
      indicator.setMarkers(markerTexts.map((text) => ({ text })))
      wanted = mounted.value ?? new Set(items.slice(-FIRST).map((item) => item.key))
      shown = new Set(items.filter((i) => i.pinned || wanted.has(i.key)).map((i) => i.key))
      return (
        <Column className="flex-1">
          <ScrollView
            ref={list}
            className="p-5 pl-14 flex-1 pt-1.5"
            maintainVisibleContentPosition
            followEnd={FOLLOW}
            onScroll={queue}
            semantics={{ name: '消息列表' }}
          >
            {items.map((item) => {
              const { key, gap = 10 } = item
              const onMount = (handle: Handle) => {
                handles.set(key, handle)
                return () => handles.delete(key)
              }
              if (!shown.has(key)) {
                if (!heights.has(key)) heights.set(key, Math.ceil(gap + item.estimate()))
                return <Column key={key} onMount={onMount} height={heights.get(key)} />
              }
              if (!memories.has(key)) memories.set(key, new Map())
              return (
                <Column key={key} onMount={onMount} paddingTop={gap}>
                  {item.render(memories.get(key)!)}
                </Column>
              )
            })}
          </ScrollView>
          <Control
            component={ScrollTicks.surface}
            props={{ indicator }}
            className="absolute left-0 top-0 bottom-0 w-10"
            semantics={{ name: '滚动位置', private: true }}
          />
          <View
            className="absolute left-0 top-0 bottom-0 w-10"
            onPointerMove={(e) => {
              const index = indicator.pointer(e.y, e.height)
              hover.value =
                index >= 0 ? { text: markerTexts[index] ?? '', y: e.y, height: e.height } : null
            }}
            onPointerLeave={() => {
              indicator.leave()
              hover.value = null
            }}
          />
          {hover.value && (
            <View
              position="absolute"
              left={48}
              top={Math.max(
                8,
                Math.min(
                  hover.value.height - 120,
                  hover.value.y - 40,
                ),
              )}
              width={320}
              className="p-3"
              backgroundColor={palette.value.surface}
              borderColor={palette.value.line}
              borderWidth={1}
              borderRadius={10}
            >
              <Txt fontSize={13}>{hover.value.text.trim() || '[图片]'}</Txt>
            </View>
          )}
          <Control
            component={Probe.surface}
            props={{}}
            className="absolute left-0 top-0"
            measure={() => {
              queue()
              return { width: 1, height: 1 }
            }}
          />
        </Column>
      )
    }
  },
)
