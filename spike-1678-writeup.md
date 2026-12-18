## Spike #1678: what we found

In short: Studio already gets everything it needs to show a sub-agent's conversation on its own. The parent's stream carries each sub-agent's messages, tagged with the tool call that started it. Sub-agents get Studio's MCP tools by default. Studio can't yet tell which sub-agent made a call, but the CLI already sends what it needs on every call, and adding it is a small protocol change. A sub-agent's worktree can be found from several sources, and none of them needs Studio to start the agent. Branch `spike/subagent-conversations` shows one sub-agent's conversation as its own read-only view, fed only from the parent's stream.

Versions checked: `@anthropic-ai/claude-agent-sdk` 0.3.310 (CLI 2.1.310), Studio main at 34fd8b30.

### 1. Sub-agent output

**Answer: it is already captured. Only the view was missing.** The issue said Studio drops these messages. That was true once, but it is out of date.

- The SDK puts `parent_tool_use_id` on every message: `SDKAssistantMessage`, `SDKUserMessage`, `SDKPartialAssistantMessage` and `SDKToolProgressMessage` (sdk.d.ts). Without the option, only a sub-agent's tool_use and tool_result blocks come through. With `forwardSubagentText: true`, its text and thinking come through as well. The SDK's own doc comment says this option exists "so consumers can render a nested transcript".
- The Claude harness turns that option on (`plugins/claude-harness/src/options.ts`, `forwardSubagentText: true`). It reads the tag in `events.ts` (reading `parent_tool_use_id`) and sends each event with a `parentToolId` (`src/shared/api/ai/ai-event-types.ts`, `AiEventBase.parentToolId`). The `task_started` / `task_progress` / `task_notification` system messages also carry `task_id` and `tool_use_id`. These come through as `AiTaskStartedEvent.taskId` / `toolId`.
- The Agent service files each item under its Task tool item (`AgentItem.parentToolId`). The chat already draws each sub-agent as a nested "lane" under the tool row that started it (`agent-chat.ts`, `laneFor`), recursively and with its own token count. Specs: `agent.spec.ts` `subagent_*` and `agent-chat.spec.ts` `subAgent_rendersItsActivityAsANestedTimeline_notAFlatList`.
- Two ids name a sub-agent. One is the `tool_use_id` of the Agent/Task call, which Studio uses as the lane id. The other is the SDK's `agent_id`, which is the same value as `task_id`. The `task_started` message links the two (`task_id` + `tool_use_id`). `SDKAssistantMessage` also carries `agent_id` and `subagent_type` directly.
- **Codex:** the harness (`plugins/codex-harness/src/main.ts`, `translateItem`) handles only `commandExecution`, `fileChange`, `mcpToolCall`, `webSearch` and `agentMessage`. Anything else is dropped (`default: break`). It never reads a thread id from a notification. As far as I know, Codex's app-server has an experimental multi-agent feature: collab tool-call items that spawn child threads, whose items arrive under the child's own `threadId`. I could not check this against the pinned `@openai/codex` 0.162.1, because it isn't installed here. If the feature is on, the current harness would either drop child activity or mix it into the parent's text with no tag. Supporting it would mean mapping child `threadId` → `parentToolId` in the harness.
- **AI SDK:** it has no sub-agents. `plugins/ai-sdk-harness/src/main.ts` runs one `streamText` loop with Studio's tools, so nothing needs tagging.

### 2. Studio's MCP tools in sub-agents

**Answer: yes, by default.**

- The SDK's `AgentDefinition.tools` says: "If omitted, inherits all tools from parent". MCP tools are only removed by an explicit `disallowedTools` entry such as `mcp__studio__*`. Studio passes no `agents` option, so the built-in types apply. `general-purpose` has every tool. `Explore` and `Plan` have every tool except the editing ones, and that still includes MCP tools.
- Studio's tools reach the SDK as one in-process MCP server, `mcpServers: { studio }` (`plugins/claude-harness/src/tools.ts`). Sub-agents run inside the same CLI process and share that connection.
- **Direct evidence: this spike was run by a sub-agent.** The parent started it with the Agent tool (`isolation: worktree`), and it has 44 `mcp__studio__*` tools: board_claim/read/update/release; create_file, create_folder, delete_path, rename_path; open_file, open_document, read_document, read_active_document, edit_document, replace_document, save_document, list_open_documents, open_diff, reveal_in_explorer; read_source_control_status; open_terminal, list_terminals, read_terminal_output, write_terminal_input; list/save/delete_run_configurations; load_skill; and 16 `hosting_*` tools (issues, sub-issues, labels, PRs, CI runs). They came as deferred tools, loaded through tool search. I called `board_claim` (worker "Agent #1678") and `board_update` (stage testing), and both worked. This matches the 2026-12-04 run, where a sub-agent called `board_update` itself. The overnight builders used `gh` for PRs because the brief told them to, not because the tools were missing.
- One caveat (it bears on question 4): a Studio tool always runs in the **parent's** run context. File tools resolve relative paths against the parent's workspace root (`studio-tools.ts`, `refuseOutsideConfinement`, `context.workspaceRoot`). So a worktree sub-agent calling `create_file` with a relative path writes into the main checkout, not its worktree. `read_source_control_status` likewise reports the main checkout. Absolute paths into `.claude/worktrees/…` are allowed, because they are inside the root.

### 3. Attribution

**Answer: not today, but the CLI sends what is needed on every call.**

- Today, the harness's `tools/call` handler (`tools.ts`) sends Studio only `{ kind: 'tool', name, input }` (`agent-protocol.ts`). Studio runs it under the parent's `AgentRunContext`. `board-tools.ts` records `conversation: context.agentSessionId`, which is the **parent's** session. The worker name is whatever the model passed to `board_claim`. This is why the board panel's comment says a sub-agent has no conversation of its own to open (#1678).
- **The key:** the CLI puts `_meta: { "claudecode/toolUseId": <tool_use id> }` on every MCP `tools/call`. I confirmed this in the 2.1.310 binary: the MCP call path builds `{…, "claudecode/toolUseId": D, …}`. An in-process MCP server receives the JSON-RPC request unchanged, so `request.params._meta['claudecode/toolUseId']` is there in our handler. In the stream, that tool_use block reaches the harness in an assistant message whose `parent_tool_use_id` names the sub-agent. The harness already parses every such block, so it can keep a `toolUseId → parentToolId` map and look the call up.
- The CLI also has `claudecode/agentId` / `claudecode/agentType` meta. However, the binary attaches it only for one particular first-party server (a server-name check), not for ours, so it can't be relied on.
- Other sources, all already in the harness: `canUseTool`'s options carry `toolUseID` and `agentID` ("If running within the context of a sub-agent, the sub-agent's ID"), and the harness's gate already sees Studio tools there. `PreToolUse`/`PostToolUse` hook input carries `agent_id`, `agent_type` and `tool_use_id`.
- What is needed: an optional `toolUseId` and `parentToolId` (or `agentId`) on the `tool` ask, which is a minor protocol bump; Studio putting them on the run context for that call; and `board-tools.ts` recording `{ conversation, lane: parentToolId }`. A card then knows its worker's conversation **and** lane, so "Open Conversation" can open the sub-agent's own view from the branch below. Worker names can still be self-reported, but Studio can then check that the same lane always reports as the same worker.
- Not yet checked end to end: that `_meta` survives the SDK's in-process transport into our handler. A one-line `note()` of `request.params._meta` in `tools.ts`, run in dev, confirms it.
- Codex: its Studio MCP server is plain HTTP on loopback, shared by any child threads. I haven't verified whether Codex sends anything similar in `_meta`. Without it, calls from child threads can't be told apart.

### 4. Worktree

**Answer: yes. There are several sources, and the best one is live.**

- The Agent call's own input contains `isolation: "worktree"`. Studio already keeps it as the Task tool item's `toolInput`.
- Live: `PreToolUse`/`PostToolUse` hook input has `cwd` next to `agent_id` (`BaseHookInput`). For a worktree sub-agent this should be the worktree path. That is my reading of the types, not yet confirmed in a capture.
- On completion: `AgentOutput.worktreePath` / `worktreeBranch` (sdk-tools.d.ts) arrive in the Agent tool's result, so too late to be useful while the sub-agent runs.
- By name: the CLI names them `.claude/worktrees/agent-<id>` on branch `worktree-agent-<id>`. This spike runs in `.claude/worktrees/agent-aee8ac2bc442dc9bc` on `worktree-agent-aee8ac2bc442dc9bc`. With git worktrees replacing containers (#1677), Studio sees them all in `git worktree list`, so a sub-agent can be matched to its worktree by `agent_id`.
- Avoid the `WorktreeCreate` hook: defining one **replaces** the CLI's worktree creation (the hook must return `worktreePath`), so it is not a passive observer.
- Self-reported: `board_claim`/`board_update` take `branch`, which the board already records.

### What the branch shows

Branch `spike/subagent-conversations` (throwaway, no PR):

- `src/shared/angular/components/agent-chat/sub-agent-view.ts`: `subAgentItems(items, lane)` cuts one sub-agent out of the parent's items. It keeps the lane's descendants and lifts its direct children to the top, so a sub-agent's own sub-agents still nest. Also `subAgentOf` and `subAgentWorking`.
- `AgentChat` gains a `lane` input (for a host such as a Mission Control group or a board card) and an **Open** button on every sub-agent lane header. Either one switches the chat to that sub-agent's conversation alone. It is read-only: the composer is replaced by a bar with the sub-agent's type and task, Working…/Finished, and "Back to Conversation" (shown only when the user opened it). "Working" follows the Task item's state, so a background sub-agent still shows as working after the parent's turn ends. The view updates live because it is computed from the parent's items.
- Specs: `sub-agent-view.spec.ts` (filtering, lifting, nested lanes, parent left untouched, unknown lane, working state) and two in `agent-chat.spec.ts` (open, read-only, back; a host-given lane has no way back).

**How Matthew can try it** (I can't run dev Electron in the sandbox): check out the branch (`git switch spike/subagent-conversations`) and start Studio as usual (`STUDIO_SKIP_SETUP=1`). In an agent conversation on the Claude harness, ask for something that starts a sub-agent, for example "use an Explore agent to find where the board tools are defined". The tool row becomes a lane with an **Open** button on its header. Click it to see only that sub-agent's conversation, updating live, with no composer. Click **Back to Conversation** to return. Nothing in the harness changed, so the installed Claude harness plugin works as it is.

### Recommendation for #1683

1. **Attribution first** (a small protocol minor bump plus a claude-harness release): send `_meta['claudecode/toolUseId']` → `parentToolId` on the `tool` ask, put it on the run context, and record `lane` on board entries. This is the only missing piece needed before cards can name their sub-agent.
2. **Lift the sub-agent view into the dock** (#1689/#1684): host `<app-agent-chat [lane]>` as a read-only tab in the agent's Mission Control group, and let the board card's "Open Conversation" open the card's lane.
3. **Worktree on the card:** take `cwd` from the PreToolUse hook (or match `agent-<id>` against `git worktree list` from #1677) and send it with the task events, so the card links to its worktree without the agent having to report it.
4. **Make Studio tools worktree-aware:** once a call is attributed, resolve relative paths and `read_source_control_status` against the sub-agent's worktree, not the parent's root. Until then, the builder brief should tell sub-agents to pass absolute paths to Studio's file tools.
5. **Codex:** check whether the pinned Codex has multi-agent enabled and, if so, map child `threadId`s to lanes. The AI-SDK harness needs nothing.
