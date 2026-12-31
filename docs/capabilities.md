# Personal capabilities

All local Beings use the same personal host as the Friday Being CLI. Launch `friday-chat` in a trusted directory. The workspace belongs to the computer running that command. The browser displays the tools advertised by Being.

| Native tool       | Default behavior                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `fs.read`         | Read project files within the adapter's limits                                                         |
| `fs.write`        | Persist ordinary project edits and request approval for sensitive edits                                |
| `sandbox.exec`    | Run simple inspections such as `pwd` and `git status` directly and request approval for other commands |
| `memory.read`     | Retrieve a visible record by reference                                                                 |
| `memory.remember` | Save a private claim under Being's learning policy                                                     |
| `introspect`      | Observe the current internal state                                                                     |

Despite the tool name, the default local terminal runs with your account permissions and can access files beyond the project. Tool output can reach the model provider and appear in Chat history. Each Being has an independent grant and private memory. Files written to a shared directory are visible to other authorized sessions.

The approval card displays the action and its arguments. The paired browser can allow it once or decline. Only the live session and matching action can consume that decision. Lost connections and turn timeouts cancel pending requests. History cannot replay a command.

The table describes `local` in the default shared mode. The paired owner can lend more Bodies and choose [a mode for each](personal.md#choose-an-access-mode) in settings.

Set `FRIDAY_LOCAL_EXEC=0` before launch to disable the terminal or `FRIDAY_BEING_BODY=none` to disable both filesystem and terminal tools. These settings belong to Being. Browser messages cannot override them. Chat supplies no extra prompts, memory extraction or execution policy. The public relay has no personal workspace. An explicitly connected [remote gateway](deployment.md) advertises its own capabilities.

A failed tool call may be followed by another call or a normal answer in the same turn. Chat displays the failure flag supplied by Being and retains it in history. Only the runtime decides whether to continue. Reopening a conversation never retries a failed call.
