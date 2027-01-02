import {
  fillData,
  MAX_BOARD_LENGTH,
  MAX_CARDS,
  MAX_LOCAL_BOARD_LENGTH,
  parseBoard,
  SLOTS,
  type Board,
  type Card,
} from '@friday/schema'
import { Trash2 } from 'lucide'
import { Column, component, Row, Textarea } from '@kinyo/ui'
import { templates, type Scope } from '../templates'
import type { Chat } from '../../model'
import { themeOf } from '../../theme'
import { Cards, Page, pagesOf } from './Cards'
import { Alert, Button, Disclosure, IconButton, TabBar, Txt } from '../../components/ui'

const json = (value: unknown) => JSON.stringify(value, null, 2)
const places: Record<Card['slot'], string> = {
  'name.right': '名字右侧',
  'composer.top': '输入框上方',
  panel: '主页',
}

/** Edits the boards behind the open conversation: my own, or those of a local Being. */
export const CardEditor = component<{ chat: Chat }>(({ signal }) => {
  const scope = signal<Scope>('public')
  return ({ chat }) => {
    const target = chat.boardTarget()
    const current = target.session ? scope.value : 'public'
    return (
      <Column className="gap-3">
        {target.session && (
          <TabBar
            key="scope"
            options={[
              { value: 'public', label: '公开' },
              { value: 'session', label: '仅此会话' },
            ]}
            value={current}
            onChange={(value) => {
              scope.value = value
            }}
          />
        )}
        <BoardForm key={current} chat={chat} scope={current} />
      </Column>
    )
  }
})

const BoardForm = component<{ chat: Chat; scope: Scope }>(({ signal }) => {
  const data = signal<string | undefined>(undefined)
  const cards = signal<string | undefined>(undefined)
  const problem = signal('')
  const notice = signal('')
  const busy = signal(false)

  return ({ chat, scope }) => {
    const target = chat.boardTarget()
    const saved = scope === 'public' ? target.public : target.session!
    // A local Being writes `being` itself. In my own JSON it is a field like any other.
    const { being, ...rest } = saved.data
    const own = target.being ? rest : saved.data
    const dataText = data.value ?? json(own)
    const cardsText = cards.value ?? json(saved.cards)

    function read(): Board | undefined {
      try {
        return parseBoard(
          { data: JSON.parse(dataText), cards: JSON.parse(cardsText) },
          target.being ? MAX_LOCAL_BOARD_LENGTH : MAX_BOARD_LENGTH,
        )
      } catch {
        return undefined
      }
    }
    const board = read()
    function write(next: Board) {
      data.value = json(next.data)
      cards.value = json(next.cards)
      problem.value = ''
    }
    function complete(next: Board): Board {
      const filled = fillData(next.data, next.cards, scope)
      if (target.being) delete filled.being
      return { ...next, data: filled }
    }
    function add(card: Card) {
      write(complete({ ...board!, cards: [...board!.cards, card] }))
      notice.value = '已补好空白数据，填上内容就会显示。'
    }
    async function save() {
      const next = complete(board!)
      if (json(next.data) !== json(board!.data)) {
        write(next)
        notice.value = '已按卡片补好空白数据，填好后再保存。'
        return
      }
      busy.value = true
      problem.value = notice.value = ''
      try {
        await target.save(next, scope)
        chat.show()
        chat.notify('卡片已更新')
      } catch {
        problem.value = '保存失败，请检查连接后重试。'
      } finally {
        busy.value = false
      }
    }
    const removed =
      board && scope === 'public'
        ? target.supplied.filter(({ id }) => !board.cards.some((card) => card.id === id))
        : []
    const preview = board && {
      public: target.public,
      session: target.session ?? { data: {}, cards: [] },
      [scope]: { ...board, data: target.being ? { ...board.data, being } : board.data },
    }
    return (
      <Column className="gap-3">
        <Txt key="intro" muted fontSize="xs">
          {target.being
            ? scope === 'public'
              ? '这个 Being 在所有会话里展示的内容。being 下的内容由它的插件自动更新。'
              : '这个 Being 只在当前会话里展示的内容。being 下的内容由它的插件自动更新。'
            : scope === 'public'
              ? '所有人都能看到，消息中继也能读取。请勿填写敏感信息。'
              : '只有当前会话的对方能看到，内容端到端加密。'}
        </Txt>
        {target.being && scope === 'public' && board && (
          <Column key="message-plugins" className="gap-1.5">
            <Txt fontSize="sm">消息卡片</Txt>
            <Row className="gap-1.5">
              {chat.messagePlugins.map(({ id, name }) => {
                const disabled = Array.isArray(board.data.disabledCards)
                  ? board.data.disabledCards
                  : []
                const off = disabled.includes(id)
                return (
                  <Button
                    key={id}
                    small
                    onClick={() => {
                      const next = {
                        ...board.data,
                        disabledCards: off
                          ? disabled.filter((value) => value !== id)
                          : [...disabled, id],
                      }
                      write({ ...board, data: next })
                    }}
                  >
                    {(off ? '启用' : '停用') + name}
                  </Button>
                )
              })}
            </Row>
          </Column>
        )}
        <Column key="templates" className="gap-1.5">
          <Txt fontSize="sm">添加卡片</Txt>
          <Row className="gap-1.5">
            {Object.keys(templates).map((name) => (
              <Button
                key={name}
                small
                disabled={!board || board.cards.length >= MAX_CARDS}
                onClick={() => add(templates[name]!(scope))}
              >
                {name}
              </Button>
            ))}
          </Row>
        </Column>
        {removed.length > 0 && (
          <Column key="removed" className="gap-1.5">
            <Txt fontSize="sm">恢复自带卡片</Txt>
            <Row className="gap-1.5">
              {removed.map((card) => (
                <Button key={card.id} small onClick={() => add(card)}>
                  {card.name!}
                </Button>
              ))}
            </Row>
          </Column>
        )}
        {board?.cards.map((card, i) => (
          <Row key={'card:' + i} className="gap-2 items-center">
            <Txt flex={1} fontSize="sm">
              {`${card.name ?? '未命名'} · ${places[card.slot]}`}
            </Txt>
            <IconButton
              icon={Trash2}
              size={15}
              label={'移除卡片 ' + (card.name ?? i + 1)}
              onClick={() => write({ ...board, cards: board.cards.filter((_, n) => n !== i) })}
            />
          </Row>
        ))}
        <Column key="data" className="gap-[5px]">
          <Txt fontSize="sm" semantics={{ private: true }}>
            数据 JSON
          </Txt>
          <Textarea
            label="数据 JSON"
            height={150}
            theme={themeOf('field')}
            value={dataText}
            onChange={(value) => {
              data.value = value
            }}
          />
        </Column>
        <Disclosure key="cards" title="自己写卡片">
          <Column className="gap-1.5">
            <Txt muted fontSize="xs">
              {`用 {{${scope}.字段}} 取数据，slot 可选 ${SLOTS.join('、')}。`}
            </Txt>
            <Textarea
              label="卡片 JSON"
              height={220}
              theme={themeOf('field')}
              value={cardsText}
              onChange={(value) => {
                cards.value = value
              }}
            />
          </Column>
        </Disclosure>
        {preview && (
          <Column key="preview" className="gap-1.5">
            <Txt fontSize="sm">预览</Txt>
            <Cards boards={preview} slot="name.right" />
            <Cards boards={preview} slot="composer.top" />
            {pagesOf(preview).map((name) => (
              <Disclosure key={name} title={'主页 · ' + name}>
                <Page boards={preview} name={name} />
              </Disclosure>
            ))}
          </Column>
        )}
        {notice.value && (
          <Txt key="notice" muted fontSize="xs">
            {notice.value}
          </Txt>
        )}
        {!board && <Alert key="invalid" text="JSON 格式不正确，或内容过长。" />}
        {problem.value && <Alert key="problem" text={problem.value} />}
        <Button
          key="save"
          tone="primary"
          disabled={!board || busy.value}
          onClick={() => void save()}
        >
          保存卡片
        </Button>
      </Column>
    )
  }
})
