/**
 * JackProvider — plugin contract for an AI provider integration.
 *
 * A provider package (in-tree `providers/claude/`, future external
 * `jack-codex`, `jack-gemini`, …) registers a single `JackProvider` object
 * that wires up everything the host needs to drive that AI:
 *
 *   - one or more {@link BackendDescriptor}s (the wire-protocol implementations)
 *   - a {@link CapabilityMatrix} so the UI knows what features to show
 *   - a {@link ToolDescriptor} catalog so the renderer can map provider-native
 *     tool names to canonical Jack shapes
 *   - a {@link JackProvider.detect} probe so the gate UI can warn when the
 *     host lacks a usable installation
 *
 * This file is the boundary between Jack core and a provider package — keep
 * it free of provider-specific imports.
 */

import type {
  AgentBackend,
  AgentEffortLevel,
  AgentPermissionMode,
  AgentQueryOptions,
  McpServerSpec
} from './backend'
import type { ProviderDefaultsApi } from './defaults'
import type { DiagnosticsApi } from './diagnostics'
import type { HeadlessAuthApi } from './headlessAuth'
import type { HostServices } from './host'
import type { InteractiveLaunchApi } from './interactiveLaunch'
import type { OneshotApi } from './oneshot'
import type { ProfilesApi } from './profiles'
import type { SandboxApi } from './sandbox'
import type { ProviderSettingsApi } from './settings'
import type { TranscriptPortabilityApi } from './transcripts'
import type { UsageApi } from './usage'
import type { ZodType } from 'zod'
import type {
  ClientToolHandler,
  NormalizedMessage,
  NormalizedToolRef,
  ProviderUserContentPolicy,
  ToolShape
} from '@ottimis/jack-chat-core'

export type ProviderId = string

/**
 * Where the provider sourced a slash command from. Drives the
 * {@link SlashCommandDef} discriminated union below — file-sourced
 * commands carry `body` + `filePath`, builtin and wire-sourced ones
 * don't (they don't *have* a markdown file behind them).
 */
export type SlashCommandScope =
  | 'builtin'
  | 'wire'
  | 'user'
  | 'project'
  | 'jack-builtin'
  | (string & {})

/**
 * Common surface every slash command def carries regardless of source.
 * The renderer uses these for autocomplete + chip rendering.
 */
type SlashCommandDefBase = {
  name: string
  description?: string
  argumentHint?: string
}

/**
 * Slash-command definition surfaced by a provider. Four sources can
 * coexist (see {@link SlashCommandSupport}):
 *
 *   - `'builtin'` — static catalog the runtime intercepts. The renderer
 *     never opens the file (there is none); the executor is the agent.
 *   - `'wire'` — pushed live by the agent over the wire (Gemini ACP
 *     `available_commands_update`). Same render contract as builtin —
 *     no on-disk artifact.
 *   - `'user' | 'project'` — file-based commands the user authored
 *     (Claude `.claude/commands/foo.md`, future per-provider analogs).
 *     `filePath` + `body` are required so the renderer can offer "open
 *     in editor" affordances and the host can expand `$ARGUMENTS` /
 *     `$N` placeholders.
 *   - `'jack-builtin'` — host-shipped slash command pack distributed
 *     inside the Jack app bundle (e.g. `/changelog-turn`,
 *     `/save-decision` for the user-data-tables feature). Read-only
 *     for the user (no edit/delete), expanded the same way as
 *     `'user'/'project'` (`$ARGUMENTS` + `$N` substitution). The body
 *     comes from `resources/slash-commands/builtin/<name>.md`; the
 *     renderer treats the catalog like any file-sourced command but
 *     hides authoring affordances behind the `readonly` flag.
 *
 * Discriminated by `scope` so consumers narrow before reading the
 * file-only fields. Replaces the legacy uniform shape that forced
 * builtin/wire commands to ship synthetic empty `body: ''` /
 * `filePath: ''`.
 */
export type SlashCommandDef =
  | (SlashCommandDefBase & { scope: 'builtin' })
  | (SlashCommandDefBase & { scope: 'wire' })
  | (SlashCommandDefBase & { scope: 'user' | 'project'; body: string; filePath: string })
  | (SlashCommandDefBase & { scope: 'jack-builtin'; body: string; readonly: true })

/**
 * Input shape for {@link SlashCommandSupport.createCommand}. The host
 * collects these fields from a dialog form and hands them verbatim to
 * the provider, which writes the markdown file in its native layout
 * (Claude: `~/.claude/commands/<name>.md` for user scope,
 * `<projectPath>/.claude/commands/<name>.md` for project).
 *
 * `name` may include subdirectory namespacing via `:` — e.g.
 * `git:review` → file at `git/review.md` under the scope root.
 * Provider validates the name (regex `[a-z][a-z0-9:-]*` typically) and
 * rejects with an error when the file already exists (caller decides
 * whether to retry with `overwrite`, omitted in v1 to avoid
 * accidental clobbering).
 */
export type CreateSlashCommandInput = {
  name: string
  scope: 'user' | 'project'
  description?: string
  argumentHint?: string
  body: string
  /** Required when `scope === 'project'`. */
  projectPath?: string
}

/**
 * Parsed envelope a provider's CLI may wrap slash commands in when it logs
 * them into the session transcript. Claude uses
 * `<command-name>foo</command-name><command-args>bar</command-args>` plus
 * an optional `<local-command-stdout>...</local-command-stdout>`.
 */
export type ParsedSlashEnvelope = {
  commandName: string
  commandArgs?: string
  commandStdout?: string
}

/**
 * How to run a built-in slash command in a host shell terminal, for
 * built-ins Jack's chat engine cannot execute (interactive / REPL-only:
 * `/login`, `/config`, `/plugin`, `/mcp`, `/doctor`, `/update`, …).
 *
 * Returned by {@link SlashCommandSupport.terminalRun}. The host writes
 * {@link commandLine} into a freshly-spawned host login shell (the
 * dev-terminal dock), which is exactly how a human would run it in
 * iTerm/Terminal.app — this is also what fixes the macOS keychain-ACL
 * login bug, since `claude auth login` then runs as a child of the dock
 * shell rather than of Jack.app's control process.
 */
export type TerminalRunSpec = {
  /**
   * The command line the host types into a host login shell. MUST be
   * provider CLI syntax — the host never hardcodes it (provider-compliance
   * rule). Examples: `claude auth login`, `claude plugin`, or a bare
   * `claude` to drop into the interactive TUI.
   */
  commandLine: string
  /**
   * Whether the host executes the line immediately or leaves it for the
   * user to complete:
   *
   *   - `true`  → the host appends a newline and runs it right away. Use
   *     for safe, self-contained commands that need no further input
   *     (`claude auth login`, `claude doctor`, `claude update`).
   *   - `false` → the host types the line but does NOT press Enter, so the
   *     user reviews or completes it first. Use when the command still
   *     needs arguments the user must supply (`claude plugin install
   *     <name>`) or when it drops into a TUI the user then drives by hand
   *     (bare `claude`, then `/config` inside the session).
   */
  autoRun: boolean
  /**
   * Optional one-line hint the host renders as a chip next to the spawned
   * terminal tab, e.g. `"then type /config in the session"` for TUI-only
   * commands whose real action happens after the bare CLI launches.
   */
  hint?: string
}

/**
 * Provider-declared slash-command support. Every field is optional so a
 * partial implementation degrades gracefully — e.g. a provider with
 * builtin commands but no envelope detection just declares
 * `builtins` and the host skips the envelope hook.
 */
export type SlashCommandSupport = {
  /** Static catalog of builtins the runtime intercepts. */
  builtins: SlashCommandDef[]
  /**
   * Scan host filesystem for user/project file-based commands. Returns
   * the catalog of file-based defs the user has authored locally. Empty
   * array when the provider doesn't support file-based commands.
   */
  scanCommands?(projectPath?: string): Promise<SlashCommandDef[]>
  /**
   * Detect the provider's slash envelope inside a user message text.
   * Return null when the text doesn't match — caller renders it as a
   * normal user bubble. Plumbed through `ReduceContext.parseSlashEnvelope`
   * to chat-core's reducer.
   */
  parseEnvelope?(text: string): ParsedSlashEnvelope | null
  /**
   * True when the message body is only CLI markers (e.g. Claude's
   * `<local-command-stdout>...</local-command-stdout>` blobs that show
   * up between turns). Used by `loadHistory` to drop noise from the
   * transcript. Plumbed through `ReduceContext.isCliMarkerOnly`.
   */
  isCliMarkerOnly?(text: string): boolean
  /**
   * Substitute the provider's argument placeholders in a file-based
   * command body. Claude uses `$N` (positional) and `$ARGUMENTS` (full
   * raw args). Other providers with file-based commands declare their
   * own substitution rule.
   */
  expandBody?(def: SlashCommandDef, rawArgs: string): string
  /**
   * Subscribe to wire-sourced slash command updates. Used by providers
   * that surface their command catalog dynamically over the wire instead
   * of (or in addition to) on-disk files — Gemini ACP emits a
   * `session/update { sessionUpdate: 'available_commands_update' }`
   * notification per session with the runtime command list.
   *
   * Contract:
   *   - The provider invokes the callback whenever the wire publishes a
   *     new catalog. The callback receives the FULL set (not a delta) so
   *     the host's command store can replace verbatim.
   *   - Returns an unsubscribe function. The host calls it on session
   *     close.
   *   - Optional. Providers without wire-driven commands (Claude file-
   *     based, Codex no-commands) leave it undefined and the host falls
   *     back to {@link builtins} + {@link scanCommands}.
   *
   * Wire-sourced commands COEXIST with `builtins` and `scanCommands` —
   * the host merges the three sets (wire takes precedence on name
   * collisions, since it reflects the agent's actual runtime state).
   */
  subscribeToWireCommands?(
    sessionId: string,
    callback: (commands: SlashCommandDef[]) => void
  ): () => void
  /**
   * Authoring: create a new file-sourced slash command on disk. Only
   * meaningful for providers that surface file-based commands (Claude
   * `.claude/commands/*.md`); providers without an on-disk format leave
   * this undefined and the host hides the "+ New" affordance.
   *
   * Contract:
   *   - Validates `input.name` against the provider's naming convention
   *     (typical regex: `[a-z][a-z0-9:-]*` with `:` for subdirectory
   *     namespacing).
   *   - Resolves the target file path under the scope root, creating
   *     intermediate directories as needed.
   *   - Refuses overwrite when the file already exists (throws an
   *     error with a stable code so the host can render a clear
   *     conflict message).
   *   - Writes frontmatter (`description`, `argument-hint`) plus the
   *     body verbatim. Returns the absolute file path.
   *
   * The host calls this from `provider:slash-commands:create` IPC and
   * the new file is picked up by {@link subscribeFsChanges} so the
   * renderer's palette refreshes without a manual reload.
   */
  createCommand?(input: CreateSlashCommandInput): Promise<{ filePath: string }>
  /**
   * Authoring: delete a file-sourced slash command. The host passes the
   * absolute `filePath` previously returned in a {@link SlashCommandDef}.
   * `projectPath` (when provided) lets the provider validate
   * project-scoped deletes too — without it, only files inside the user
   * root are accepted (delete-by-path on a project file requires the
   * caller to thread the project path through, which the host knows
   * from the active session's cwd).
   *
   * Contract:
   *   - Verifies that `filePath` is contained inside one of the provider's
   *     known scope roots (path normalisation + `path.relative()` check)
   *     to prevent the host from accidentally requesting deletion of a
   *     file outside the slash-commands tree.
   *   - Deletes the file. Idempotent: a missing file is treated as a
   *     successful no-op (no `ENOENT` thrown).
   *
   * Like {@link createCommand}, omitting this field hides the "Delete"
   * affordance for file-sourced rows in the renderer.
   */
  deleteCommand?(filePath: string, projectPath?: string): Promise<{ ok: true }>
  /**
   * Subscribe to filesystem changes in the provider's user/project
   * command roots. Distinct from {@link subscribeToWireCommands}: this
   * is fs-driven (markdown files added/edited/deleted on disk),
   * whereas the wire variant is provider-pushed runtime state.
   *
   * Contract:
   *   - The provider invokes the callback whenever a `.md` file under
   *     a known root is added, modified, or deleted (debounce is the
   *     provider's concern; the host treats the callback as "your
   *     cached list is stale, refetch").
   *   - The callback receives no payload — it's a stale-flag, not a
   *     diff. The host responds by re-running `scanCommands` and
   *     emitting `slashCommands:changed` to its renderers.
   *   - Returns an unsubscribe function. The host calls it on shutdown
   *     or provider switch.
   *   - Optional. Providers without a file-based source (Codex,
   *     Gemini today) leave this undefined and the host's cache is
   *     invalidated only on session boundary events.
   */
  subscribeFsChanges?(callback: () => void): () => void
  /**
   * Map a built-in slash command that Jack's chat engine can't run
   * (interactive / REPL-only) to a host-shell command line. The host
   * calls this when the user invokes such a command in chat and routes
   * the result to its integrated terminal (the dev-terminal dock), which
   * runs a real host login shell.
   *
   *   - `name`    — the canonical built-in name WITHOUT the leading slash
   *                 (e.g. `login`, not `/login`).
   *   - `rawArgs` — everything the user typed after the name (may be an
   *                 empty string).
   *   - returns   — the {@link TerminalRunSpec} describing what to run, or
   *                 `null` when this command is NOT terminal-runnable, in
   *                 which case the host falls back to its legacy "not
   *                 available" message.
   *
   * The host never hardcodes provider CLI syntax — this method is the
   * single source of the slash-name → command-line mapping
   * (provider-compliance rule).
   *
   * Optional + presence-based (no {@link CapabilityMatrix} flag): a
   * provider that omits it gets the legacy refusal behaviour for every
   * REPL-only command.
   */
  terminalRun?(name: string, rawArgs: string): TerminalRunSpec | null
}

/**
 * Options for {@link JackProvider.readSessionTranscript}. Provider-neutral
 * superset of what each backend supports — providers ignore fields they
 * can't honor (e.g. a remote-only provider with no on-disk replay).
 */
export type ReadSessionTranscriptOptions = {
  /** Provider-side conversation id (the value persisted in `sessions.provider_session_id`). REQUIRED. */
  providerSessionId: string
  /** cwd hint Claude needs to find the right `~/.claude/projects/<encoded>` dir. */
  cwd?: string
  /** Cap on the number of messages returned (caller decides head vs tail). */
  limit?: number
  /** Skip ahead N messages before reading (caller-driven pagination). */
  offset?: number
  /**
   * When true, include host-injected `system` rows (init, etc.). Default
   * false matches the existing behavior of the Claude SDK loader and the
   * current consumers.
   */
  includeSystemMessages?: boolean
  /**
   * Provider-config root for transcript lookup (Claude `CLAUDE_CONFIG_DIR`,
   * Codex `CODEX_HOME`, …). When set, the provider reads transcripts from
   * `<configDir>/<provider-native-subpath>` instead of its implicit default
   * — required when the session was spawned under a non-default
   * {@link ProviderProfile} so the JSONL/rollout file resolves correctly.
   *
   * The host resolves this from the session's pinned `profile_id` and
   * passes it verbatim. Providers without a profile concept ignore the
   * field; providers with profiles MUST treat it as authoritative when
   * present.
   */
  configDir?: string
}

/**
 * Tri-state existence of a provider-side session transcript, returned by
 * {@link JackProvider.sessionTranscriptState}.
 *
 *   - `'present'` — the transcript file was located and stat'd.
 *   - `'missing'` — the transcript is *provably* absent: the lookup root was
 *     resolved with confidence AND an exhaustive lookup found nothing.
 *   - `'unknown'` — cannot tell (root unresolvable, permission/I/O error, no
 *     profile routing available, or any doubt whatsoever).
 *
 * The asymmetry is deliberate — see the doc comment on
 * {@link JackProvider.sessionTranscriptState}. When in doubt, return
 * `'unknown'`; never guess `'missing'`.
 */
export type SessionTranscriptState = 'present' | 'missing' | 'unknown'

/**
 * Options for {@link JackProvider.sessionTranscriptState}. Mirrors the
 * routing fields of {@link ReadSessionTranscriptOptions} (the two methods
 * share the same transcript-lookup logic) but only the bits needed to
 * *locate* the file — no pagination / content shaping.
 */
export type SessionTranscriptStateOptions = {
  /** Provider-side conversation id (the value persisted in `sessions.provider_session_id`). REQUIRED. */
  providerSessionId: string
  /** Session cwd — narrows the lookup to one project bucket (Claude `~/.claude/projects/<encoded>`). */
  cwd?: string
  /**
   * Profile-pinned config root, resolved host-side from `sessions.profile_id`
   * — same semantics as {@link ReadSessionTranscriptOptions.configDir}.
   * Providers with a profiles capability MUST treat it as authoritative when
   * present; a provider that cannot honor a supplied `configDir` MUST return
   * `'unknown'` rather than probing the wrong (default) root and risking a
   * false `'missing'`.
   */
  configDir?: string
}

/**
 * Provider-declared model identifiers used by host one-shot tasks. These
 * are the bits of "we need to ask the model something cheap and quick"
 * (session-name suggestion, agent-def suggestion, shared-template hint)
 * that previously hardcoded `claude-haiku-4-5` everywhere. Each provider
 * picks its own cheapest acceptable model.
 */
export type ProviderModelDefaults = {
  /**
   * Cheapest model the host should use for one-shot suggester tasks.
   * MUST be available on every account that has the provider installed —
   * suggesters degrade if the user can't access it.
   */
  oneShot: string
}

/**
 * One entry of the inline model dropdown rendered under the chat composer.
 * `value` is what gets passed to the provider's `/model` slash handler;
 * `label` is the short human display (e.g. `Sonnet`, `Pro`, `Flash`).
 *
 * The catalog usually declares short family aliases (`opus`, `sonnet`) for
 * the dropdown UX. The host stores the runtime's actual selected model id
 * after the first `session_init` — typically a fully qualified id like
 * `claude-opus-4-6`. The {@link aliases} field bridges the two: a strict
 * lookup considers `value === stored` OR `aliases.includes(stored)`. No
 * substring matching — additive forward-compatibility (a new concrete id
 * the catalog hasn't been updated for is treated as "no metadata
 * available" rather than misclassified, which keeps the fail-safe
 * direction conservative: capability flags like {@link supportsFastMode}
 * stay off until explicitly opted-in).
 */
export type ProviderModelOption = {
  value: string
  label: string
  /**
   * Concrete runtime model ids that resolve to this catalog entry. Used by
   * the host to bridge the family alias (`opus`) the user picks from the
   * dropdown with the fully qualified id (`claude-opus-4-6`) the provider's
   * `session_init` reports back. Strict equality — never a substring match.
   *
   * Why explicit: when a provider ships a new variant under the same
   * family (hypothetical `claude-opus-mini`), substring matching would
   * silently inherit the family's capability flags. Listing the ids that
   * apply is the only way to keep new variants gated behind a deliberate
   * catalog edit.
   */
  aliases?: readonly string[]
  /**
   * Whether this model supports the provider's "fast mode" — a per-model
   * speed/cost trade-off the user can toggle per session. When `true`, the
   * renderer surfaces a Fast toggle in the chat composer (next to the model
   * pill) and the host threads {@link AgentQueryOptions.fast} into the spawn
   * config. Presence-based gating: models that don't declare this field
   * never show the toggle, and toggling fast on a non-supporting model is
   * structurally impossible (the UI key on the model selection).
   *
   * Claude declares this on Opus 4.6/4.7 (mapped to `Settings.fastMode` in
   * `@anthropic-ai/claude-agent-sdk`). Other providers leave it undefined.
   *
   * Why a per-model flag and not a provider-level `CapabilityMatrix`
   * boolean: fast mode is a property OF a specific model, not of the
   * provider as a whole. Pairing the flag with the model entry keeps the
   * data model single-source — adding a new fast-capable model is one
   * catalog edit, not two.
   */
  supportsFastMode?: boolean
  /**
   * Reasoning-effort tiers this specific model accepts. Providers whose
   * effort catalog varies per model (e.g. Codex — `gpt-5.6-sol` accepts
   * `…max ultra` while `gpt-5.4` tops out at `xhigh`) declare the exact set
   * here, read straight from the runtime (Codex parses
   * `supported_reasoning_levels` from `codex debug models`).
   *
   * When present, the renderer offers exactly these tiers for the model and
   * clears an incompatible effort on model switch. When absent, it falls
   * back to the provider-level {@link JackProvider.effortLevels} — the safe
   * default for custom / metadata-less models. Same per-model gating
   * rationale as {@link supportsFastMode}: the granularity belongs to the
   * model, not the provider, so pairing it with the entry keeps the data
   * model single-source.
   */
  effortLevels?: readonly AgentEffortLevel[]
  /**
   * Whether this model accepts "ultracode" — the provider's extended-effort
   * coding mode, toggled independently of the effort tier. When `true` the
   * renderer offers the toggle and the host threads
   * {@link AgentQueryOptions.ultracode} / `AgentSession.setUltracode`.
   * Absent ⇒ no toggle. Per-model for the same reason as
   * {@link supportsFastMode}.
   */
  supportsUltracode?: boolean
}

/**
 * Declarative rules a provider hands the host so the host knows *how* to
 * handle the provider's content — chat sanitization, future system-prompt
 * injection strategy, future tool-name detection hints.
 *
 * Today only `userContent` is wired; new namespaces are added as additional
 * optional fields without breaking external provider packages. The host
 * forwards the relevant slice to its consumer:
 *   - `userContent` → `provider.readSessionTranscript` (on-disk replay) +
 *     chat-core `ReduceContext.userContentPolicy` (live wire + history).
 *
 * Empty / undefined fields are no-ops.
 */
export type ProviderPolicies = {
  userContent?: ProviderUserContentPolicy
}

/**
 * Capabilities the UI gates on. Honest declaration > aspirational —
 * a provider that lies here will produce dead UI affordances.
 *
 * When you add a feature to Jack that depends on a provider primitive,
 * add a flag here so the corresponding renderer can opt out for providers
 * that don't support it.
 */
export type CapabilityMatrix = {
  /** Token-by-token assistant streaming (Claude `stream_event`). */
  partialMessages: boolean
  /** Hook events the provider can emit. */
  hooks: {
    PreToolUse: boolean
    PostToolUse: boolean
  }
  /** Native plan-mode primitive (Claude `ExitPlanMode`). */
  planMode: boolean
  /** Native question primitive (Claude `AskUserQuestion`). */
  askUserQuestion: boolean
  /** Subagent spawn: 'native' = provider has it, 'polyfill' = simulated, 'none' = absent. */
  subagents: 'native' | 'polyfill' | 'none'
  /** MCP (Model Context Protocol) server support. */
  mcp: boolean
  /** Claude-style structuredPatch in PostToolUse for fs.edit/fs.write. */
  structuredPatch: boolean
  /** Resume an existing session by id (preserves chat history across spawns). */
  resumeSession: boolean
  /** Switch model live without respawn (Claude control request `set_model`). */
  liveModelSwitch: boolean
  /**
   * Switch reasoning-effort tier live without respawn. Drives whether the
   * inline Effort dropdown fires `setEffortLevel()` (true) or requires a
   * spawn-time setting (false → dropdown hidden / annotated). Decoupled
   * from `liveModelSwitch` because Codex has live model but spawn-time
   * effort.
   */
  liveEffortSwitch: boolean
  /** Switch permission mode live without respawn. */
  livePermissionModeSwitch: boolean
  /**
   * Permission flow granularity.
   *
   *   - `'callback'` — the provider exposes a per-call canUseTool callback:
   *     each tool invocation can be blocked, modified, or auto-allowed
   *     before it fires (Claude). The renderer subscribes to the channel
   *     and the user sees every request.
   *   - `'sandbox-only'` — no per-call callback. The sandbox / approval
   *     policy is set at spawn time and the sandbox blocks violations as
   *     runtime errors; the model reads the error and self-corrects
   *     (Codex). The PermissionCard has no channel to subscribe to: the
   *     renderer hides it and only shows the post-fact audit log.
   *   - `'hybrid'` — both at once: a spawn-time sandbox / approval policy
   *     governs most tool calls (like `'sandbox-only'`), AND the provider
   *     can additionally raise per-call approval requests through the
   *     `canUseTool` callback for the subset of actions its runtime escalates
   *     (e.g. Codex app-server `request_user_input` / command-approval).
   *     The renderer shows the PermissionCard (as for `'callback'`) and the
   *     host resolves those requests through the callback; the sandbox still
   *     backstops everything the provider does not escalate. Used by
   *     providers that have a live approval channel layered over a sandbox.
   */
  permissionGranularity: 'callback' | 'sandbox-only' | 'hybrid'
  /**
   * Provider exposes a usage / billing surface (account-level snapshot
   * via `provider.usage.fetch()` and/or per-session metric translation
   * via `formatSessionMetrics()`). When `false`, the chip hides the
   * usage bars and no Connect affordance is offered.
   */
  usage: boolean
  /**
   * Provider supports multiple isolated config/identity directories
   * ("profiles") — distinct accounts, login states, agent customizations,
   * and history sets all selectable per-session at runtime. When `true`,
   * {@link JackProvider.profiles} MUST be defined; the host renders the
   * profile picker UI and routes spawn-time `applyProfile` calls.
   *
   * When `false` the provider's runtime always uses its implicit default
   * config dir; the host hides every profile-related affordance.
   */
  profiles: boolean
  /**
   * Provider can run inside Jack's Docker sandbox. When `true`,
   * {@link JackProvider.sandbox} MUST be defined; the host enables the
   * sandbox toggle in the new-session dialog and renders an entry for this
   * provider in `Settings → Sandbox`.
   *
   * When `false` (or omitted), sandbox mode is unavailable for this
   * provider — the toggle is hidden / disabled in the UI, and a spawn-time
   * sandbox request returns a clear error.
   */
  sandbox: boolean
  /**
   * Provider exposes a non-agentic single-shot completion via
   * {@link JackProvider.oneshot}. When `false` the host hides any UI
   * affordance that depends on it (e.g. CommitComposer's "AI commit
   * message" button is disabled with an explanatory tooltip).
   *
   * When `true`, {@link JackProvider.oneshot} MUST be defined.
   */
  oneshot: boolean
  /**
   * Permission modes the provider actually supports. Drives the
   * Shift-Tab cycle in the renderer (`MessageInputBar`) and any
   * provider-aware UI that picks a mode (settings, slash commands).
   * Order matters — it's the cycle order on Shift-Tab.
   *
   * Each provider declares only the modes that have a meaningful
   * behaviour for its runtime: Claude's `['default', 'acceptEdits',
   * 'plan', 'auto']`, Codex's `['default', 'acceptEdits',
   * 'bypassPermissions']` (no `'plan'` because there's no ExitPlanMode
   * primitive — mapping `'plan'` to read-only sandbox would be
   * misleading), Gemini's set inherited from ACP `available_modes`.
   *
   * Modes outside this list MAY still be accepted by
   * `setPermissionMode()` (e.g. set programmatically via slash command
   * or settings); the catalog only governs UI affordances.
   */
  permissionModes: readonly AgentPermissionMode[]
  /**
   * Fallback prompt-cache TTL in milliseconds — how long the provider's
   * server-side prompt cache stays warm between user turns before a new
   * cache-write is required. Optional: providers without prompt caching
   * (or without a documented TTL) leave it undefined and the host hides
   * the cache-countdown chip entirely for sessions on that provider.
   *
   * This only applies until a turn reports `promptCacheTtlMs` on
   * `turn_result`: the observed value then wins, over a user override in
   * `Settings → Prompt cache` too. So it covers a session's first turn and
   * providers that never report a TTL.
   * The host treats this as a UI-only countdown hint — never as a
   * contract for actual cache eviction (the provider is the source of
   * truth at request time).
   *
   * Claude declares 300_000 (5 min) per its prompt-caching docs. Codex
   * and Gemini leave it undefined.
   */
  cacheTtlMs?: number
  /**
   * The provider forwards `image` content blocks of in-process MCP tool
   * results (see {@link InProcessMcpContentBlock}) to the model.
   * Absent/false ⇒ the host sends text only — the browser screenshot
   * tool then returns a file path instead of pixels.
   *
   * Optional so external providers need no change: only a provider that
   * has verified image blocks travel end-to-end on its wire should set
   * it to `true`.
   */
  mcpImageResults?: boolean
  /**
   * The provider emits `session_state: 'idle'` only when every prompt handed
   * to the backend has been served — including prompts it merged into a
   * running turn — and no background work (subagents) remains. The host then
   * treats idle as the turn-over signal: it clears its in-flight prompts,
   * settles the turn and arms idle eviction. Absent/false ⇒ the host counts
   * prompts against `turn_result`.
   *
   * Declare it only if the component that owns the prompt queue emits the
   * idle: a runtime-level "thread idle" that can fire between two queued
   * turns does not qualify.
   */
  authoritativeIdle?: boolean
  /**
   * The provider honours `AgentSession.sendNow` with "deliver now"
   * semantics: the running turn is interrupted, the prompt is sent at once,
   * and tool calls already in flight keep running in the background.
   * Absent/false ⇒ the host offers only queueing (or interrupt-then-send).
   */
  sendNow?: boolean
  /**
   * The provider can emit `prompt_suggestion` messages after each turn when
   * the spawn sets {@link AgentQueryOptions.promptSuggestions}.
   * Absent/false ⇒ the host never asks for them.
   */
  promptSuggestions?: boolean
  /**
   * The literal command that compacts a session (Claude: `/compact`). The
   * host delivers it as an ordinary turn and never parses or composes it.
   * Absent ⇒ the provider cannot compact on request and the host never tries.
   */
  compactCommand?: string
  /**
   * Sessions of this provider can be opened and driven by an agent, with no
   * human in the turn (the host's `jack_session_*` tools). Declaring it means:
   *   1. `AgentQueryOptions.permissionPrompts: 'none'` is honoured: a call that
   *      would prompt is denied, never left waiting;
   *   2. a turn delivered to a session whose process was evicted resumes it;
   *   3. every turn ends in a settle the host can observe (result or error);
   *   4. {@link JackProvider.readSessionTranscript} returns the turns settled
   *      so far while the process is alive.
   * Absent/false ⇒ the host never offers this provider as a target of
   * `jack_session_open`. It does not affect the provider as a *parent*
   * (the caller of the tools needs nothing from its provider).
   */
  sessionDelegation?: boolean
}

/**
 * Re-exports of canonical wire-shape types from chat-core so consumers of
 * this SDK get them at the same import path. Keeps `JackProvider` type
 * definitions self-contained in this package.
 */
export type { ToolShape }
export type {
  ClientToolHandler,
  ClientToolHandlerContext,
  ClientFsHandler,
  ClientTerminalHandler,
  ClientToolsHandler,
  TerminalSpec,
  TerminalHandle,
  TerminalOutput,
  RegisteredTool,
  ToolCallResult
} from '@ottimis/jack-chat-core'

export type ToolDescriptor = {
  /** Name as the provider emits it on the wire (e.g. 'Edit', 'apply_patch'). */
  providerToolName: string
  /** Canonical shape — the renderer keys off this. */
  shape: ToolShape
  /**
   * Hint for renderer / analytics card classification:
   *
   *   - `'bespoke'`: the renderer has a dedicated React card (Read,
   *     Write, Edit, Bash, apply_patch, …).
   *   - `'schema'`: the renderer uses SmartGenericRegistry to build a
   *     data-driven card (CronCreate, Skill, EnterPlanMode, …).
   *   - omitted = `'generic'` fallback (JSON renderer).
   *
   * MCP tools (`mcp__<slug>__<name>`) are classified separately via
   * `parseToolName` → kind=mcp and don't need this flag.
   */
  cardStyle?: 'bespoke' | 'schema'
}

/**
 * Probe result for {@link JackProvider.detect}. Used by the bootstrap
 * gate UI (`ProviderGate`) to decide whether to render the rest of the
 * app and, when missing or unauthenticated, what affordance to show
 * (install command, sign-in flow, docs link).
 *
 * On the `installed: true` branch, `authenticated` is an OPTIONAL
 * three-state signal:
 *   - `true`  → credentials present and probably valid
 *   - `false` → binary present, credentials missing or expired
 *   - omitted → provider doesn't model auth (e.g. SDK that's self-contained,
 *               or auth is implicit via the same install)
 */
export type ProviderDetectResult =
  | {
      installed: true
      /** Tri-state: true = creds present, false = creds missing/expired, undefined = N/A. */
      authenticated?: boolean
      /** Human-readable reason when `authenticated: false` (e.g. "OAuth token expired"). */
      authReason?: string
      /** Single-line command that authenticates (e.g. `claude login` / `codex login` / `gemini auth login`). */
      signInCommand?: string
      /** External docs URL for the auth flow when distinct from install docs. */
      authDocsUrl?: string
      /** Runtime version, display only — rendered verbatim, never compared or parsed by the host. */
      version?: string
      /**
       * Single-line shell command that updates the installed runtime in place
       * (e.g. `claude update`, `npm install -g @openai/codex@latest`). Same
       * contract as `installCommand`: full provider CLI syntax, typed into a
       * shell by the host, never composed or parsed by it.
       */
      updateCommand?: string
      details?: Record<string, unknown>
    }
  | {
      installed: false
      reason: string
      probedPaths?: string[]
      /** Single-line shell command that installs the missing runtime. */
      installCommand?: string
      /** External docs URL pointing at the canonical install guide. */
      docsUrl?: string
    }

/**
 * One backend = one wire-protocol implementation. A provider can ship
 * several (Claude: `sdk` bundles cli.js inside the asar, `cli` calls the
 * user's locally installed binary). Selection happens via
 * `JACK_AGENT_BACKEND` env var; default is `JackProvider.defaultBackendId`.
 *
 * `factory` is lazy so unused backends pay zero cost at boot.
 */
export type BackendDescriptor = {
  id: string
  label: string
  factory: () => AgentBackend
  /**
   * True when the backend ships its own runtime and doesn't depend on a
   * host install (e.g. Claude's `sdk` backend embeds `cli.js` inside the
   * asar). The bootstrap gate skips the install-missing screen when the
   * active backend is self-contained, regardless of `detect()` result.
   * Defaults to `false` for backends that drive a host-installed binary.
   */
  selfContained?: boolean
  /**
   * Backend-level capability overrides. When present, these take precedence
   * over the provider-level {@link CapabilityMatrix} for sessions running
   * on this backend. Provider-level remains the default for backends that
   * don't override.
   *
   * Use case: Gemini ships `cli` (stream-json) and `acp` (JSON-RPC)
   * transports with **different** feature sets — ACP exposes structured
   * plan, live model switch, callback-style permission gating; stream-json
   * has none. The provider declares the LCD at provider-level and ACP
   * overrides the deltas. Pattern A providers (Claude SDK/CLI are wire-
   * identical) typically don't need this and leave it undefined.
   */
  capabilities?: Partial<CapabilityMatrix>
}

/**
 * Context the host hands to {@link JackProvider.prepareSpawnOptions} so the
 * provider can decide what to wire (e.g. asar-unpacked CLI path in packaged
 * builds vs. a no-op in dev). Kept narrow on purpose — providers that need
 * more state should read it themselves.
 */
export type PrepareSpawnContext = {
  /** True in packaged builds (Electron `app.isPackaged`). */
  isPackaged: boolean
}

/**
 * MCP server registration in canonical wire-format shape. Same type
 * used at both ends of the knowledge pipeline: as
 * {@link KnowledgeContext.mcpServers} (input to the provider) and as
 * {@link AgentQueryOptions.mcpServers} (output from
 * {@link JackProvider.applyKnowledgeContext}). Each provider's
 * applyKnowledgeContext translates the merged context into its native
 * runtime layout (Claude SDK `mcpServers` map; Codex `mcp_servers.toml`;
 * Gemini ACP `session/new { mcpServers }`).
 *
 * Re-exported as `McpServerSpec` from `./backend` — same type, two names
 * for ergonomics in different code paths.
 */
export type KnowledgeMcpResolution = McpServerSpec

/**
 * Provider-neutral container for everything the host has computed about the
 * agent's working context: the system prompt addendum (markdown), the extra
 * working directories, and any MCP server registrations resolved from
 * `kind=mcp` knowledge sources.
 *
 * The host merges multiple KnowledgeContexts (workspace context +
 * AgentDefinition knowledge + per-instance overrides) into one before
 * handing it to {@link JackProvider.applyKnowledgeContext}, which folds it
 * into the provider's native {@link AgentQueryOptions} shape.
 */
export type KnowledgeContext = {
  /**
   * Markdown block to append to the agent's system prompt. Already formatted
   * — providers can either embed it verbatim (Claude `systemPrompt.append`)
   * or split it across system / first-user message (other providers).
   */
  systemPromptAppend: string
  /** Absolute paths the agent should treat as part of its working set. */
  directories: string[]
  /** Resolved MCP server registrations keyed by slug. */
  mcpServers: Record<string, KnowledgeMcpResolution>
}

/**
 * Visual identity declared by each provider. The host surfaces it in the
 * chat composer + sidebar so the user sees which provider is driving a
 * session at a glance.
 *
 * Lightweight by design — providers shouldn't need to ship images or
 * elaborate themes. Renderer treats `accentColor` as a CSS color (any
 * format CSS accepts) and `iconKey` as an enum of curated lucide icon
 * names the renderer maps to React components. Providers that don't
 * declare branding fall back to neutral defaults.
 */
/**
 * Curated icon catalog keys the renderer knows how to map to lucide React
 * components. Hybrid closed/open: well-known values get autocomplete;
 * arbitrary strings still type-check (the renderer falls back to a default
 * icon for unknown keys, so a provider can ship a forward-looking key
 * without breaking older hosts).
 */
export type ProviderIconKey =
  | 'sparkles'
  | 'cpu'
  | 'gem'
  | 'bot'
  | 'brain'
  | 'star'
  | 'wand'
  | 'zap'
  | (string & {})

export type ProviderBranding = {
  /**
   * Primary accent color. Used as a subtle border on the chat composer +
   * a small dot/icon next to the provider name in sidebar entries.
   * Format: any valid CSS color (`#ff6b6b`, `oklch(...)`).
   *
   * Choose a color with enough contrast on both light + dark themes
   * (~50% lightness works). The renderer applies it at low opacity for
   * borders so vivid hex codes are fine.
   */
  accentColor: string
  /**
   * Curated icon key — one of {@link ProviderIconKey}. Keeping this a
   * closed/open enum (instead of free-form SVG/asset) means providers
   * don't ship rendering assets and the host stays in control of what
   * shapes can land in the UI. Unknown keys fall back to a default icon
   * in the renderer.
   */
  iconKey?: ProviderIconKey
}

export type JackProvider = {
  id: ProviderId
  label: string
  /**
   * Visual identity (accent color + icon) the renderer can use to mark
   * which provider drives a session. Optional; renderer falls back to
   * neutral host theme when absent.
   */
  branding?: ProviderBranding
  /**
   * Probe the host to see if the provider is usable (binary installed,
   * credentials present, …). Surface result in the bootstrap gate.
   */
  detect(): Promise<ProviderDetectResult>
  backends: BackendDescriptor[]
  /** Must match one of `backends[].id`. Used when no env override is set. */
  defaultBackendId: string
  capabilities: CapabilityMatrix
  /**
   * Declarative rules that tell the host how to interpret this provider's
   * data. Distinct from {@link CapabilityMatrix} (what the provider CAN do
   * — drives UI gating) — `policies` say *how* the host should handle
   * content the provider emits or persists. Provider authors declare them
   * statically; the host consumes them at well-defined entry points
   * (`readSessionTranscript`, chat-core reducer via ReduceContext, …).
   *
   * Optional everywhere: a provider that doesn't need any rule simply
   * omits the field. New rule namespaces grow {@link ProviderPolicies}
   * without breaking existing providers.
   */
  policies?: ProviderPolicies
  /**
   * Default model identifiers for host one-shot tasks. Read by suggester
   * call sites (session naming, agent-def hint, shared-template hint) so
   * they don't hardcode a Claude-specific model.
   */
  modelDefaults: ProviderModelDefaults
  /**
   * Options surfaced in the inline Model dropdown under the chat composer.
   * Empty / omitted = no Model dropdown rendered (regardless of
   * `liveModelSwitch`). Selection fires the provider's `/model <value>`
   * slash handler. Hardcoded list is fine for providers with a fixed
   * family (Claude: opus/sonnet/haiku); providers whose available models
   * are dynamic per-session (Gemini's `availableModels[]`) leave this
   * empty until a per-session push lands.
   */
  modelOptions?: readonly ProviderModelOption[]
  /**
   * Optional dynamic model catalog. When present, the host calls this to
   * discover the currently-available models (e.g. a CLI that ships its own
   * catalog and evolves faster than a hardcoded list) and uses the result
   * as the base for the inline Model dropdown instead of {@link modelOptions}.
   *
   * Semantics:
   *   - Called by the host when it (re)builds the provider listing
   *     (`provider:list`), and the result is cached alongside the rest of the
   *     listing (refreshed on `provider:recheck` / boot).
   *   - The provider is responsible for filtering to user-selectable models
   *     and returning display-ready `{ value, label }` entries.
   *   - On throw or an empty result the host falls back to the static
   *     {@link modelOptions}, so implementing this never *removes* the
   *     dropdown — it only refreshes it. User-defined custom models are
   *     merged on top of whichever base list is used.
   *
   * Presence-based (no `CapabilityMatrix` flag): a provider with a stable
   * family just declares `modelOptions` and omits this.
   */
  listModels?(): Promise<readonly ProviderModelOption[]>
  /**
   * Reasoning-effort tiers surfaced in the inline Effort dropdown.
   * Empty / omitted = no Effort dropdown rendered. Selection fires the
   * provider's `/effort <value>` slash handler. Only Claude exposes
   * effort tiers as a live switch; other providers (Codex via
   * spawn-time, Gemini not at all) leave this empty.
   */
  effortLevels?: readonly string[]
  /**
   * Tools the provider surfaces in `tool_use` messages, with their
   * canonical shape. Tools not listed fall back to the generic renderer.
   * The `mcp__` prefixed tools are dynamic and resolved at runtime, not
   * declared here.
   */
  toolCatalog: ToolDescriptor[]
  /**
   * Optional hook called by the host right before each `backend.query()`
   * so the provider can wire packaging-specific spawn details (e.g.
   * Claude's SDK backend pointing at an asar-unpacked `cli.js` and the
   * macOS Electron Helper). Mutate `options` in place. Called once per
   * spawn, after the host has already populated `cwd`, `mcpServers`,
   * knowledge context, and any sandbox `spawner`. No-op for providers
   * that don't need it (CLI-only, dev-only, …).
   */
  prepareSpawnOptions?(options: AgentQueryOptions, ctx: PrepareSpawnContext): void
  /**
   * Parse a wire tool name into a {@link NormalizedToolRef}. Each provider
   * owns its own naming convention (Claude: `mcp__<slug>__<tool>` for MCP,
   * literal name for native; Codex: `apply_patch` style; …). The host
   * calls this whenever it needs to reason about a tool name without
   * committing to a specific provider's format — e.g. detecting Jack's
   * own MCP tools, MCP card classification, audit logs.
   */
  parseToolName(rawName: string): NormalizedToolRef
  /**
   * Optional slash-command support. Providers that surface a `/command`
   * UX (Claude's `.claude/commands/`, the `<command-name>` envelope in
   * transcripts, etc.) declare it here; providers without any slash
   * convention (Codex, Gemini, …) leave it undefined and the renderer
   * hides the slash autocomplete + skips envelope detection.
   */
  slashCommands?: SlashCommandSupport
  /**
   * Fold a provider-neutral {@link KnowledgeContext} into the provider's
   * native {@link AgentQueryOptions} shape. Mutates `options` in place.
   *
   * Claude maps the three fields onto SDK options:
   *   - `systemPromptAppend` → `systemPrompt.append`
   *   - `directories` → `additionalDirectories`
   *   - `mcpServers` → `mcpServers`
   *
   * Other providers may package the same data differently (e.g. Codex
   * inlines MCP into a config TOML and treats `directories` as sandbox
   * mount points). Called once per spawn, after the host has merged
   * workspace context + AgentDefinition knowledge + per-instance
   * overrides into a single {@link KnowledgeContext}.
   */
  applyKnowledgeContext(context: KnowledgeContext, options: AgentQueryOptions): void
  /**
   * Read a session's persisted transcript and return it as
   * {@link NormalizedMessage}[]. Replaces direct `getSessionMessages`
   * calls sprinkled across the host (indexer, mobile routes, IPC, name
   * suggester) — those used to import from the Claude SDK and would
   * crash for any other provider. Now they go through this hook.
   *
   * Implementations MUST:
   *   - return rows in chronological order (oldest first)
   *   - populate `messageId` on every message that has one in the source
   *     (Claude JSONL `uuid` → top-level `messageId`)
   *   - preserve `raw` verbatim (lossless)
   *
   * Returns an empty array when the session has no transcript yet (e.g.
   * fresh row, never sent a turn).
   */
  readSessionTranscript(opts: ReadSessionTranscriptOptions): Promise<NormalizedMessage[]>
  /**
   * Report whether a session's provider-side transcript file still exists.
   *
   * Motivation: {@link readSessionTranscript} returns `[]` for BOTH "brand
   * new session, nothing written yet" and "transcript deleted by the
   * provider's own retention", so the host cannot tell a resumable session
   * from a ghost one on read alone. This method is the existence primitive
   * that disambiguates them, letting the host auto-archive sessions whose
   * history is gone.
   *
   * Semantics are conservative by design because `'missing'` is a claim the
   * host acts on destructively-ish (it auto-archives the row). The asymmetry
   * is deliberate: a false `'missing'` archives a live session, while a false
   * `'present'` costs the user only one stale row — so `'unknown'` is the
   * correct answer under ANY doubt. Return:
   *
   *   - `'present'` — only when the file was actually found and stat'd.
   *   - `'missing'` — only when the lookup root was resolved with confidence
   *     AND an exhaustive lookup found nothing. Never guess this.
   *   - `'unknown'` — root unresolvable, permission/I/O error, no profile
   *     routing available, a `configDir` the implementation cannot honor, or
   *     any doubt whatsoever.
   *
   * Optional + presence-based (no {@link CapabilityMatrix} flag): a provider
   * that omits this method is treated by the host as all-`'unknown'`, and its
   * sessions are never swept.
   */
  sessionTranscriptState?(
    opts: SessionTranscriptStateOptions
  ): Promise<SessionTranscriptState>
  /**
   * Attach an in-process MCP server to the spawn options. Used by the
   * host to expose Jack-specific tools to the agent (e.g. partner
   * transcript reader for reviewer/tester slots in pair mode) without
   * going through an external MCP process.
   *
   * Provider-neutral spec: the host hands name/version + tool list, the
   * provider wraps them into whatever shape its SDK accepts. Optional —
   * providers without an in-process MCP API simply omit this method, and
   * the host quietly degrades (the agent doesn't get the Jack tools).
   *
   * Claude wraps via `createSdkMcpServer` + `tool` from the agent SDK.
   * Codex SDK has no in-process MCP — global `codex mcp add` only — so
   * `codexProvider` leaves this undefined and pair-mode reviewers
   * running on Codex don't get `get_partner_transcript`. Documented
   * limitation.
   */
  attachInProcessMcpServer?(
    options: AgentQueryOptions,
    spec: InProcessMcpServerSpec
  ): void
  /**
   * Pattern B (ACP-speaking providers like jack-gemini): the host injects
   * a {@link ClientToolHandler} the provider invokes for fs/terminal/tools
   * execution requested by the agent over JSON-RPC. The provider stores
   * the reference and routes ACP `fs/*`, `terminal/*`, `tools/*` requests
   * through it instead of calling `node:fs` / `node-pty` directly.
   *
   * Pattern A providers (Claude, Codex) leave this undefined; the host
   * detects the pattern by absence and skips wiring.
   */
  attachClientToolHandler?(
    handler: ClientToolHandler,
    ctx: ClientToolHandlerAttachContext
  ): void
  /**
   * Persisted permission rules manager. The host's
   * `permissions:{list,add,remove}` IPC dispatches through this — providers
   * that don't persist permission rules (sandbox-only models like Codex)
   * leave it undefined and the host returns empty snapshots.
   */
  persistedPermissions?: PersistedPermissionsApi
  /**
   * Usage / billing capability — provider-owned data flow. See
   * {@link UsageApi}. Optional; when undefined the chip degrades to
   * showing nothing (and `capabilities.usage` MUST be `false`). The
   * provider stays the single source of truth: host plumbs, never
   * decodes.
   */
  usage?: UsageApi
  /**
   * Multi-profile capability — multiple isolated config/identity dirs
   * selectable per session. See {@link ProfilesApi}. Optional; when
   * undefined `capabilities.profiles` MUST be `false` and the host hides
   * every profile-related affordance. When defined, the host calls
   * `applyProfile(options, profileId)` once per spawn so the provider can
   * inject its native config-dir env var (Claude `CLAUDE_CONFIG_DIR`,
   * Codex `CODEX_HOME`, …).
   */
  profiles?: ProfilesApi
  /**
   * Docker sandbox capability — provider declares the image, binary name,
   * and config-dir mount the host needs to spawn a sandboxed session for
   * this provider. See {@link SandboxApi}. Optional; when undefined
   * `capabilities.sandbox` MUST be `false` and the host disables sandbox
   * mode for this provider's sessions.
   */
  sandbox?: SandboxApi
  /**
   * One-shot completion capability — non-agentic, no tools, no session.
   * See {@link OneshotApi}. Optional; when undefined `capabilities.oneshot`
   * MUST be `false` and the host disables any UI affordance that relies
   * on this primitive (e.g. CommitComposer's AI commit message button).
   */
  oneshot?: OneshotApi
  /**
   * User-configurable defaults applied to newly-created sessions —
   * which model, reasoning-effort tier, and permission mode the host
   * should pre-fill on the session row when the user spawns a new
   * session against this provider. See {@link ProviderDefaultsApi}.
   *
   * Optional + presence-based. A provider that omits the field doesn't
   * appear in `Settings → Provider defaults` and no pre-fill happens for
   * its sessions (the runtime falls back to its built-in default model /
   * effort / permission_mode at spawn time). Catalog-only contract: the
   * provider declares the legal values, the host owns storage (kv) and
   * resolution.
   */
  defaults?: ProviderDefaultsApi
  /**
   * Spawn diagnostics capability — advisory, non-fatal observations about a
   * session (e.g. an oversized memory file) that the host surfaces as a
   * generic banner. See {@link DiagnosticsApi}.
   *
   * Optional + presence-based, like {@link defaults}: a provider that omits
   * the field produces no banners and the host never calls in. No
   * `CapabilityMatrix` flag — there is no persistent UI affordance to gate.
   * Diagnostics are strictly advisory: they never block or fail a spawn.
   */
  diagnostics?: DiagnosticsApi
  /**
   * Headless authentication affordance — the command a human runs on a
   * machine with no browser, no keychain and no display to authenticate this
   * provider. See {@link HeadlessAuthApi}.
   *
   * Consumed by headless hosts (a Jack node, `jackd`), which have no login UI
   * and can only tell their operator what to run. Distinct from
   * {@link HostServices.auth.openCookieLoginWindow}, which is irreducibly a
   * window, and from {@link SlashCommandSupport.terminalRun}, which is a slash
   * command surface presuming a terminal the node's clients don't have.
   *
   * Optional + presence-based, like {@link defaults} / {@link diagnostics}: a
   * provider that omits the field offers no headless affordance and the host
   * says nothing about it. No `CapabilityMatrix` flag. The host prints what
   * this returns and never parses it.
   */
  headlessAuth?: HeadlessAuthApi
  /**
   * Transcript portability — move one conversation to another machine and take
   * one back. See {@link TranscriptPortabilityApi}.
   *
   * Consumed by the cross-node handoff (ADR 0023): two hosts that never talk to
   * each other, so the copy is two halves — one exports, the other imports —
   * with a client carrying an opaque base64 blob between them. Distinct from
   * {@link ProfilesApi.transferSession}, which relocates a transcript between
   * two profiles on **one** filesystem and stays as it is.
   *
   * Optional + presence-based, like {@link defaults} / {@link diagnostics}: a
   * provider that omits the field cannot relocate its conversations, and every
   * handoff surface goes absent rather than disabled. No `CapabilityMatrix`
   * flag. The host never inspects what it carries.
   */
  transcripts?: TranscriptPortabilityApi
  /**
   * Provider-declared configuration toggles — boolean settings the host
   * renders as generic on/off controls and persists via the provider. See
   * {@link ProviderSettingsApi}.
   *
   * Optional + presence-based, like {@link defaults} / {@link diagnostics}:
   * a provider that omits the field exposes no toggles and the host renders
   * nothing. No `CapabilityMatrix` flag. The host never interprets a
   * toggle's `id` — it only lists them and round-trips get/set, so no
   * provider-specific knowledge leaks into the host. Claude uses this to
   * surface its `switchModelsOnFlag` safety-fallback toggle per project.
   */
  settings?: ProviderSettingsApi
  /**
   * Interactive-launch capability — build the command that starts this
   * provider's interactive CLI (its terminal TUI) for a session, pre-loaded
   * with the composed context. See {@link InteractiveLaunchApi} and ADR 0006
   * ("Dual session engine"). Powers the per-session `terminal` engine, where
   * a human drives the embedded TUI (subscription-billed) instead of the
   * stream-json control protocol (Agent SDK credit pool).
   *
   * Optional + presence-based, like {@link defaults} / {@link diagnostics}: a
   * provider that omits the field does not support the terminal engine, and
   * the host hides the engine picker for it. No `CapabilityMatrix` flag.
   */
  interactiveLaunch?: InteractiveLaunchApi
  /**
   * Fold a concrete model id to a canonical key for *same-model* equality.
   *
   * The host compares the model a session was resolved to at boot
   * (`session_init.model`) against the model that actually served each
   * assistant turn (`assistant.message.model`) to detect an unsolicited
   * provider-side switch (e.g. Claude Fable's guardrail fallback to Opus).
   * That comparison is a plain string inequality — but some providers emit
   * two spellings of the *same* served model across those two channels.
   * Claude is the case in point: `session_init` echoes the requested
   * context-window variant (`claude-opus-4-8[1m]`) while each assistant
   * turn reports the plain API id (`claude-opus-4-8`), so a naive `!==`
   * false-fires on every turn of a 1M session.
   *
   * A provider implements this to strip such non-identifying decoration
   * (the `[1m]` suffix for Claude) so that ids denoting the same served
   * model canonicalize equal. It MUST be a pure, idempotent string→string
   * map and MUST preserve genuine model-family differences (Fable vs Opus
   * must stay distinct). Optional + presence-based: when a provider omits
   * it the host compares raw ids verbatim (identity canonicalization).
   */
  canonicalModelId?(id: string): string
  /**
   * Optional one-shot activation hook. Called once by the host during
   * registration with a {@link HostServices} bag scoped to this
   * provider's id (kv namespace, auth partition prefix). Providers that
   * need host-side primitives (encrypted credential storage, child auth
   * windows, …) store the `host` reference and use it lazily; providers
   * that are pure (Codex, Gemini today) leave this undefined.
   *
   * Activation MUST be idempotent: calling `activate(host)` twice with
   * the same host is allowed and should not duplicate state. Activation
   * happens at registration time — well before any session spawns —
   * but providers MUST NOT block on network or disk here. Defer all I/O
   * to the methods that actually need it.
   *
   * The host calls `activate` synchronously enough that
   * `provider.usage`, `provider.persistedPermissions`, etc. can read
   * `host` from a closure / captured variable in subsequent invocations.
   * Async work inside `activate` is OK but the host won't await it
   * before exposing the provider — it's "fire and let it complete".
   */
  activate?(host: HostServices): void | Promise<void>
}

/**
 * Provider-neutral spec for an in-process MCP server the host wants to
 * expose to the agent. Each tool carries a zod schema for argument
 * validation + an async handler that produces MCP `content` blocks.
 *
 * Mirrors the surface of Claude's `tool()` factory but stays SDK-free
 * here so non-Claude providers can implement
 * {@link JackProvider.attachInProcessMcpServer} without dragging in
 * `@anthropic-ai/claude-agent-sdk`.
 */
export type InProcessMcpServerSpec = {
  name: string
  version: string
  tools: InProcessMcpToolSpec[]
  /**
   * Same contract as {@link McpServerSpec}'s `toolTimeoutMs`: the longest a
   * single tool call on this server may legitimately take, in ms. Providers
   * with a per-call timeout raise theirs to at least this value; providers
   * without one ignore it.
   */
  toolTimeoutMs?: number
}

/**
 * Context the host hands to {@link JackProvider.attachClientToolHandler}
 * so the provider can bridge wire-driven side channels back to the host
 * (e.g. mapping Gemini's `available_commands_update` notifications to
 * the renderer's per-session slash command store).
 *
 * Today only `sessionId` is consumed. `actorId` is reserved for the
 * future team-tier multi-user mode (north-star: every entity carries an
 * actor id so coordination scales beyond single-user). Adding a new
 * required field here would be a major bump; new optional fields ride
 * on a minor.
 */
export type ClientToolHandlerAttachContext = {
  /**
   * Host correlation id for the session being spawned. Required —
   * the provider stores it on its per-spawn slot so wire notifications
   * can route back to the right host-side consumer.
   */
  sessionId: string
  /**
   * Actor identity placeholder for future multi-user / team-tier
   * support. Today the host always passes `'self'` (or omits) since
   * Jack runs single-user; future remote-agent flows will populate
   * with `'user_xxx@team_yyy'` style strings.
   */
  actorId?: string
}

/**
 * Behaviour token the provider persists alongside each rule. Mirror of
 * Claude's `permissions.{allow,deny,ask}` arrays — providers with a
 * different vocabulary translate to/from this enum at their boundary.
 */
export type PermissionBehavior = 'allow' | 'deny' | 'ask'

/**
 * Layer the rule lives in. The four-way split mirrors Claude's
 * user/userLocal/project/projectLocal settings cascade. Providers that
 * persist fewer layers populate only the relevant blocks; consumers see
 * empty arrays for the rest.
 */
export type PermissionSource = 'user' | 'userLocal' | 'project' | 'projectLocal'

/**
 * Optional human-readable parse hint for {@link PermissionRule}. Providers
 * whose rule grammar has a recognisable "tool" + "pattern" decomposition
 * (Claude's `Bash(npm install)`, `Edit(*.ts)`) populate this so the UI can
 * render two columns instead of a raw string. Providers with a different
 * grammar (Codex `approval_policy` keyed by command prefix) leave it
 * undefined; the UI falls back to displaying `raw`.
 */
export type PermissionRuleHumanReadable = {
  /** Best-effort tool name extracted by the provider (e.g. `Bash`, `Edit`). */
  tool?: string
  /** Best-effort pattern extracted by the provider (the bit inside the parens, etc.). */
  pattern?: string
}

/**
 * One persisted rule as the provider stores it. `raw` is the only
 * field guaranteed across providers — it's the source of truth for
 * round-trip writes (remove/add use the raw string verbatim) and the
 * fallback display when no parse hint is available. The
 * `humanReadable` sidecar is a Claude-style ergonomic split that
 * other providers may opt out of.
 */
export type PermissionRule = {
  /** Original string as stored by the provider — source of truth for round-trip writes. */
  raw: string
  /** Optional parse hint for two-column UI rendering. */
  humanReadable?: PermissionRuleHumanReadable
}

export type PermissionsSourceBlock = {
  source: PermissionSource
  /** Absolute path of the settings file (null if no project context was provided). */
  path: string | null
  /** True if the file currently exists on disk. */
  exists: boolean
  allow: PermissionRule[]
  deny: PermissionRule[]
  ask: PermissionRule[]
}

export type PermissionsSnapshot = {
  user: PermissionsSourceBlock
  userLocal: PermissionsSourceBlock
  project: PermissionsSourceBlock
  projectLocal: PermissionsSourceBlock
}

/**
 * Persisted permission rules manager — provider-declared, optional. The
 * host's `permissions:list/add/remove` IPC dispatches through the active
 * provider's implementation. Providers without a persisted permissions
 * model leave this undefined and the host returns empty snapshots.
 *
 * The neutral shape (four sources × three behaviours × `tool(pattern)`
 * rules) was generalised from Claude's `.claude/settings*.json` cascade
 * but stays generic enough for other providers' approval-policy stores.
 * A provider with a different vocabulary (e.g. Codex `approval_policy`
 * keyed by command prefix) translates inside this method.
 */
export type PersistedPermissionsApi = {
  list(projectPath?: string): PermissionsSnapshot
  remove(
    source: PermissionSource,
    behavior: PermissionBehavior,
    rawRule: string,
    projectPath?: string
  ): boolean
  add(
    source: PermissionSource,
    behavior: PermissionBehavior,
    rawRule: string,
    projectPath?: string
  ): boolean
}

export type InProcessMcpToolSpec = {
  name: string
  description: string
  /**
   * Zod schema for the tool arguments — a `Record<fieldName, ZodType>`
   * (zod's "shape" form, what `z.object(...)` accepts). Provider
   * implementations consume it via the SDK helper of their choice
   * (Claude wraps with `tool(name, desc, schema, handler)` from
   * `@anthropic-ai/claude-agent-sdk`).
   *
   * `zod` is a peer dep of this SDK so consumer + provider type-check
   * against the same instance. The host always produces zod; trying
   * to stuff JSON Schema here would silently break Claude's wrapper.
   */
  schema: Record<string, ZodType>
  /**
   * Produces the MCP `content` blocks the model sees. Text blocks work
   * everywhere; `image` blocks reach the model only on providers that
   * declare {@link CapabilityMatrix.mcpImageResults} — the host is
   * expected to degrade a tool to text-only (e.g. a screenshot tool
   * returning the file path instead of pixels) when the flag is absent.
   *
   * `ctx` is optional and may be omitted entirely — see
   * {@link InProcessMcpToolCallContext}.
   */
  handler: (
    args: Record<string, unknown>,
    ctx?: InProcessMcpToolCallContext
  ) => Promise<{
    content: InProcessMcpContentBlock[]
    isError?: boolean
  }>
}

/**
 * Per-call context a provider passes as the second argument of
 * {@link InProcessMcpToolSpec.handler}.
 */
export type InProcessMcpToolCallContext = {
  /**
   * Aborted when the provider abandons the call (user interrupt, per-call
   * timeout, session teardown) — e.g. Claude forwards the
   * `createSdkMcpServer` handler's `extra.signal`. A handler that waits on
   * something long (a human review) should stop waiting and release its
   * resources when it fires. A provider that cannot observe cancellation
   * never passes `signal`; handlers must not rely on it being present.
   */
  signal?: AbortSignal
}

/**
 * A single MCP `content` block an {@link InProcessMcpToolSpec.handler}
 * may return. Mirrors the subset of the MCP `tools/call` result shape
 * Jack actually forwards:
 *
 *   - `text` — universally supported.
 *   - `image` — base64 payload + its mime type (e.g. `image/png`), for
 *     tools that produce pixels (the agent browser's screenshot). Only
 *     providers declaring {@link CapabilityMatrix.mcpImageResults} pass
 *     these through to the model; the rest see them dropped or rejected,
 *     so a tool that can emit images MUST have a text-only fallback.
 */
export type InProcessMcpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
