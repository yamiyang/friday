# A roundtable for personal Agents

Use two to five of your own Agents to compare proposals before making a decision. Each member starts independently. You decide who summarizes, how many reviews to request and when to stop. This experiment runs in the personal edition on the `explore/agent-collaboration` branch.

## Try it alongside your current installation

On macOS, download the **friday-chat** artifact for this branch from [GitHub Actions](https://github.com/yamiyang/friday-chat/actions/workflows/verify.yml?query=branch%3Aexplore%2Fagent-collaboration). Extract **Friday-Chat-Lab-Mac.zip** into a permanent location and double-click **Friday Chat Lab.command**. Keep Terminal open. The launcher requires Node.js 22.18 or later.

The Lab launcher uses port 8091 and a separate `.data` directory next to the app. It can [reuse the Friday CLI model](personal.md#reuse-friday-agent). Profiles, workspaces, contacts and browser storage start separately. Loading the page makes no model request. The provider can charge you once you start a discussion.

1. In the browser opened by the Lab launcher, configure a model if prompted. Choose **+ → 新建 Agent** to add a second Agent.
2. Choose **+ → 协作讨论**. Enter one concrete question. Try “How could we host our first book club with 12 readers and one hour?”
3. Pick members and give them optional roles for this discussion, such as event planner and accessibility reviewer. Any member can summarize. Friday can sit out or be removed from the list entirely.
4. Set the call limit. The default reserves one proposal per member and one summary. With two members, move the slider to **5** for both reviews. Select **开始讨论**.
5. Follow the posts as they arrive. Use **停止讨论** to cancel, **调整重试** to change a failed or stopped discussion, or **复制总结** to keep the conclusion. Closing an active discussion also cancels it. Reopen the dialog in the same tab to read the last result. **新讨论** or a reload clears it.

![Choosing a topic, roles and a five-call limit](collaboration-composer.png)

<img src="collaboration-mobile.png" width="310" alt="Two proposals, a review, an abstention and a summary on a phone">

These examples use the local test provider. See the [desktop result](collaboration-desktop.png) for the full conversation layout.

## What each member receives

Each turn uses a fresh Friday SDK session with the selected member's name, temporary role, stage instructions and topic. All members use the personal model configured for this browser. A separate remote gateway connection in a direct chat does not participate.

| Stage | Additional context | Scheduling |
| --- | --- | --- |
| Proposal | None | All selected members start concurrently |
| Review | One other member's published proposal | Active authors review the next active author in roster order, up to the review allowance |
| Summary | The published proposals and reviews in roster order, with attribution | The selected chair identifies agreement, remaining dissent and a next step |

A member can return `[PASS]`. The host also suppresses whitespace-only and repeated posts after normalizing spaces. A skipped slot still costs a call. Fewer than two active proposals skip reviews. If everyone passes, the host ends the discussion without spending a summary call. A summary can itself be skipped.

**Privacy.** Treat the topic, names, temporary roles and all posts as public to the discussion and readable by the configured model provider. The browser submits member IDs and temporary roles. The host resolves names from its own profile. Individual histories, gender, private persona, pinned notes, skills, MCP permissions, terminal and file tools stay out. No room text is written into private memory or the human message relay. Provider retention policies still apply. Avoid placing private information in a name, role or topic.

## Limits and protocol

- With `n` members the integer budget ranges from `n + 1` to `2n + 1`. Each slot allows a single request with up to 1,024 completion tokens and no retry. The output counter uses provider completion usage when available and reserves the full allowance otherwise. Input costs are additional. Stopping prevents later calls while already submitted requests may incur charges.
- The server ends a discussion after three minutes. A provider error cancels sibling requests. Profile changes, pairing transfer, shutdown and disconnect also stop work. Each browser owner can run one discussion at a time. The personal host allows up to eight concurrently and remembers the last 512 owner and request ID pairs in process memory to reject accidental replay.
- `POST /local/v1/collaborate` uses the [personal authentication rules](architecture.md#personal-launcher). Send a fresh version 4 UUID, a topic of up to 3,000 UTF-16 code units, two to five distinct member IDs with roles up to 240 units, and the call budget. Place the chair first. Extraneous fields and unknown members are rejected before any inference.
- The response is a non-cacheable NDJSON stream. A `start` event precedes each stage's `working` events and their matching `post` or `pass` events. The stream ends with `done` and counters, or a fixed `error` code. The model returns a completed answer per slot. Structured reasoning and upstream error bodies stay off the stream. Response bodies are limited to 1 MiB per successful request, and public answers are clipped to fit the synthesis context.

## Design notes

[IdeaCo at 5821afc](https://github.com/yamiyang/IdeaCo/tree/5821afcc9145f1265ad917c036a2e3195867aa1e) inspired the separation of turn coordination from participant state and the option to stay silent. Friday implements these ideas directly with a bounded schedule and its existing SDK. The experiment has no background agents or organizational hierarchy. Multi-user group membership, persistent social memory and authorization for shared tools remain open design questions.

## Verify from source

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm coverage
pnpm pack:chat
pnpm exec playwright install chromium
pnpm smoke:personal
pnpm smoke
pnpm pack:lab
```

The smoke tests use a disposable browser, local provider fixture and temporary installation. They cancel two live HTTP requests to the fixture, retry on a narrow screen and check all five prompts and the resulting event stream. Set `FRIDAY_SMOKE_SHOTS` to an absolute scratch directory to capture the discussion views.
