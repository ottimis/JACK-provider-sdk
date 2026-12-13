# Changelog

All notable changes to `@ottimis/jack-provider-sdk` will be documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.37.0] — 2026-12-13

### Added

Agent-opened sessions (spec `_shared/specs/agent-opened-sessions.md` §3). Type declarations only, no runtime code.

- `CapabilityMatrix.sessionDelegation?: boolean` — sessions of this provider can be opened and driven by an agent with no human in the turn. Declaring it guarantees: `permissionPrompts: 'none'` is honoured (a call that would prompt is denied, never left waiting); a turn delivered to an evicted session resumes it; every turn ends in an observable settle; `readSessionTranscript` returns the settled turns while the process is alive. Absent/false ⇒ never offered as a target of `jack_session_open`. It does not affect the provider as a caller.

No breaking changes — the field is optional.

## [0.36.0] — 2026-11-01

### Added

Compaction on request (contract `_shared/api/idle-compaction.md` §1). Type declarations only, no runtime code.

- `CapabilityMatrix.compactCommand?: string` — the literal command that compacts a session (Claude: `/compact`), delivered by the host as an ordinary turn, never parsed or composed. Absent ⇒ the provider cannot compact on request and the host never tries.

### Changed

- `CapabilityMatrix.cacheTtlMs` doc comment: it is the fallback until a turn reports `promptCacheTtlMs`, no longer "the suggested default" (`_shared/api/prompt-cache-ttl.md` §3). No type change.

No breaking changes — the field is optional.

## [0.35.0] — 2026-10-03

### Added

Background task output (contract `_shared/api/background-task-output.md` §2). Type declarations only, no runtime code.

- `AgentTaskOutput` — `{ output, totalBytes, truncated }`: the tail of what a background task has written so far.
- `AgentSession.getTaskOutput?(taskId)` — read a task's current output, running or ended; `taskId` from `task_event`. Presence-based (no capability flag): absent ⇒ the host offers no output view; a rejection (task kind the provider can't read, closed session) ⇒ "no output available".

No breaking changes — the method is optional.

## [0.34.0] — 2026-10-02

### Added

Claude Code 2.1.287 alignment (contract `_shared/api/claude-code-2-1-287-contract.md` §2) — primitives a GUI host can drive without knowing the provider. Type declarations only, no runtime code; requires `@ottimis/jack-chat-core` ≥ 0.12.0.

- `AgentQueryOptions.onElicitation?` with `NormalizedElicitationRequest` (`mode: 'form'` + `requestedSchema`, or `mode: 'url'` + `url`) / `NormalizedElicitationResult` (`accept` | `decline` | `cancel`, optional `content`) — input requested by an MCP server. Absent ⇒ the provider declines.
- `AgentQueryOptions.permissionPrompts?: AgentPermissionPrompts` (`'host'` | `'none'`) — `'none'` denies everything that would prompt, for unattended sessions.
- `AgentQueryOptions.promptSuggestions?` — ask for a `prompt_suggestion` after each turn; gated by `CapabilityMatrix.promptSuggestions?`.
- `AgentQueryOptions.ultracode?` + `AgentSession.setUltracode?(on)` — extended-effort coding toggle, separate from `effort`; gated per model by `ProviderModelOption.supportsUltracode?`.
- `AgentSession.sendNow?(prompt)` — deliver now: interrupt the turn, send ahead of the queue, in-flight tools keep running in background; gated by `CapabilityMatrix.sendNow?`.
- `AgentSession.addDirectory?(path)` — add a working directory to a live session.
- `AgentSession.reconnectMcpServer?(name)` / `toggleMcpServer?(name, enabled)` — MCP server control.
- `AgentSession.subscribeCommands?(cb)` — full live slash catalog (`scope: 'wire'`) on start and on every change; returns unsubscribe.

### Changed

- Peer dependency `@ottimis/jack-chat-core` raised to `>=0.12.0` (dev dependency pinned to `0.12.0`).

No breaking changes for providers — every addition is optional and presence-based.

## [0.33.0] — 2026-10-02

### Added

Long-running MCP tool calls — lets a tool wait inside its handler for minutes or hours (Jack's `jack_git_commit` / `jack_git_merge` wait for the human to review a card) without the provider timing it out, and lets the handler learn when the provider gives up on the call. Type declarations only, no runtime code.

- `McpServerCallLimits` — `{ toolTimeoutMs?: number }`, intersected into all three `McpServerSpec` variants (`stdio` / `http` / `sse`): the longest a single tool call on this server may legitimately take. Providers that enforce a per-call timeout (Codex `mcp_servers.<id>.tool_timeout_sec`, default 60 s) raise theirs to at least this value; providers without one ignore it.
- `InProcessMcpServerSpec.toolTimeoutMs?: number` — same contract for in-process servers.
- `InProcessMcpToolCallContext` — `{ signal?: AbortSignal }`, passed as the new optional second argument of `InProcessMcpToolSpec.handler(args, ctx?)`. The signal is aborted when the provider abandons the call (interrupt, timeout, teardown); Claude forwards the `createSdkMcpServer` handler's `extra.signal`. A provider that cannot observe cancellation never passes `signal`.

No breaking changes — existing handlers that take `args` only keep compiling, and every new field is optional.

## [0.32.0] — 2026-09-25

### Added

Update affordance on `detect()` — lets the host offer an "Update" action for an installed runtime without composing the command itself (the `installCommand` precedent, now on the other branch). Type declarations only, no runtime code.

- `ProviderDetectResult` (`installed: true`) `version?: string` — runtime version, display only: rendered verbatim, never compared or parsed by the host. Replaces stashing it in the uninterpreted `details` bag.
- `ProviderDetectResult` (`installed: true`) `updateCommand?: string` — single-line shell command that updates the installed runtime in place (e.g. `claude update`, `npm install -g @openai/codex@latest`). Same contract as `installCommand`: full provider CLI syntax, typed into a shell by the host, never composed or parsed by it.

The `installed: false` branch is unchanged. No breaking changes — both fields are optional.

## [0.31.0] — 2026-09-18

### Added

Host-owned cache of values providers derive from files — lets session discovery skip re-reading and re-parsing transcripts that have not changed on disk. The provider keeps owning *where* its files are and *how* to parse them; the host owns deciding whether it already has the answer. Type declarations only, no runtime code.

- `HostJsonValue` — the JSON-serializable union the host can persist on a provider's behalf.
- `HostFileDerivedCache` — `getOrCompute(filePath, version, compute)` and `prune(root, livePaths)`. Invalidation key is the file's **mtime + size + `version`**: a hit returns the stored value without calling `compute`, a miss stores `compute()`'s result against the `stat` taken before it ran. `null` is stored like any value ("not a session" is remembered too); a failing `stat` drops the row, skips `compute` and returns `null`; a throwing `compute` stores nothing and propagates. `version` is the provider's parser version — **bump it whenever the shape or derivation of the value changes**, or rows written by the old parser keep being served.
- `HostServices.fileCache?: HostFileDerivedCache` — optional, **absent on hosts that predate it**: providers guard and fall back to computing directly. Existing `HostServices` fields are untouched. Host contract: `_shared/api/host-file-cache.md`.

No breaking changes — every addition is additive.

## [0.30.0] — 2026-09-10

### Added

Image content blocks in in-process MCP tool results — lets a tool return pixels (the agent browser's `jack_browser_screenshot`) instead of only a path on disk.

- `InProcessMcpContentBlock` — new exported union for what an `InProcessMcpToolSpec.handler` returns: `{ type: 'text'; text }` or `{ type: 'image'; data: <base64>; mimeType }`. `handler` is now typed as `Promise<{ content: InProcessMcpContentBlock[]; isError?: boolean }>` — a widening, so existing text-only handlers keep compiling.
- `CapabilityMatrix.mcpImageResults?: boolean` — the provider forwards `image` blocks of in-process MCP tool results to the model. Optional (external providers need no change); absent/false ⇒ the host sends text only and a pixel-producing tool must fall back to its text form. Declare it only after verifying image blocks travel end-to-end on the provider's wire.

Authoritative idle — lets the host settle a turn on the provider's idle instead of counting prompts against `turn_result`, which breaks when the runtime merges a mid-turn prompt into the running turn (no own `turn_result` ⇒ the prompt stays in flight forever and idle eviction never fires).

- `CapabilityMatrix.authoritativeIdle?: boolean` — the provider emits `session_state: 'idle'` only once every prompt handed to the backend has been served (merged prompts included) and no background work remains. The host then clears its in-flight prompts, settles the turn and arms idle eviction on idle. Absent/false ⇒ the host keeps counting prompts against `turn_result`, exactly as before. Declare it only if the component that owns the prompt queue emits the idle — a runtime-level "thread idle" that can fire between two queued turns does not qualify. Host contract: `_shared/api/provider-authoritative-idle.md`.

No breaking changes — every addition is additive.

## [0.16.0] — 2026-05-19

### Added

- `ProviderProfile.isImplicitDefault?: boolean` — derived flag, true for the
  profile whose `configDir` matches the runtime's implicit default (the dir
  the runtime falls back to when no per-profile env var is injected). Lets
  the host UI route legacy sessions (those with `profile_id = NULL`) to the
  profile whose configDir the runtime actually uses for them, instead of
  guessing from the registry default — which the user may have moved to a
  different configDir, in which case the registry-default fallback surfaces
  the wrong account. Optional and additive; providers that don't
  distinguish the two concepts can omit it.

## [0.15.0] — 2026-05-19

### Added

Per-model fast-mode capability — opt-in faster/pricier execution for specific models without provider-level capability gating.

- `ProviderModelOption.supportsFastMode?: boolean` — declared on each model catalog entry that supports fast mode. The host renderer surfaces a Fast toggle (Off/On) in the chat composer only when the *currently selected* model has the flag set; toggling fast on a non-supporting model is structurally impossible.
- `ProviderDefaultsField` (kind `'model'`) options entries gain the same optional flag — keeps the new-session defaults catalog aligned with the live composer dropdown.
- `AgentQueryOptions.fast?: boolean` — neutral spawn-time setting the host threads into the spawn config. Providers fold it into their native runtime setting (Claude → `Settings.fastMode` via the SDK's flag-settings tier; Codex/Gemini leave it undefined and ignore the field).
- v1 is spawn-time only — the runtime reads the flag at process start, so the host evicts and respawns on flip (`agentConfigFingerprint` covers this). A live mid-turn switch would need a new `AgentSession.setFastMode?` method on the contract; deferred until a use-case justifies the surface bump.

**Why per-model instead of `CapabilityMatrix.fastMode`**: fast mode is a property OF a specific model, not of the provider as a whole. Pairing the flag with the model entry keeps the data model single-source — adding a new fast-capable model is one catalog edit, not two. Same presence-based gating philosophy as `JackProvider.defaults`.

No breaking changes — `supportsFastMode` and `fast` are optional everywhere. Providers without fast-capable models stay untouched.

## [0.13.0] — 2026-05-16

### Added

Provider-declared user defaults — per-provider catalog of which `model`, `effort`, and `permission_mode` the host should pre-fill on newly created sessions. Catalog-only contract: providers declare the legal values, the host owns persistence (via its kv layer) and resolution.

- `ProviderDefaultsApi` — top-level capability shape. `readonly fields: ReadonlyArray<ProviderDefaultsField>`.
- `ProviderDefaultsField` — discriminated union by `kind`: `'model'` (with `{ value; label }[]` catalog), `'effort'` (with `AgentEffortLevel[]` catalog), `'permission_mode'` (with `AgentPermissionMode[]` catalog). Each provider declares only the kinds meaningful to its runtime.
- `ProviderDefaultsValues` — resolved bag the host writes/reads at create time. All fields optional; `undefined` means "use the provider's runtime default".
- `ProviderDefaultsResolveContext` — resolver call shape. `providerId` required; `workspaceId?` and `agentSlotId?` accepted today and reserved for future per-layer overrides (the resolver ignores them in v1 but the signature stays stable).
- `JackProvider.defaults?: ProviderDefaultsApi` — new optional capability field. Presence-based gating: no `CapabilityMatrix` flag. A provider that omits the field doesn't appear in the host's Settings → Provider defaults UI and no pre-fill happens.

Catalog is intentionally a NARROWER view than the equivalent `modelOptions` / `effortLevels` / `CapabilityMatrix.permissionModes` surfaces: those drive **live** affordances (inline dropdowns, Shift-Tab cycle); this drives the **saved-default** starting state. Providers typically exclude unsafe-to-default modes (Claude's `'auto'`, Codex/Gemini's `'bypassPermissions'`) from the defaults catalog while keeping them in the live cycle.

No breaking changes — every addition is opt-in. Providers without saved defaults (any provider that doesn't declare `defaults`) keep working as before.

## [0.12.0] — 2026-05-09

### Added

Slash-command authoring: `SlashCommandSupport` gains three optional methods for in-app CRUD of file-sourced commands, plus a new discriminated arm for host-shipped Jack built-ins.

- `CreateSlashCommandInput` — input shape for new file-sourced commands (name, scope, description, argumentHint, body, optional projectPath).
- `SlashCommandSupport.createCommand(input)` — write a new `.md` file at the provider's native location (Claude: `~/.claude/commands/<name>.md` for `user` scope, `<projectPath>/.claude/commands/<name>.md` for `project`). Refuses overwrite. Returns the absolute filePath.
- `SlashCommandSupport.deleteCommand(filePath)` — delete a file-sourced command after path-traversal validation. Idempotent on missing files.
- `SlashCommandSupport.subscribeFsChanges(callback)` — fs-driven stale-flag (no payload). Distinct from `subscribeToWireCommands` (provider-pushed runtime state).
- `SlashCommandDef` discriminated union gains a `'jack-builtin'` arm for host-shipped command packs (`/changelog-turn`, `/save-decision`, …) bundled inside the Jack app under `resources/slash-commands/builtin/`. Carries `body` + `readonly: true`; expanded with the same `$ARGUMENTS`/`$N` substitution as user/project. Renderer hides edit/delete affordances on read-only rows.
- `SlashCommandScope` extended with `'jack-builtin'`.

UI capability is derived from method presence — providers that declare `slashCommands` without `createCommand`/`deleteCommand` still serve discovery + invocation, but the renderer hides authoring affordances. No new `CapabilityMatrix` flag.

No breaking changes — every addition is opt-in. Providers without slash-command authoring (Codex, Gemini today) ignore the new fields and continue to work as before.

## [0.11.0] — 2026-05-08

### Added

- `OneshotApi` — non-agentic single-shot completion capability. Provider exposes `complete(options)` returning plain text; no tools, no MCP, no permission flow, no streaming. Used by the host for cheap quick calls (CommitComposer "AI commit message", future name suggesters). `OneshotCompleteOptions` carries `prompt`, optional `system`, `model`, `maxTokens`, `temperature`. `JackProvider.oneshot?: OneshotApi` + `CapabilityMatrix.oneshot: boolean` gate the host UI affordances.
- `SandboxApi.prepareSpawn?(ctx)` — optional spawn-time setup hook. Provider produces per-session artifacts (sanitized `settings.json`, generated MCP manifest) returned via `extraMounts` (appended to static `configMounts`). Optional `cleanup` callback fires after container exit. Errors propagate as spawn failures. Used by Claude to scratchpad the user's `~/.claude` outside the container so virtiofs corruption can't escape.

No breaking changes — both fields are optional.

## [0.7.0] — 2026-05-05

### Added

`UsageApi` is now profile-aware. Providers that also declare `capabilities.profiles=true` can drive distinct account-level usage flows for each profile (work vs personal Claude accounts polled independently, isolated cookie storage and login partitions).

- `UsageApi.status(profileId?)` — query connection state for a specific profile.
- `UsageApi.connect(ctx, profileId?)` — bind credentials to a profile. Different profileIds MUST use isolated storage AND isolated login surfaces (e.g. distinct BrowserWindow cookie partitions for Claude) so two accounts can sign in side by side.
- `UsageApi.selectOption?(optionId, profileId?)` — same profile as the matching `connect()`.
- `UsageApi.disconnect(profileId?)` — drop credentials for the specified profile only.
- `UsageApi.fetch(profileId?)` — pull a fresh snapshot for the specified profile.

`formatSessionMetrics()` stays profile-agnostic — per-session metrics already derive from the live process's context tokens (pinned to the session's profile via `applyProfile` at spawn time).

Back-compat: `profileId` is optional everywhere. Providers without `capabilities.profiles=true` ignore it. Providers WITH profiles MUST resolve omission to their default profile (preserves hosts that don't yet thread profileId through).

No breaking changes — every signature change is purely optional-param additive.

## [0.6.0] — 2026-05-05

### Added

Multi-profile capability — multiple isolated config/identity dirs selectable per session. Lets a single Jack install drive distinct provider accounts (work / personal) without shell-alias dancing around `CLAUDE_CONFIG_DIR`.

- `ProfilesApi` interface on `JackProvider.profiles?` (optional). Surface:
  - `list()` — enumerate registered profiles (provider seeds a "Default" on first call to preserve the user's existing setup).
  - `create(input)` / `update(id, patch)` / `remove(id)` — registry CRUD.
  - `applyProfile(options, profileId)` — host calls this once per spawn after `applyKnowledgeContext` + `prepareSpawnOptions`; provider injects its native env var (Claude `CLAUDE_CONFIG_DIR`, Codex `CODEX_HOME`, …) into `options.env`.
  - `probeProfile?(configDir)` — optional best-effort introspection so the UI can show "Connected as X" / "Empty profile" hints.
- `ProviderProfile`, `ProviderProfileProbe`, `CreateProfileInput` types for the registry contract.
- `CapabilityMatrix.profiles: boolean` — gates UI affordances. When `true`, `JackProvider.profiles` MUST be defined.

Storage: provider persists the profile *list* via `host.kv` (already scoped per provider id). Profile *content* (auth, sessions, agents, history) lives inside `configDir` on disk and is the runtime's concern — Jack never reads or writes inside `configDir`.

No breaking changes: every field is additive. Providers without profiles support set `capabilities.profiles = false` and omit the `profiles` field — host hides every related affordance.

## [0.4.0] — 2026-05-03

### Added

Provider-declared permission-mode catalog. The renderer's Shift-Tab cycle no longer hardcodes the Claude shape with one-off filters per provider — each provider declares which modes it supports.

- `CapabilityMatrix.permissionModes: readonly AgentPermissionMode[]` — provider lists supported modes in cycle order. Drives the renderer's Shift-Tab cycle and any provider-aware UI. Modes outside the catalog MAY still be accepted by `setPermissionMode()` (slash command, settings) — the catalog only governs UI affordances.
- `AgentPermissionMode` widened to an open string union with `'auto'` and `'dontAsk'` added as known literals (was a closed union of `'default' | 'acceptEdits' | 'plan' | 'bypassPermissions'`). Existing literal types still satisfy the type — additive.

In-tree provider declarations:

- Claude: `['default', 'acceptEdits', 'plan', 'auto']`
- Codex: `['default', 'acceptEdits', 'bypassPermissions']` — no `'plan'` because Codex has no `ExitPlanMode` primitive; mapping `'plan'` to read-only sandbox was a misleading shortcut.
- Gemini: `['default', 'acceptEdits', 'plan', 'bypassPermissions']`

No breaking changes — every field is additive.

## [0.3.0] — 2026-05-03

### Added

Provider-owned usage / billing capability. Single source of truth model — host plumbs, never decodes.

- `UsageApi` interface on `JackProvider.usage?` (optional). Two surfaces:
  - `fetch()` for account-level snapshots (Claude cookie API for Pro/Max, OpenAI usage endpoints for Codex API key, Gemini Cloud Billing). Pulled by host poller on `recommendedPollIntervalSec` cadence.
  - `formatSessionMetrics(raw: AgentContextUsage)` for per-session metric translation. The host's manager already calls `backend.getContextUsage()` after every assistant message; this hook lifts the loose bag into canonical `UsageMetric[]` without the host trying to interpret provider-specific fields.
- `UsageMetric` discriminated union with three kinds:
  - `time_window` — rolling utilization on a clock boundary (Claude 5h/7d, Gemini daily req quota). Optional `used` / `limit` / `unit` carry raw counts when the provider exposes them; Claude's cookie API leaves them undefined.
  - `token_utilization` — count-based without time boundary (context window, lifetime tokens). Optional `max` for the no-cap analytics case.
  - `monthly_spend` — $ spent on a billing cycle. Only meaningful for API-key auth; subscription users have rolling-window quotas instead.
- `UsageStatus`, `UsageConnectResult`, `UsageConnectOption`, `UsageConnectContext`, `UsageSnapshot` types for the connect / status / fetch flow. The `'choose'` branch on `UsageConnectResult` covers multi-org / multi-project accounts (Claude's existing flow).
- `CapabilityMatrix.usage: boolean` flag — host hides the chip's bars and Connect affordance when `false`. Providers MUST declare it; absence of `provider.usage` AND `capabilities.usage: false` are the two halves of the same gate.

No breaking changes — every field is additive. In-tree providers without a usage surface set `usage: false` in their capability matrix and omit the `usage` key on the provider object; existing callers keep working.

## [0.2.0] — 2026-05-03

### Breaking

Pre-external-consumer audit identified seven type-system gaps that would have shipped as breaking changes once external provider packages existed. All addressed before any third-party consumes the SDK. Every in-tree provider (Claude, Codex, Gemini) was migrated in the same commit on the host side.

- **`AgentSession.applyFlagSettings(Record<string, unknown>)` removed.** Replace with `setEffortLevel(effort: AgentEffortLevel | undefined)`. Pair with the new capability flag `liveEffortSwitch: boolean` in `CapabilityMatrix` so the renderer can gate the inline Effort dropdown without try/catching a method that isn't there. Claude maps internally to its `apply_flag_settings({ effortLevel })`; Codex/Gemini declare `liveEffortSwitch: false`.
- **`PermissionRule` shape generalised.** `tool: string` and `pattern: string | null` were Claude's `Bash(npm install)` parse — leaked the grammar into the contract. Now: `raw: string` (required, source-of-truth for round-trip writes) plus `humanReadable?: { tool?, pattern? }` parse-hint. Providers with a different rule grammar populate just `raw`; the UI falls back to displaying `raw` when no parse hint is available.
- **`InProcessMcpToolSpec.schema` typed as `Record<string, ZodType>`.** `zod >= 3.22.0` is a new peer dep. The previous `Record<string, unknown>` was opaque and Claude's wrapper had to cast — error-prone if the host ever passes a non-zod schema. JSON-Schema-only providers translate internally before passing to this field.
- **`AgentMcpServerConfig = unknown` retired.** Use the typed `McpServerSpec` discriminated union (`stdio | http | sse`) — same shape as `KnowledgeMcpResolution`, kept as alias for backward-readability. End-to-end typed input + output for `applyKnowledgeContext`.
- **`SlashCommandDef` flat shape → discriminated union by `scope`.** Three arms:
  - `'builtin'` — agent runtime intercepts. No body/filePath.
  - `'wire'` (NEW) — agent pushes catalog over the wire (Gemini ACP `available_commands_update`). No body/filePath.
  - `'user' | 'project'` — file-sourced markdown commands. `body` + `filePath` required.
  Consumers narrow on `scope` before reading body/filePath. `SlashCommandScope` type added as the open-string union of valid scope values.
- **`attachClientToolHandler` ctx is now required + named.** Type: `ClientToolHandlerAttachContext = { sessionId: string; actorId?: string }`. `jackSessionId` → `sessionId` (drop the brand prefix). The `actorId` slot is reserved for the future team-tier multi-user mode.
- **`CapabilityMatrix.permissionGranularity` widened.** Was `'callback' | 'sandbox-only'`; now `'callback' | 'sandbox-only' | 'hybrid' | (string & {})`. Mirrors the `BackendName` open-string pattern. Renderer falls back to a generic tooltip for unknown values.
- **`ProviderBranding.iconKey` typed.** Was free `string`; now `ProviderIconKey` curated hybrid enum (`'sparkles' | 'cpu' | 'gem' | 'bot' | 'brain' | 'star' | 'wand' | 'zap' | (string & {})`). Renderer falls back to default icon for unknown keys.

### Added

- `setEffortLevel`, `liveEffortSwitch`, `McpServerSpec`, `ClientToolHandlerAttachContext`, `SlashCommandScope`, `PermissionRuleHumanReadable`, `ProviderIconKey` exports.
- `zod >= 3.22.0` peer dependency.

### Tests

- Surface test count grew from 6 → 20. Every named export is referenced at least once so the barrel can't silently drop a name without a CI catch.

### Migration notes (consumer one-liner)

```diff
- session.applyFlagSettings({ effortLevel: x })
+ session.setEffortLevel(x)

- import type { AgentMcpServerConfig } from '@ottimis/jack-provider-sdk'
+ import type { McpServerSpec } from '@ottimis/jack-provider-sdk'

- attachClientToolHandler(handler, { jackSessionId: id })
+ attachClientToolHandler(handler, { sessionId: id })

- if (cmd.body) { … }                                // lies for builtin/wire
+ if (cmd.scope === 'user' || cmd.scope === 'project') { /* now cmd.body is typed */ }

- rule.tool                                           // string
+ rule.humanReadable?.tool                            // string | undefined

- schema: { input: z.string() } as Record<string, unknown>
+ schema: { input: z.string() }                       // typed
```

## [0.1.0] — 2026-05-03

Initial release. Three layers re-exported from the package root:

- `./backend` — neutral wire-shape contract (`AgentBackend`, `AgentQueryOptions`, `AgentSession`, `AgentPermissionMode`, `AgentEffortLevel`, `AgentHooks`, `BackendName` open string union, `AgentForkSessionOptions`, `AgentListSessionsOptions`).
- `./spawner` — process-spawning primitives (`ProcessSpawner`, `ProcessHandle`, `SpawnArgs`, `localSpawner`).
- `./provider` — plugin-level contract (`JackProvider`, `CapabilityMatrix`, `ToolDescriptor`, `ProviderBranding`, `ProviderModelOption`, `KnowledgeContext`, `SlashCommandSupport`, `PrepareSpawnContext`, `InProcessMcpServerSpec`, `PersistedPermissionsApi`, `ProviderDetectResult`, `BackendDescriptor`).

Source extracted from in-tree workspace package at `jack/packages/jack-provider-sdk`. Three providers (Claude, Codex, Gemini) implement the contract without coercion. Dual ESM/CJS publish pipeline mirrors `@ottimis/jack-chat-core`.
