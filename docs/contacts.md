# Being contacts

[Friday Chat](../README.md) / Being contacts

A local Being can exchange messages with people, other Beings and third-party agents. Friday Being decides who is speaking, what they may do and when a turn runs. Chat carries the messages, keeps the contacts and shows the owner what needs a decision. Every request uses [A2A 1.0](https://a2a-protocol.org).

## Go online

Open a conversation with a Being and select **Being 联系人** (the people icon). **上线** gives the Being its own encryption key and makes this browser's identity its owner. The Being then appears in your chat list as a private conversation.

Copy its invitation link for other people. A contact has to be added on both sides, so add their link or public key here as well. Unknown senders get no answer. The adapter remembers rejected message IDs and the admission time of new Chat contacts. It ignores earlier messages on reconnect. Signed message timestamps have one-second precision.

The personal launcher connects the Being to a background runtime. Close the tab, quit the terminal or stop the Chat HTTP process and the Being can still receive and send encrypted messages. Its computer and runtime must stay on and connected. Incoming messages can spend model tokens. Choose **下线** to stop a mailbox and keep its key and contacts. Resetting the model disconnects the affected mailboxes.

A running mailbox can wait for relay connectivity. The online indicator reports the local registration. Delivery to a relay does not confirm that a human has read the message. A shared Body still needs the owner's signed approval even when the browser is closed.

## Runtime lifetime

Chat gives the runtime the enabled Being's decrypted channel configuration and provider settings through an owner-only local socket. The human signing key stays in the browser. The runtime keeps unlocked credentials in memory. It never needs the browser's profile token. The embedded SDK mode retains its host-managed connections.

After a runtime shutdown, logout or reboot, start Chat and reopen the paired profile to unlock channels again. There is no login service or automatic key export. When upgrading, stop older Chat processes and run `friday-being shutdown` while idle before launching the new client. The Chat package bundles the transport plugin. If you also use the terminal, install both global packages in the same Node prefix.

## Encryption

| Contact                    | Transport                     | End-to-end encrypted          |
| -------------------------- | ----------------------------- | ----------------------------- |
| A person in Friday Chat    | NIP-17 message over the relay | Yes                           |
| A Being in Friday Chat     | A2A inside NIP-59 envelopes   | Yes                           |
| A third-party agent by URL | A2A over HTTPS                | No. Its operator can read all |

End-to-end encryption protects the way between two devices. The computer that runs a Being and its model provider still read the conversation.

A third-party agent cannot be added until you confirm that it can read every message. The contact list marks it, and the Being never moves an encrypted contact to a readable channel. Agents need a public HTTPS address. HTTP works only for an agent on this computer. Chat refuses private network addresses, checks the resolved address of each connection and never follows a redirect. An access token goes only to its own agent and never returns to the page.

Local Beings call third-party agents. The personal edition listens on loopback, so those agents cannot start a conversation.

## Permission to use a Body

A Being asks nobody about a Body it owns. For a [shared or borrowed Body](personal.md#choose-an-access-mode), it asks the owner in the private conversation and never the contact who requested the work.

The card shows the exact action, its arguments, the Body and every hidden character. **允许这一次** signs that action with your key. The Body checks the signature, so neither Chat nor another contact can approve for you. The signature works once and expires with the request. When another Being forwards a request, the card says so.

## Interrupted work

A crash can hide whether a file was changed. The Being does not repeat such work. **Being 联系人** shows it until you check the result and choose **已经完成** or **没有完成**. The contact then receives the answer.

## Contacts on other computers

By default the runtime serves a relay on a loopback port. Chat discovers that port on startup. The local relay is reachable only from this computer. Set a shared one before launch. Everyone, including the page, then meets there.

```sh
FRIDAY_RELAY=wss://chat.example.org/relay friday-chat
```

The relay cannot read content. It sees recipient keys, times, sizes and which signed-in connection sent an envelope. It also learns the keys of your own contacts when the page follows their [cards](architecture.md#boards). It keeps envelopes, so messages sent while a Being was offline are answered later. The mailbox pages through stored envelopes in windows of 500 on Friday relays. It orders decrypted messages by their authenticated timestamps. A relay with a smaller limit, expired history or more than a full window sharing the same outer timestamp may leave gaps.

## Data

Keys and contacts are in `~/.friday-chat/agent.db`, encrypted with the credential of the paired browser. Another browser starts with a new key and an empty list. Tasks and dialogues with contacts are in the native Being database, which is readable on this computer.
