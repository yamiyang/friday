import type { MessagePosition } from './cards/host/message'
import { signal } from '@kinyo/ui'
import { composerCard, messageCards, messagePlugins } from './cards/catalog'
import { emptyBoard, type Board, type SessionSummary } from '@friday/schema'
import { createBeingBoards } from './cards/host/being-boards'
import type { BoardPair, Direct, DirectState } from './direct'
import { createConversations } from './conversation/conversations'
import type { Scope } from './cards/templates'
import type { Connection } from './Dialogs'
import { announce } from './host'
import { loadPersonal, localConnection, type PersonalState } from './personal'
import { createUnifiedSessions } from './sessions'

export type Panel =
  | '新建聊天'
  | '新建群聊'
  | '我的邀请链接'
  | '我的资料与设置'
  | '连接 Being'
  | 'Being 设置'
  | '联系人信息'
  | '历史对话'
  | '主页'
  | 'Being 联系人'
  | '组织架构'
  | '卡片'
export type SettingsTab = { initial: string; agentId?: string }

/** State shared by the main canvas and the dialog canvas. */
export function createChat(direct: Direct, reload: () => void, initial?: PersonalState) {
  const personal = signal(initial)
  const remote = signal<Connection | undefined>(undefined)
  const tab = signal<SettingsTab>({ initial: 'agents' })
  const snapshot = signal<DirectState>({ connected: false, peers: [] })
  const selected = signal<string | undefined>(undefined)
  const selectedSession = signal<string | undefined>(undefined)
  const selectedUnified = signal<
    (SessionSummary & { target?: { id: string; name: string } }) | undefined
  >(undefined)
  const unified = createUnifiedSessions()
  const panel = signal<Panel | undefined>(
    initial && !initial.agents.some((agent) => agent.model) && !location.hash.startsWith('#/add?')
      ? 'Being 设置'
      : undefined,
  )
  const invite = signal('')
  const toast = signal('')
  /** Set while editing my own cards from my profile, not those of the open conversation. */
  const mine = signal(false)
  const conversations = createConversations((id) => {
    const state = personal.value
    const profile = state?.agents.find((agent) => agent.id === id)
    return state && profile ? localConnection(profile) : remote.value
  })
  const cardDialog = signal<import('@kinyo/ui').Node | undefined>(undefined)
  const beings = createBeingBoards()
  // A gateway connection has its own row and cannot replace a local Agent.
  const gatewayId = initial ? 'remote' : 'agent'
  let timer: ReturnType<typeof setTimeout>

  function notify(text: string) {
    clearTimeout(timer)
    toast.value = text
    if (!text) return
    announce(text)
    timer = setTimeout(() => {
      toast.value = ''
    }, 2500)
  }
  const show = (next?: Panel) => {
    panel.value = next
  }
  const peerOf = () => snapshot.value.peers.find((p) => p.pubkey === selected.value)
  const profileOf = () => personal.value?.agents.find((a) => a.id === selected.value)
  const latest = (id: string) => personal.value?.history?.[id]?.session

  const sessionOf = (id: string) => conversations.threads.value[id]?.session ?? latest(id)
  /** What the other side of a conversation shows to me. */
  function boardsOf(id: string): BoardPair | undefined {
    if (id === direct.identity.pubkey)
      return { public: snapshot.value.board ?? emptyBoard(), session: emptyBoard() }
    if (personal.value?.agents.some((a) => a.id === id)) {
      const session = sessionOf(id)
      return { public: beings.get(id), session: session ? beings.get(id, session) : emptyBoard() }
    }
    return snapshot.value.peers.find((p) => p.pubkey === id)?.boards
  }
  /** What can be edited here: the boards of a local Being, or my own. */
  function boardTarget() {
    const profile = mine.value ? undefined : profileOf()
    if (profile) {
      const save = (board: Board, scope: Scope) =>
        beings.save(profile.id, board, scope === 'session' ? sessionOf(profile.id) : undefined)
      const supplied = beings.supplied(profile.id)
      return { being: true, ...boardsOf(profile.id)!, supplied, save }
    }
    const peer = peerOf()
    const save = (board: Board, scope: Scope) =>
      direct.show(board, scope === 'session' ? peer!.pubkey : undefined)
    return {
      being: false,
      public: snapshot.value.board ?? emptyBoard(),
      session: peer?.boards?.mine,
      supplied: [],
      save,
    }
  }
  /** A conversation gets its identity with the first message. A session board needs it now. */
  function claimSession(id: string) {
    if (!sessionOf(id)) conversations.reset(id)
    return sessionOf(id)!
  }
  function editCards() {
    mine.value = false
    const profile = profileOf()
    if (profile) claimSession(profile.id)
    show('卡片')
  }
  /** Read a local Being again. The boards of a contact arrive on their own. */
  const refreshBoards = () => {
    const id = profileOf()!.id
    return beings.refresh(id, claimSession(id))
  }

  function myCards() {
    mine.value = true
    show('卡片')
  }

  function markRead() {
    const peer = peerOf()
    if (peer?.unread) void direct.read(peer.pubkey).catch(() => notify('未能标记为已读'))
  }
  function open(id?: string) {
    const hadSession = selectedSession.value
    selected.value = id
    selectedSession.value = undefined
    selectedUnified.value = undefined
    show()
    notify('')
    if (id && profileOf()) {
      const latestSession = latest(id)
      if (latestSession && hadSession) conversations.openSession(id, latestSession)
      else conversations.open(id, latestSession)
    }
    markRead()
  }
  function openSession(id: string, session: string) {
    selected.value = id
    selectedSession.value = session
    selectedUnified.value = undefined
    show()
    notify('')
    if (profileOf()) conversations.openSession(id, session)
    markRead()
  }
  function openUnified(session: SessionSummary, target?: { id: string; name: string }) {
    selectedUnified.value = target ? { ...session, target } : session
    selected.value = 'unified:' + session.id
    selectedSession.value = undefined
    show()
    notify('')
  }
  function newPersonalSession(id: string) {
    selectedSession.value = undefined
    conversations.reset(id)
    selected.value = id
    selectedUnified.value = undefined
    show()
    notify('')
  }
  function newDirectSession(id: string) {
    const session = direct.newSession(id)
    openSession(id, session)
    return session
  }
  function agents() {
    const state = personal.value
    const list = (state?.agents ?? []).map(({ id, name, model }) => ({
      id,
      name,
      connected: !!model,
    }))
    const gateway = remote.value
    if (!state || gateway)
      list.push({ id: gatewayId, name: gateway?.info.name ?? 'Friday', connected: !!gateway })
    return list
  }
  function link() {
    const profile = profileOf()
    return profile ? localConnection(profile) : remote.value
  }
  function preferences(initial: SettingsTab['initial'], agentId?: string) {
    tab.value = { initial, agentId }
    show('Being 设置')
  }
  function settings() {
    const profile = profileOf()
    if (peerOf()) show('联系人信息')
    else if (profile) preferences('agents', profile.id)
    else show('连接 Being')
  }
  function update(next: PersonalState, changedId?: string) {
    const has = (id?: string) => next.agents.some((a) => a.id === id)
    for (const previous of personal.value!.agents) {
      if (!changedId || previous.id === changedId || !has(previous.id))
        conversations.reset(previous.id)
    }
    personal.value = next
    if (next.sessions) {
      unified.startPolling()
      void unified.refresh()
    }
    open(has(changedId) ? changedId : has(selected.value) ? selected.value : next.agents[0]?.id)
  }
  function connect(value?: Connection) {
    conversations.reset(gatewayId)
    remote.value = value
    open(value || !personal.value ? gatewayId : personal.value.agents[0]?.id)
  }
  async function ask(message: string, parts?: import('@friday/schema').Part[]) {
    const target = link()
    if (!target || (profileOf() && !target.info.model)) {
      settings()
      return false
    }
    const sent = await conversations.send(selected.value!, target, message, parts)
    if (sent && personal.value?.sessions) void unified.refresh()
    return sent
  }
  function add() {
    invite.value = ''
    show('新建聊天')
  }
  function start() {
    if (personal.value?.sessions) {
      unified.startPolling()
      void unified.refresh()
    }
    if (initial) beings.start()
    void direct
      .start((next) => {
        snapshot.value = next
        markRead()
      })
      .catch(() => notify('无法打开本地消息库，请检查浏览器存储权限。'))
    function hash() {
      if (!location.hash.startsWith('#/add?')) return
      invite.value = location.hash
      show('新建聊天')
      history.replaceState(null, '', location.pathname)
    }
    hash()
    window.addEventListener('hashchange', hash)
    return () => {
      window.removeEventListener('hashchange', hash)
      clearTimeout(timer)
      unified.stopPolling()
      direct.stop()
      beings.stop()
      conversations.dispose()
    }
  }
  return {
    direct,
    reload,
    personal,
    remote,
    tab,
    snapshot,
    selected,
    selectedSession,
    selectedUnified,
    unified,
    panel,
    cardDialog,
    messagePlugins,
    composerCard,
    messageCards(
      agent: string,
      message: import('@friday/schema').ChatMessage,
      position: MessagePosition,
    ) {
      const boards = boardsOf(agent)!
      const { id: messageId, turnId, sessionId, senderId, createdAt, status } = message
      return messageCards(
        {
          agent,
          messageId,
          turnId,
          sessionId,
          senderId,
          createdAt,
          status,
          data: boards.session.data,
          show: (node) => {
            cardDialog.value = node
          },
        },
        position,
        boards.public.data.disabledCards,
      )
    },
    invite,
    toast,
    conversations,
    notify,
    show,
    peerOf,
    profileOf,
    latest,
    open,
    openSession,
    openUnified,
    newPersonalSession,
    newDirectSession,
    agents,
    link,
    preferences,
    settings,
    boardsOf,
    boardTarget,
    editCards,
    refreshBoards,
    myCards,
    update,
    connect,
    ask,
    add,
    start,
  }
}
export type Chat = ReturnType<typeof createChat>

/** The personal build reads local settings before it can show any conversation. */
export function createShell(direct: Direct, reload: () => void) {
  const chat = signal<Chat | undefined>(undefined)
  const failed = signal(false)
  let stop = () => {}
  function enter(initial?: PersonalState) {
    const next = createChat(direct, reload, initial)
    stop = next.start()
    chat.value = next
  }
  function load() {
    failed.value = false
    void loadPersonal({ key: direct.identity.pubkey, name: direct.name }).then(enter, () => {
      failed.value = true
    })
  }
  if (document.querySelector('meta[name="friday-mode"][content="personal"]')) load()
  else enter()
  return { chat, failed, load, skip: () => enter(), dispose: () => stop() }
}
export type Shell = ReturnType<typeof createShell>
