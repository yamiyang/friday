import { signal } from 'motmot'
import type { Direct, DirectState } from './direct'
import { createConversations } from './conversations'
import type { Connection } from './Dialogs'
import { announce } from './host'
import { loadPersonal, localConnection, type PersonalState } from './personal'

export type Panel =
  | '新建聊天'
  | '我的邀请链接'
  | '我的资料与设置'
  | '连接 Being'
  | 'Being 设置'
  | '联系人信息'
  | '历史对话'
  | 'Being 状态'
  | 'Being 联系人'
export type SettingsTab = { initial: 'model' | 'agents' | 'new'; agentId?: string }

/** State shared by the main canvas and the dialog canvas. */
export function createChat(direct: Direct, reload: () => void, initial?: PersonalState) {
  const personal = signal(initial)
  const remote = signal<Connection | undefined>(undefined)
  const tab = signal<SettingsTab>({ initial: 'model' })
  const snapshot = signal<DirectState>({ connected: false, peers: [] })
  const selected = signal<string | undefined>(undefined)
  const panel = signal<Panel | undefined>(
    initial && !initial.model && !location.hash.startsWith('#/add?') ? 'Being 设置' : undefined,
  )
  const invite = signal('')
  const toast = signal('')
  const conversations = createConversations()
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

  function markRead() {
    const peer = peerOf()
    if (peer?.unread) void direct.read(peer.pubkey).catch(() => notify('未能标记为已读'))
  }
  function open(id?: string) {
    selected.value = id
    show()
    notify('')
    if (id && profileOf()) conversations.open(id, latest(id))
    markRead()
  }
  function agents() {
    const state = personal.value
    const list = (state?.agents ?? []).map(({ id, name }) => ({
      id,
      name,
      connected: !!state!.model,
    }))
    const gateway = remote.value
    if (!state || gateway)
      list.push({ id: gatewayId, name: gateway?.info.name ?? 'Friday', connected: !!gateway })
    return list
  }
  function link() {
    const profile = profileOf()
    return profile ? localConnection(personal.value!, profile) : remote.value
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
    open(has(changedId) ? changedId : has(selected.value) ? selected.value : next.agents[0]?.id)
  }
  function connect(value?: Connection) {
    conversations.reset(gatewayId)
    remote.value = value
    open(value || !personal.value ? gatewayId : personal.value.agents[0]?.id)
  }
  async function ask(message: string) {
    const target = link()
    if (!target) {
      if (profileOf()) preferences('model')
      else settings()
      return false
    }
    return conversations.send(selected.value!, target, message)
  }
  function add() {
    invite.value = ''
    show('新建聊天')
  }
  function start() {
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
      direct.stop()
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
    panel,
    invite,
    toast,
    conversations,
    notify,
    show,
    peerOf,
    profileOf,
    latest,
    open,
    agents,
    link,
    preferences,
    settings,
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
    void loadPersonal().then(enter, () => {
      failed.value = true
    })
  }
  if (document.querySelector('meta[name="friday-mode"][content="personal"]')) load()
  else enter()
  return { chat, failed, load, skip: () => enter(), dispose: () => stop() }
}
export type Shell = ReturnType<typeof createShell>
