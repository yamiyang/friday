# Chat 群聊（第一版）

Chat 群聊由本地 Chat 服务端（`server/groups.ts`）作为 source of truth，界面复用现有 `GroupAvatar`、Sidebar `groupRow`、`SessionView` 和 `Composer`。群消息复用 `packages/core` 的共享密钥群协议（`createGroup` / `groupInviteLink` / `parseGroupInvite` / `sealGroupMessage` / `openWrapAs`），不解析 A2A，也不做 Agent 专属界面。

## 数据与身份

- `agent.db` 新表：`groups`、`group_messages`、`group_reads`；群记录、群密钥、本地群身份和消息内容均通过现有 BrowserStore codec 加密存储。
- 群 id 为群公钥（`GroupKey.pubkey`）。成员结构：`{ id, name, kind: 'human'|'being'|'agent', role: 'owner'|'participant'|'observer', address? }`；owner 固定为本地 owner 成员。
- **本地群身份**：第一版由 Chat 服务端为本地 owner 和本地 Being 成员用 `createIdentity()` 生成群身份（nsec 加密存 `agent.db`，仅本地 Chat 服务持有）。浏览器 direct identity 不参与群签名，PWA 不直连 relay。
- **远端人类成员**：通过群邀请链接（`#/join?k=<group nsec>&n=<name>&r=<relays>`）使用自己客户端身份加入；该远端 join/成员同步流程后续接入。当前 `join` op 已支持用邀请链接在本机加入并同步 relay 历史。
- `observer` 成员只读：本地 observer 不能发送（`OBSERVER_READONLY`），不生成发送身份，不计未读，也不触发 `@Being` urgent。
- `@Being`：文本中出现 `@<Being 成员名>` 时，消息标记 `urgent: true`（忽略 observer Being），并交给 `GroupBridge` 适配器。

## HTTP `/local/v1/groups`（Bearer 与现有 personal API 相同）

- `list` → `{ groups: GroupSummary[] }`（会同步 relay）
- `create { title, members }` → `{ group, invite }`
- `join { link }` → `{ group }`
- `read { group }` → `{ messages: GroupMessage[] }`
- `send { group, text, sender? }` → `{ ok, message }`（`sender` 仅允许有本地身份的成员；默认 owner）
- `markRead { group }` → `{ ok }`
- `rename { group, title }` → `{ group }`
- `invite { group }` → `{ invite }`
- `members { action: 'add'|'remove'|'role', group, ... }` → `{ group }`

`GroupMessage` 兼容 `SessionMessage`（`senderKind` 为 `human|agent`），额外带 `groupId` 和可选 `urgent: true`。`/local/v1/sessions` 的 `list` 会合并群为 `kind: 'group'`、`id: 'group:<pubkey>'`，因此 Sidebar 复用 `UnreadBadge`/`GroupAvatar`，`SessionView` 按 `group:` 前缀路由到群接口（读取、发送、重命名、markRead）。

## Being 插件桥接

- Chat 侧定义 `GroupBridge` 适配器（`server/groups.ts`），在群消息写入后调用 `notify(group, message)`；urgent 标记已在 `message.urgent` 上。生产环境默认不注入，测试用 fake adapter 验证。
- 计划中的插件接入方式：Chat 本地 HTTP + 0600 bridge secret 文件，供 Being 插件调用 pending/read/send（复用 `/local/v1/groups` 的群逻辑）；不新增 Being runtime op 作为依赖。Being 侧实现另行交付。
