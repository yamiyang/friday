// @vitest-environment jsdom
import { it, expect, vi, afterEach } from 'vitest'
import type { ReactNode } from 'react'
import { Tree, insert, remove } from '../src/canvas/tree'
import { layout } from '../src/canvas/layout'
import { palette } from '../src/canvas/theme'
import { paint, type Input } from '../src/canvas/paint'
import { reconcilerRoot } from '../src/canvas/reconciler'
import { ChatView } from '../src/components/ChatView'
import { Sidebar } from '../src/components/Sidebar'
import { PersonalSettings } from '../src/PersonalSettings'
import { MessageItem } from '../src/components/MessageItem'
import type { Direct } from '../src/direct'

const noop = () => {}
const g = new Proxy(
  {
    measureText: (s: string) => ({
      width: Array.from(s).length * 9,
      fontBoundingBoxAscent: 12,
      fontBoundingBoxDescent: 3,
    }),
    createLinearGradient: () => ({ addColorStop: vi.fn() }),
    fillText: vi.fn(),
    drawImage: vi.fn(),
    globalAlpha: 1,
  },
  { get: (t, k) => Reflect.get(t, k) ?? noop },
) as unknown as CanvasRenderingContext2D
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
async function mount(children: ReactNode) {
  vi.stubGlobal('Path2D', class {})
  const tree = new Tree()
  const root = reconcilerRoot(tree, (e) => {
    throw e
  })
  const update = (view: ReactNode) =>
    new Promise<void>((resolve) => {
      tree.commit = resolve
      root.render(view)
    })
  await update(children)
  const elements = () => tree.children.flatMap((n) => Array.from(n.walk()))
  const find = (cls: string) => elements().find((n) => n.has(cls) || n.type === cls)!
  const draw = (
    width = 1280,
    height = 2200,
    dark = false,
    input: Input = { from: 0, to: 0, blink: true, keyboard: false },
  ) => {
    const p = palette(dark)
    const nodes = layout(tree, g, width, height, p, width < 760)
    const frame = paint(g, nodes, width, height, p, input, noop, 100)
    expect(frame.hits.every((h) => [h.x, h.y, h.w, h.h].every(Number.isFinite))).toBe(true)
    return frame
  }
  return { draw, tree, elements, find, update, unmount: root.unmount }
}
const direct = {
  name: 'Long name'.repeat(50),
  identity: { pubkey: 'me' },
  draft: () => ({ read: () => ({ text: '', version: null }), onClear: () => noop }),
} as unknown as Direct
const agent = {
  id: 'default',
  name: 'Friday',
  gender: '',
  persona: '',
  connected: true,
  busy: true,
}
it('lays out a keyed chat on desktop and touch, clipping its scrollport independently', async () => {
  const peer = {
    pubkey: 'other',
    name: 'Other',
    messages: [{ id: '01', text: 'hi', time: 1000, mine: true }],
    request: true,
  }
  const view = (selected: boolean, online: boolean, empty = false) => (
    <div className={selected ? 'app has-selection' : 'app'}>
      <Sidebar
        direct={direct}
        snapshot={{ connected: online, peers: empty ? [] : [peer] } as never}
        selectedId="default"
        now={new Date()}
        onNew={noop}
        onSettings={noop}
        onSelect={noop}
        agents={empty ? [] : [agent]}
      />
      <main className="main">
        {selected ? (
          <ChatView
            session={direct}
            agent={agent}
            turns={[
              {
                createdAt: 1,
                message: 'hello',
                thinking: true,
                parts: [
                  {
                    type: 'tool',
                    id: 'id',
                    status: 'done',
                    args: {},
                    result: 'ok',
                    name: 'sample',
                  },
                  { type: 'tool', id: 'id2', status: 'approval', args: {}, name: 'sandbox.exec' },
                ],
              },
            ]}
            onBack={noop}
            onSettings={noop}
            notify={noop}
            onReset={noop}
            onStop={noop}
            vote={async () => {}}
            ask={async () => true}
            now={new Date()}
          />
        ) : (
          <div className="empty-main">
            <h2>Friday</h2>
            <div className="row-center">
              <button className="btn primary">Start</button>
            </div>
          </div>
        )}
      </main>
    </div>
  )
  const ui = await mount(view(true, true))
  const frame = ui.draw()
  expect(frame.animating).toBe(true)
  expect(ui.find('sidebar').w).toBe(300)
  expect(ui.find('chat-head').h).toBe(56)
  expect(ui.find('messages').w).toBe(978)
  expect(ui.find('conv').style.bg).toBe(palette(false).surface)
  const img = ui.find('img')
  Object.defineProperty(img.image!, 'naturalWidth', { value: 40 })
  ui.tree.hover = ui.find('conv')
  ui.tree.active = ui.find('msg-actions')
  ui.draw(1280, 820, true)
  expect(g.drawImage).toHaveBeenCalled()
  img.image!.dispatchEvent(new Event('error'))
  expect(ui.draw(390, 844, true).hits.some((v) => v.node.has('sidebar'))).toBe(false)
  expect(ui.find('composer').h).toBe(139)
  await ui.update(view(false, false, true))
  ui.draw()
  expect(ui.find('empty-main').h).toBe(2199)
  ui.draw(375, 740, true)
  expect(ui.find('main').style.hidden).toBe(true)
  expect(ui.find('conv-empty').h).toBeGreaterThan(0)
  ui.unmount()
})

it('renders rich runs, replies, notices and selectable choices, never fetching remote image data', async () => {
  const ui = await mount(
    <div>
      <MessageItem
        mine={false}
        message={{ id: '1', text: 'hello', createdAt: 1, replyTo: '2' }}
        replied={{ name: 'you', text: 'ok' }}
        onReply={noop}
        onCopy={noop}
      />
      <div className="md">
        <p>
          <a href="https://example.com">text</a>
          <br />
          <del>removed</del>
        </p>
        <blockquote>quote</blockquote>
        <pre>
          <code>{'x\n'.repeat(25)}</code>
        </pre>
        <ol>
          <li>number</li>
        </ol>
        <ul>
          <li>bullet</li>
        </ul>
      </div>
      <div className="request-banner">
        <div className="request-actions">
          <input />
          <button className="btn small">add</button>
        </div>
      </div>
      <div className="agent-turn">
        <details className="reason" open>
          <summary>reason</summary>
          <div>why</div>
        </details>
        <div className="failure">fail</div>
        <div className="metrics">1 token</div>
      </div>
      <div className="composer-reply">
        <span>reply</span>
      </div>
      <div className="options-form">
        <legend>choose</legend>
        <div className="options-choices">
          <label className="options-choice">
            <input type="checkbox" checked readOnly />
            <span>A</span>
          </label>
          <input type="radio" />
        </div>
        <div className="options-footer">
          <button disabled>Submit</button>
        </div>
        <span className="options-status">sent</span>
        <div className="options-error">error</div>
      </div>
      <div className="chat-empty">
        <button className="load-more">older</button>
      </div>
      <img src="https://example.com" />
      <div className="toast">sent</div>
    </div>,
  )
  ui.tree.hover = ui.find('msg')
  ui.draw(390, 4000, true)
  expect(ui.find('img').image).toBeUndefined()
  expect(ui.find('a').parent!.runs.map((r) => r.text)).toEqual(['text', 'removed'])
  expect(ui.find('toast').y).toBeLessThan(4000)
  ui.tree.hover = ui.find('btn')
  ui.draw(800, 4000)
  ui.unmount()
})
it('uses the same form tree for narrow profiles, model settings, tabs and actions', async () => {
  const view = (initial: 'agents' | 'new' | 'model', linked = false) => (
    <PersonalSettings
      key={initial + linked}
      initial={initial}
      state={{
        agents: [agent],
        model: { baseURL: 'https://example.com', model: 'model' },
        agent: linked ? 'linked' : 'available',
      }}
      onChange={noop}
      onRemote={noop}
    />
  )
  const ui = await mount(view('new'))
  ui.draw(390)
  expect(ui.find('personal-fields').children[0]!.w).toBeGreaterThan(
    ui.find('personal-fields').children[1]!.w,
  )
  ui.draw()
  await ui.update(view('agents'))
  ui.tree.hover = ui.find('personal-contact')
  ui.draw()
  expect(ui.find('personal-contact').style.bg).toBe(palette(false).hover)
  await ui.update(view('model'))
  ui.tree.hover = ui.find('primary')
  ui.draw(390)
  ui.draw()
  const form = ui.find('form')
  expect(form.formData().get('model')).toBe('model')
  ui.elements().find((n) => n.props.name === 'model')!.input = ''
  form.props.onSubmit({ currentTarget: form, preventDefault: noop })
  await vi.waitFor(() => expect(form.parent!.parent!.text).toContain('请填写'))
  await ui.update(view('model', true))
  ui.draw()
  expect(ui.find('personal-linked').style.color).toBe(palette(false).ok)
  ui.unmount()
})
it('paints the inspector, rhythm and emotion gauge at both breakpoints', async () => {
  const ui = await mount(
    <div>
      <div className="overlay">
        <div className="dialog wide">
          <header className="dialog-head">
            <h2>Being</h2>
          </header>
          <div className="dialog-body">
            <section className="bp">
              <div className="bp-line">
                <div className="bp-owner">
                  <strong>Name</strong>
                  <small>updated</small>
                </div>
                <button className="icon-btn">X</button>
              </div>
              <div className="bp-tabs">
                <button aria-pressed>State</button>
                <button>Memory</button>
              </div>
              <div className="bp-hero">
                <div
                  className="bp-gauge"
                  style={{ background: 'conic-gradient(green 37%, grey 0)' }}
                >
                  <div>
                    <strong>37</strong>
                    <span>mood</span>
                  </div>
                </div>
                <div className="bp-mood">
                  <h3>Rest</h3>
                  <div className="bp-line">
                    energy <b>42%</b>
                  </div>
                  <div className="bp-track">
                    <i style={{ width: '42%' }} />
                  </div>
                </div>
              </div>
              <div className="bp-rhythm">
                <i className="delivered" />
                <i className="interrupted" />
                <i className="stopped" />
              </div>
              <div className="bp-metrics">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i}>
                    <span>K</span>
                    <b>{i}</b>
                  </div>
                ))}
              </div>
              <div className="bp-drives">
                <div>
                  <span>rest</span>
                  <div className="bp-track">
                    <i style={{ width: '25%' }} />
                  </div>
                  <b>25%</b>
                </div>
              </div>
              <details className="bp-expand" open>
                <summary>
                  details
                  <svg>
                    <path d="M0 0" />
                    <line x1="1" y1="1" x2="2" y2="2" />
                    <rect width={8} height={8} />
                    <circle cx="1" cy="1" r="1" />
                    <polyline points="2,1 2,4" />
                    <polygon points="0,0 2,1 2,4" />
                  </svg>
                </summary>
                <h4>table</h4>
                <table>
                  <tbody>
                    <tr>
                      <th>a</th>
                      <td>2</td>
                    </tr>
                  </tbody>
                </table>
              </details>
              <div className="bp-note">note</div>
              <div className="bp-night">
                <svg />
                <div>
                  <h4>night</h4>
                  <p>hello</p>
                </div>
              </div>
              <div className="bp-edge">
                <svg />
                linked
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>,
  )
  for (const width of [1280, 390]) {
    ui.draw(width)
    const track = ui.find('bp-track')
    expect(track.content[0]!.w).toBeCloseTo(track.w * 0.42)
    expect(ui.find('bp-gauge').w).toBe(width === 390 ? 76 : 96)
    expect(ui.find('bp-metrics').style.grid).toBe(width === 390 ? 2 : 4)
  }
  ui.unmount()
})
it('preserves native input dimensions and handles long tokens and modal content', async () => {
  const ui = await mount(
    <div>
      <div className="chat-form">
        <div className="identity">
          <code>npub</code>
        </div>
        <label className="consent">okay</label>
        <p className="hint">hint</p>
        <code className="secret">secret</code>
        <details open>
          <summary>recover</summary>
        </details>
        <img className="qr" src="data:image/png;base64,AA" />
      </div>
      <div className="history-list personal-list">
        <ul>
          <li>
            <button aria-current="true" className="personal-contact">
              <span>
                <strong>Name</strong>
                <small>text</small>
              </span>
            </button>
          </li>
        </ul>
      </div>
      <div className="personal-confirm">
        <p>Delete?</p>
        <div className="row-end">
          <button className="btn danger">Confirm</button>
        </div>
      </div>
      <div className="field">
        <input type="password" value="password" readOnly />
      </div>
      <textarea value={'test🚲'.repeat(200)} readOnly />
      <div className="error">error</div>
    </div>,
  )
  ui.tree.active = ui.find('textarea')
  ui.draw(390, 2000, true, { from: 1, to: 4, blink: true, keyboard: true })
  expect(ui.find('input').runs[0]?.text).toBe('••••••••')
  expect(ui.find('textarea').runs.length).toBeGreaterThan(1)
  ui.unmount()
})
it('reorders retained instances without duplication', () => {
  const tree = new Tree(),
    n = tree.instance('div', {}),
    a = tree.instance('span', {}),
    b = tree.instance('button', { 'aria-selected': false })
  insert(tree, n)
  insert(n, b)
  insert(n, a, b)
  insert(n, a)
  expect(n.children).toEqual([b, a])
  expect(n.querySelector()).toBe(b)
  remove(n, a)
  expect(a.parent).toBeUndefined()
})

it('updates dialog disclosure, clips narrow graphemes and preserves inline selection', async () => {
  const view = (open: boolean) => (
    <main>
      <div className="overlay">
        <div className="dialog">
          <div className="dialog-body">
            <div className="chat-form">
              <details open={open}>
                <summary>summary</summary>
                <p>secret</p>
              </details>
            </div>
            <button className="icon-btn" aria-expanded>
              X
            </button>
            <span className="chat-subtitle-text">title</span>
            <span className="conn-dot" />
            <span className="agent-activity">busy</span>
            <button className="btn ghost">tap</button>
            <button className="personal-contact">name</button>
            <div className="search">
              <input placeholder="query" />
            </div>
            <p>
              ab<strong>{'💾'.repeat(200)}</strong>
            </p>
            <div>
              {'\n'}
              <p>line</p>
            </div>
            <code>
              {'\n'}
              <div>contents</div>
            </code>
            <p>
              ab<strong>cde</strong>
            </p>
          </div>
        </div>
      </div>
    </main>
  )
  const ui = await mount(view(false))
  ui.tree.hover = ui.find('ghost')
  ui.tree.active = ui.find('input')
  ui.draw(380, 800, true)
  expect(ui.find('details').content).toHaveLength(1)
  expect(ui.find('ghost').style.bg).toBe(palette(true).hover)
  await ui.update(view(true))
  ui.draw(90, 800, false, {
    from: 0,
    to: 0,
    blink: false,
    keyboard: true,
    selection: { node: ui.find('summary'), start: 1, end: 3 },
  })
  expect(ui.find('details').content).toHaveLength(2)
  ui.draw(400, 800)
  expect(ui.find('strong').parent?.runs.length).toBeGreaterThan(1)
  ui.unmount()
})

it('preserves the distance from the newest message after prepending a history page', async () => {
  const rows = (count: number) => (
    <div className="messages">
      {Array.from({ length: count }, (_, i) => (
        <div key={count - i}>message</div>
      ))}
    </div>
  )
  const ui = await mount(rows(40))
  ui.draw(1024, 420)
  const list = ui.find('messages')
  const distance = list.scrollHeight - 70
  await ui.update(rows(65))
  list.anchor = distance
  ui.draw(1024, 420)
  expect(list.scrollTop).toBeGreaterThan(70)
  expect(list.scrollHeight - list.scrollTop).toBe(distance)
  expect(list.anchor).toBeUndefined()
  ui.unmount()
})
