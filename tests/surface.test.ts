import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { z } from 'zod'
import * as sdk from '../src/index'
import {
  localSpawner,
  type AgentBackend,
  type AgentContextUsage,
  type AgentEffortLevel,
  type AgentForkSessionOptions,
  type AgentListSessionsOptions,
  type AgentPermissionMode,
  type AgentPermissionPrompts,
  type AgentQueryOptions,
  type AgentSession,
  type AgentTaskOutput,
  type AgentSettingsResponse,
  type AgentSystemPrompt,
  type BackendDescriptor,
  type BackendName,
  type CapabilityMatrix,
  type ClientToolHandlerAttachContext,
  type DiagnosticsApi,
  type DiagnosticsInspectContext,
  type HeadlessAuthApi,
  type HeadlessAuthCommand,
  type HeadlessAuthCommandInput,
  type HostFileDerivedCache,
  type HostJsonValue,
  type HostServices,
  type InProcessMcpContentBlock,
  type InProcessMcpServerSpec,
  type InProcessMcpToolCallContext,
  type InProcessMcpToolSpec,
  type JackProvider,
  type KnowledgeContext,
  type McpServerCallLimits,
  type McpServerSpec,
  type MonthlySpendMetric,
  type NormalizedElicitationRequest,
  type NormalizedElicitationResult,
  type ParsedSlashEnvelope,
  type PermissionBehavior,
  type PermissionRule,
  type PermissionSource,
  type PermissionsSnapshot,
  type PermissionsSourceBlock,
  type PersistedPermissionsApi,
  type ProcessHandle,
  type ProcessSpawner,
  type ProviderBranding,
  type ProviderDetectResult,
  type ProviderIconKey,
  type ProviderModelDefaults,
  type ProviderModelOption,
  type ProviderDiagnostic,
  type ProviderDiagnosticSeverity,
  type ProviderPolicies,
  type SessionTranscriptState,
  type SessionTranscriptStateOptions,
  type SlashCommandDef,
  type SlashCommandScope,
  type SlashCommandSupport,
  type SpawnArgs,
  type TerminalRunSpec,
  type TimeWindowMetric,
  type TokenUtilizationMetric,
  type ToolDescriptor,
  type TranscriptExportResult,
  type TranscriptImportResult,
  type TranscriptPortabilityApi,
  type UsageApi,
  type UsageConnectContext,
  type UsageConnectOption,
  type UsageConnectResult,
  type UsageMetric,
  type UsageSnapshot,
  type UsageStatus
} from '../src/index'

// Surface-level smoke: every named export the README/spec promises must
// remain importable AND keep its shape. These tests catch silent removals
// from the barrel and silent type drift before downstream consumers do.

test('barrel re-exports the runtime spawner', () => {
  assert.equal(typeof localSpawner, 'function')
})

test('JackProvider interface accepts a minimal valid implementation', () => {
  const minimal: JackProvider = {
    id: 'fixture',
    label: 'Fixture',
    detect: async () => ({ installed: true }),
    backends: [],
    defaultBackendId: 'sdk',
    capabilities: {} as CapabilityMatrix,
    modelDefaults: { oneShot: 'cheap-model' },
    toolCatalog: [],
    parseToolName: (rawName) => ({ kind: 'native', toolName: rawName }),
    applyKnowledgeContext: () => {},
    readSessionTranscript: async () => []
  }
  assert.equal(minimal.id, 'fixture')
})

test('SlashCommandDef discriminates by scope', () => {
  const builtin: SlashCommandDef = { name: 'help', scope: 'builtin' }
  const wireSourced: SlashCommandDef = { name: 'memory show', scope: 'wire' }
  const userFile: SlashCommandDef = {
    name: 'review', scope: 'user', body: '...', filePath: '/abs/.../review.md'
  }
  // The narrowing contract: scope tells you which fields exist.
  assert.equal(builtin.scope, 'builtin')
  assert.equal(wireSourced.scope, 'wire')
  if (userFile.scope === 'user' || userFile.scope === 'project') {
    assert.equal(userFile.body, '...')
  }
})

test('SlashCommandSupport.terminalRun is optional and returns TerminalRunSpec | null', () => {
  // Omitting terminalRun is valid — providers without a terminal bridge
  // (Codex, Gemini) leave it undefined and get the legacy refusal.
  const noBridge: SlashCommandSupport = { builtins: [] }
  assert.equal(noBridge.terminalRun, undefined)

  const autoRun: TerminalRunSpec = { commandLine: 'claude auth login', autoRun: true }
  const needsInput: TerminalRunSpec = {
    commandLine: 'claude plugin install ',
    autoRun: false
  }
  const tuiOnly: TerminalRunSpec = {
    commandLine: 'claude',
    autoRun: false,
    hint: 'then type /config in the session'
  }

  // When present, the mapping keys off the canonical name (no leading
  // slash) + rawArgs and returns the union TerminalRunSpec | null.
  const withBridge: SlashCommandSupport = {
    builtins: [],
    terminalRun(name: string, rawArgs: string): TerminalRunSpec | null {
      if (name === 'login') return autoRun
      if (name === 'plugin') {
        return { commandLine: `claude plugin ${rawArgs}`.trimEnd(), autoRun: rawArgs.length > 0 }
      }
      if (name === 'config') return tuiOnly
      return null // not terminal-runnable → host shows "not available"
    }
  }

  assert.deepEqual(withBridge.terminalRun?.('login', ''), autoRun)
  assert.equal(withBridge.terminalRun?.('plugin', '')?.autoRun, false)
  assert.equal(withBridge.terminalRun?.('plugin', 'install foo')?.autoRun, true)
  assert.equal(withBridge.terminalRun?.('config', '')?.hint, 'then type /config in the session')
  assert.equal(withBridge.terminalRun?.('resume', ''), null)
  assert.equal(needsInput.autoRun, false)
})

test('SlashCommandScope is open-ended for forward compat', () => {
  const known: SlashCommandScope = 'builtin'
  const future: SlashCommandScope = 'whatever-future-scope'
  assert.equal([known, future].length, 2)
})

test('PermissionRule uses raw + optional humanReadable', () => {
  const minimal: PermissionRule = { raw: 'Bash(npm install)' }
  const claudeStyle: PermissionRule = {
    raw: 'Bash(npm install)',
    humanReadable: { tool: 'Bash', pattern: 'npm install' }
  }
  assert.equal(minimal.raw, 'Bash(npm install)')
  assert.equal(claudeStyle.humanReadable?.tool, 'Bash')
})

test('PermissionsSnapshot covers four cascade sources', () => {
  const empty = (source: PermissionSource): PermissionsSourceBlock => ({
    source, path: null, exists: false, allow: [], deny: [], ask: []
  })
  const snap: PermissionsSnapshot = {
    user: empty('user'),
    userLocal: empty('userLocal'),
    project: empty('project'),
    projectLocal: empty('projectLocal')
  }
  assert.equal(Object.keys(snap).length, 4)
})

test('PersistedPermissionsApi shape', () => {
  const api: PersistedPermissionsApi = {
    list: () => ({
      user: { source: 'user', path: null, exists: false, allow: [], deny: [], ask: [] },
      userLocal: { source: 'userLocal', path: null, exists: false, allow: [], deny: [], ask: [] },
      project: { source: 'project', path: null, exists: false, allow: [], deny: [], ask: [] },
      projectLocal: { source: 'projectLocal', path: null, exists: false, allow: [], deny: [], ask: [] }
    }),
    add: () => false,
    remove: () => false
  }
  const behavior: PermissionBehavior = 'allow'
  assert.equal(typeof api.list, 'function')
  assert.equal(behavior, 'allow')
})

test('McpServerSpec discriminated union covers stdio / http / sse', () => {
  const stdio: McpServerSpec = { type: 'stdio', command: 'mcp-bin' }
  const http: McpServerSpec = { type: 'http', url: 'https://example.com' }
  const sse: McpServerSpec = { type: 'sse', url: 'https://example.com/sse' }
  assert.deepEqual([stdio.type, http.type, sse.type], ['stdio', 'http', 'sse'])
})

test('AgentQueryOptions.mcpServers is keyed McpServerSpec', () => {
  const opts: AgentQueryOptions = {
    cwd: '/tmp',
    mcpServers: {
      filesystem: { type: 'stdio', command: 'mcp-fs' }
    }
  }
  assert.equal(opts.mcpServers?.filesystem.type, 'stdio')
})

test('CapabilityMatrix exposes liveEffortSwitch (decoupled from liveModelSwitch)', () => {
  const caps: CapabilityMatrix = {
    partialMessages: false,
    hooks: { PreToolUse: false, PostToolUse: false },
    planMode: false,
    askUserQuestion: false,
    subagents: 'none',
    mcp: false,
    structuredPatch: false,
    resumeSession: false,
    liveModelSwitch: true,
    liveEffortSwitch: false,
    livePermissionModeSwitch: false,
    permissionGranularity: 'callback',
    usage: false,
    permissionModes: ['default']
  }
  assert.equal(caps.liveEffortSwitch, false)
  assert.deepEqual(caps.permissionModes, ['default'])
})

test('CapabilityMatrix.permissionModes is provider-declared catalog', () => {
  const claudeShape: CapabilityMatrix['permissionModes'] = [
    'default',
    'acceptEdits',
    'plan',
    'auto'
  ]
  const codexShape: CapabilityMatrix['permissionModes'] = [
    'default',
    'acceptEdits',
    'bypassPermissions'
  ]
  // AgentPermissionMode is now open — providers can invent new strings
  // without breaking the type.
  const futureShape: CapabilityMatrix['permissionModes'] = [
    'default',
    'whatever-future-mode'
  ]
  assert.equal(claudeShape.length, 4)
  assert.equal(codexShape.length, 3)
  assert.equal(futureShape[1], 'whatever-future-mode')
})

test('permissionGranularity hybrid open union', () => {
  const knownCallback: CapabilityMatrix['permissionGranularity'] = 'callback'
  const knownSandbox: CapabilityMatrix['permissionGranularity'] = 'sandbox-only'
  const knownHybrid: CapabilityMatrix['permissionGranularity'] = 'hybrid'
  const future: CapabilityMatrix['permissionGranularity'] = 'tty-interactive'
  assert.deepEqual([knownCallback, knownSandbox, knownHybrid, future].length, 4)
})

test('AgentSession.setEffortLevel takes typed effort level', () => {
  type Method = AgentSession['setEffortLevel']
  // Compile-time only — invoking the method on a null cast would crash.
  const ok: Method = (effort: AgentEffortLevel | undefined) => {
    return Promise.resolve(effort)
  }
  assert.equal(typeof ok, 'function')
})

test('ClientToolHandlerAttachContext has required sessionId + optional actorId', () => {
  const ctx: ClientToolHandlerAttachContext = {
    sessionId: 'host-session-123',
    actorId: 'self'
  }
  assert.equal(ctx.sessionId, 'host-session-123')
})

test('ProviderBranding accepts curated iconKey + accent color', () => {
  const branding: ProviderBranding = {
    accentColor: '#D97757',
    iconKey: 'sparkles'
  }
  const future: ProviderIconKey = 'future-icon'
  assert.equal(branding.iconKey, 'sparkles')
  assert.equal(future, 'future-icon')
})

test('ProviderModelOption / ModelDefaults', () => {
  const opt: ProviderModelOption = { value: 'opus', label: 'Opus' }
  const defaults: ProviderModelDefaults = { oneShot: 'haiku' }
  assert.equal(opt.value, 'opus')
  assert.equal(defaults.oneShot, 'haiku')
})

test('DiagnosticsApi — spawn diagnostics capability surface', () => {
  const severity: ProviderDiagnosticSeverity = 'warning'
  const diag: ProviderDiagnostic = {
    id: 'claude.memory.oversize',
    severity,
    title: 'Large CLAUDE.md file detected',
    detail: '/repo/CLAUDE.md — 52,000 chars (> 40,000)',
    paths: ['/repo/CLAUDE.md']
  }
  const api: DiagnosticsApi = {
    inspectSpawn: async (ctx: DiagnosticsInspectContext) => {
      assert.equal(typeof ctx.cwd, 'string')
      return [diag]
    }
  }
  // Presence-based capability: a provider MAY attach it to JackProvider.
  const provider: Partial<JackProvider> = { diagnostics: api }
  assert.equal(provider.diagnostics, api)
  assert.equal(diag.severity, 'warning')
  assert.deepEqual(diag.paths, ['/repo/CLAUDE.md'])
})

test('HeadlessAuthApi — headless login affordance, profile-aware', async () => {
  // The provider owns the whole string, binary included (TerminalRunSpec
  // precedent): the host prints it and never composes provider CLI syntax.
  const api: HeadlessAuthApi = {
    async command(input: HeadlessAuthCommandInput): Promise<HeadlessAuthCommand> {
      // Profile-aware: whatever pins the requested profile rides in `env`,
      // resolved by the provider (Claude: via profiles.applyProfile). The
      // host never names the variable.
      return {
        commandLine: 'claude auth login --claudeai',
        ...(input.profileId
          ? { env: { CLAUDE_CONFIG_DIR: `/home/op/.claude-${input.profileId}` } }
          : {})
      }
    },
    hint: 'prints a URL — open it elsewhere and paste the code back',
    tokenEnvVar: 'ANTHROPIC_API_KEY'
  }

  const implicitDefault = await api.command({})
  assert.equal(implicitDefault.commandLine, 'claude auth login --claudeai')
  assert.equal(implicitDefault.env, undefined)
  assert.equal(implicitDefault.cwd, undefined)

  // A node with more than one profile can authenticate each: same command
  // line, different pinning env.
  const work = await api.command({ profileId: 'work' })
  const personal = await api.command({ profileId: 'personal' })
  assert.equal(work.commandLine, personal.commandLine)
  assert.notDeepEqual(work.env, personal.env)

  assert.equal(api.tokenEnvVar, 'ANTHROPIC_API_KEY')

  // Presence-based capability: a provider MAY attach it to JackProvider…
  const provider: Partial<JackProvider> = { headlessAuth: api }
  assert.equal(provider.headlessAuth, api)

  // …and one that omits it keeps working unchanged — the host simply has no
  // headless affordance to offer for it.
  const minimal: JackProvider = {
    id: 'no-headless-auth',
    label: 'NoHeadlessAuth',
    detect: async () => ({ installed: true }),
    backends: [],
    defaultBackendId: 'sdk',
    capabilities: {} as CapabilityMatrix,
    modelDefaults: { oneShot: 'cheap-model' },
    toolCatalog: [],
    parseToolName: (rawName) => ({ kind: 'native', toolName: rawName }),
    applyKnowledgeContext: () => {},
    readSessionTranscript: async () => []
  }
  assert.equal(minimal.headlessAuth, undefined)

  // `hint` and `tokenEnvVar` are optional too — the interactive out-of-band
  // flow alone is a complete implementation.
  const bare: HeadlessAuthApi = {
    command: async () => ({ commandLine: 'someagent login', cwd: '/srv/app' })
  }
  assert.equal(bare.hint, undefined)
  assert.equal(bare.tokenEnvVar, undefined)
  assert.equal((await bare.command({ profileId: 'ignored' })).cwd, '/srv/app')
})

test('TranscriptPortabilityApi — a conversation crosses two machines intact', async () => {
  // Two hosts that never see each other's disk: each gets its own store, and
  // the only thing that travels between them is the opaque {format, content}
  // pair. That separation is the whole reason the call is two halves.
  const makeMachine = (
    disk: Map<string, string>,
    format: string
  ): TranscriptPortabilityApi => ({
    async exportSession(input): Promise<TranscriptExportResult> {
      // Profile omitted = the runtime's implicit default, exactly as with
      // `applyProfile` — the provider owns that resolution, not the host.
      const key = `${input.profileId ?? 'default'}:${input.projectPath}:${input.providerSessionId}`
      const raw = disk.get(key)
      // Missing transcript is a returned error, never a throw: the message is
      // going to reach a human.
      if (raw === undefined) return { ok: false, error: `no transcript for ${key}` }
      return { ok: true, format, content: Buffer.from(raw, 'utf8').toString('base64') }
    },
    async importSession(input): Promise<TranscriptImportResult> {
      // The hard semantic: refuse a format we cannot resume rather than write
      // a file that looks like a session and is not one.
      if (input.format !== format) {
        return { ok: false, error: `unsupported transcript format: ${input.format}` }
      }
      const key = `${input.profileId ?? 'default'}:${input.projectPath}:${input.newProviderSessionId}`
      disk.set(key, Buffer.from(input.content, 'base64').toString('utf8'))
      return { ok: true }
    }
  })

  const laptopDisk = new Map([['default:/repo:sess-a', '{"turn":1}\n{"turn":2}\n']])
  const nodeDisk = new Map<string, string>()
  const laptop = makeMachine(laptopDisk, 'claude-jsonl@1')
  const node = makeMachine(nodeDisk, 'claude-jsonl@1')

  const exported = await laptop.exportSession({
    providerSessionId: 'sess-a',
    projectPath: '/repo'
  })
  assert.equal(exported.ok, true)
  if (!exported.ok) return

  // The host carries this and looks inside neither field.
  const carried = { format: exported.format, content: exported.content }

  const imported = await node.importSession({
    newProviderSessionId: 'sess-b',
    // Canonical cwd on the TARGET machine — the working tree does not travel.
    projectPath: '/srv/checkout',
    ...carried
  })
  assert.deepEqual(imported, { ok: true })
  // Byte-identical on the far side: fidelity is the point of a handoff.
  assert.equal(nodeDisk.get('default:/srv/checkout:sess-b'), '{"turn":1}\n{"turn":2}\n')
  // Export is read-only — the source is still resumable until the host
  // archives it, which is what makes an interrupted move recoverable.
  assert.equal(laptopDisk.size, 1)

  // A provider that speaks a different dialect refuses instead of writing a
  // dead session.
  const otherRuntime = makeMachine(new Map(), 'codex-log@2')
  const refused = await otherRuntime.importSession({
    newProviderSessionId: 'sess-c',
    projectPath: '/srv/checkout',
    ...carried
  })
  assert.equal(refused.ok, false)
  if (refused.ok) return
  assert.match(refused.error, /unsupported transcript format/)

  // Missing source: `{ok:false}`, not a rejection.
  const missing = await laptop.exportSession({
    providerSessionId: 'nope',
    projectPath: '/repo',
    profileId: 'work'
  })
  assert.equal(missing.ok, false)

  // Presence-based capability: a provider MAY attach it to JackProvider…
  const provider: Partial<JackProvider> = { transcripts: laptop }
  assert.equal(provider.transcripts, laptop)

  // …and one that omits it stays valid — the host then renders no move
  // affordance at all (absent, not disabled).
  const minimal: JackProvider = {
    id: 'no-transcripts',
    label: 'NoTranscripts',
    detect: async () => ({ installed: true }),
    backends: [],
    defaultBackendId: 'sdk',
    capabilities: {} as CapabilityMatrix,
    modelDefaults: { oneShot: 'cheap-model' },
    toolCatalog: [],
    parseToolName: (rawName) => ({ kind: 'native', toolName: rawName }),
    applyKnowledgeContext: () => {},
    readSessionTranscript: async () => []
  }
  assert.equal(minimal.transcripts, undefined)
})

test('InProcessMcpToolSpec.schema is a zod-shape', () => {
  const tool: InProcessMcpToolSpec = {
    name: 'echo',
    description: 'echoes input',
    schema: { input: z.string() },
    handler: async (args) => ({
      content: [{ type: 'text', text: JSON.stringify(args) }]
    })
  }
  const server: InProcessMcpServerSpec = {
    name: 'jack', version: '1.0.0', tools: [tool]
  }
  assert.equal(server.tools[0]?.name, 'echo')
})

test('InProcessMcpToolSpec.handler may return image content blocks', () => {
  const png = 'iVBORw0KGgo='
  const screenshot: InProcessMcpToolSpec = {
    name: 'jack_browser_screenshot',
    description: 'captures the browser tab',
    schema: { path: z.string().optional() },
    handler: async () => ({
      content: [
        { type: 'text', text: '/tmp/shot.png' },
        { type: 'image', data: png, mimeType: 'image/png' }
      ]
    })
  }
  // Text-only handlers keep type-checking (no migration for existing tools).
  const textOnly: InProcessMcpToolSpec = {
    name: 'echo',
    description: 'echoes input',
    schema: {},
    handler: async () => ({ content: [{ type: 'text', text: 'ok' }] })
  }
  const blocks: InProcessMcpContentBlock[] = [
    { type: 'text', text: 'hi' },
    { type: 'image', data: png, mimeType: 'image/png' }
  ]
  assert.equal(blocks.length, 2)
  assert.equal(screenshot.name, 'jack_browser_screenshot')
  assert.equal(textOnly.name, 'echo')
})

test('McpServerSpec variants and InProcessMcpServerSpec accept optional toolTimeoutMs', () => {
  const hour = 60 * 60 * 1000
  const specs: McpServerSpec[] = [
    { type: 'stdio', command: 'mcp-bin', toolTimeoutMs: hour },
    { type: 'http', url: 'https://example.com', toolTimeoutMs: hour },
    { type: 'sse', url: 'https://example.com/sse', toolTimeoutMs: hour },
    { type: 'http', url: 'https://example.com' }
  ]
  const limits: McpServerCallLimits = {}
  const server: InProcessMcpServerSpec = {
    name: 'jack', version: '1.0.0', tools: [], toolTimeoutMs: hour
  }
  assert.equal(specs[0]?.toolTimeoutMs, hour)
  assert.equal(specs[3]?.toolTimeoutMs, undefined)
  assert.equal(limits.toolTimeoutMs, undefined)
  assert.equal(server.toolTimeoutMs, hour)
})

test('InProcessMcpToolSpec.handler receives an optional abort signal', async () => {
  const waiting: InProcessMcpToolSpec = {
    name: 'jack_git_commit',
    description: 'waits for the human review',
    schema: {},
    handler: (_args, ctx) => new Promise((resolve) => {
      ctx?.signal?.addEventListener('abort', () =>
        resolve({ content: [{ type: 'text', text: 'cancelled' }], isError: true })
      )
    })
  }
  const controller = new AbortController()
  const ctx: InProcessMcpToolCallContext = { signal: controller.signal }
  const pending = waiting.handler({}, ctx)
  controller.abort()
  const res = await pending
  assert.equal(res.isError, true)
  // Providers that cannot observe cancellation call with args only.
  const echo: InProcessMcpToolSpec = {
    name: 'echo', description: '', schema: {},
    handler: async (args) => ({ content: [{ type: 'text', text: JSON.stringify(args) }] })
  }
  assert.equal((await echo.handler({ a: 1 })).content.length, 1)
})

test('CapabilityMatrix.mcpImageResults is optional and defaults to absent', () => {
  const base: CapabilityMatrix = {
    partialMessages: false,
    hooks: { PreToolUse: false, PostToolUse: false },
    planMode: false,
    askUserQuestion: false,
    subagents: 'none',
    mcp: true,
    structuredPatch: false,
    resumeSession: false,
    liveModelSwitch: false,
    liveEffortSwitch: false,
    livePermissionModeSwitch: false,
    permissionGranularity: 'callback',
    usage: false,
    profiles: false,
    sandbox: false,
    oneshot: false,
    permissionModes: ['default']
  }
  // Absent ⇒ host sends text only.
  assert.equal(base.mcpImageResults, undefined)
  const withImages: CapabilityMatrix = { ...base, mcpImageResults: true }
  assert.equal(withImages.mcpImageResults, true)
})

test('CapabilityMatrix.authoritativeIdle is optional and defaults to absent', () => {
  const base: CapabilityMatrix = {
    partialMessages: false,
    hooks: { PreToolUse: false, PostToolUse: false },
    planMode: false,
    askUserQuestion: false,
    subagents: 'none',
    mcp: true,
    structuredPatch: false,
    resumeSession: false,
    liveModelSwitch: false,
    liveEffortSwitch: false,
    livePermissionModeSwitch: false,
    permissionGranularity: 'callback',
    usage: false,
    profiles: false,
    sandbox: false,
    oneshot: false,
    permissionModes: ['default']
  }
  // Absent ⇒ host counts prompts against `turn_result`.
  assert.equal(base.authoritativeIdle, undefined)
  const authoritative: CapabilityMatrix = { ...base, authoritativeIdle: true }
  assert.equal(authoritative.authoritativeIdle, true)
  const counted: CapabilityMatrix = { ...base, authoritativeIdle: false }
  assert.equal(counted.authoritativeIdle, false)
})

test('BackendName is an open string union', () => {
  const claudeSdk: BackendName = 'sdk'
  const claudeCli: BackendName = 'cli'
  const geminiAcp: BackendName = 'acp'
  const future: BackendName = 'whatever-comes-next'
  assert.equal([claudeSdk, claudeCli, geminiAcp, future].length, 4)
})

test('ProcessSpawner / ProcessHandle / SpawnArgs typecheck', () => {
  const fake: ProcessSpawner = (_args: SpawnArgs): ProcessHandle => {
    throw new Error('not invoked')
  }
  assert.equal(typeof fake, 'function')
})

test('AgentBackend / Session / forkSession / listSessions interfaces present', () => {
  const backend = null as unknown as AgentBackend
  const session = null as unknown as AgentSession
  const fork = null as unknown as AgentForkSessionOptions
  const list = null as unknown as AgentListSessionsOptions
  const settings = null as unknown as AgentSettingsResponse
  const systemPrompt = null as unknown as AgentSystemPrompt
  const mode = null as unknown as AgentPermissionMode
  const desc = null as unknown as BackendDescriptor
  const knowledge = null as unknown as KnowledgeContext
  const policies = null as unknown as ProviderPolicies
  const tool = null as unknown as ToolDescriptor
  const detect = null as unknown as ProviderDetectResult
  const support = null as unknown as SlashCommandSupport
  const env = null as unknown as ParsedSlashEnvelope
  assert.equal(backend, null)
  assert.equal(session, null)
  assert.equal(fork, null)
  assert.equal(list, null)
  assert.equal(settings, null)
  assert.equal(systemPrompt, null)
  assert.equal(mode, null)
  assert.equal(desc, null)
  assert.equal(knowledge, null)
  assert.equal(policies, null)
  assert.equal(tool, null)
  assert.equal(detect, null)
  assert.equal(support, null)
  assert.equal(env, null)
})

test('barrel exports a stable, documented set of names', () => {
  // Smoke: the barrel's enumerable runtime exports include every value
  // mentioned in the README. Removing one would break consumers.
  const exportedRuntime = Object.keys(sdk).sort()
  assert.ok(exportedRuntime.includes('localSpawner'), 'localSpawner missing')
})

test('UsageMetric discriminates by kind', () => {
  const tw: TimeWindowMetric = {
    kind: 'time_window',
    id: 'five_hour',
    label: '5-hour usage',
    utilization: 0.42,
    resetsAt: '2026-05-03T18:00:00Z',
    windowSeconds: 18000
  }
  const twWithCount: TimeWindowMetric = {
    kind: 'time_window',
    id: 'daily',
    label: 'Daily quota',
    utilization: 0.24,
    used: 12,
    limit: 50,
    unit: 'requests',
    resetsAt: '2026-05-04T00:00:00Z',
    windowSeconds: 86400
  }
  const tu: TokenUtilizationMetric = {
    kind: 'token_utilization',
    id: 'context',
    label: 'Context',
    used: 23456,
    max: 200000
  }
  const ms: MonthlySpendMetric = {
    kind: 'monthly_spend',
    id: 'may-2026',
    label: 'May 2026',
    spentUsd: 12.34,
    cycleStart: '2026-05-01T00:00:00Z',
    cycleEnd: '2026-05-31T23:59:59Z'
  }
  const all: UsageMetric[] = [tw, twWithCount, tu, ms]
  // Narrow on `kind` to verify the union shape.
  for (const m of all) {
    if (m.kind === 'time_window') assert.equal(typeof m.utilization, 'number')
    else if (m.kind === 'token_utilization') assert.equal(typeof m.used, 'number')
    else assert.equal(typeof m.spentUsd, 'number')
  }
})

test('UsageSnapshot allows empty metrics + verbatim raw passthrough', () => {
  const empty: UsageSnapshot = {
    metrics: [],
    observedAt: '2026-05-03T12:00:00Z'
  }
  const withRaw: UsageSnapshot = {
    metrics: [],
    observedAt: '2026-05-03T12:00:00Z',
    raw: { upstream: 'verbatim payload here' }
  }
  assert.equal(empty.metrics.length, 0)
  assert.deepEqual(withRaw.raw, { upstream: 'verbatim payload here' })
})

test('UsageConnectResult discriminates ready / choose / error / cancelled', () => {
  const ready: UsageConnectResult = { kind: 'ready', identity: 'mm@ottimis.com' }
  const choose: UsageConnectResult = {
    kind: 'choose',
    options: [{ id: 'org-a', label: 'Acme' }, { id: 'org-b', label: 'Beta' }]
  }
  const err: UsageConnectResult = { kind: 'error', error: 'cookie missing' }
  const cancel: UsageConnectResult = { kind: 'cancelled' }
  const opt: UsageConnectOption = { id: 'opt', label: 'Opt' }
  const ctx: UsageConnectContext = { parentWindow: undefined }
  assert.deepEqual([ready.kind, choose.kind, err.kind, cancel.kind], [
    'ready', 'choose', 'error', 'cancelled'
  ])
  assert.equal(opt.label, 'Opt')
  assert.equal(ctx.parentWindow, undefined)
})

test('UsageStatus carries identity + authMode hints', () => {
  const status: UsageStatus = {
    connected: true,
    identity: 'mm@ottimis.com',
    authMode: 'subscription'
  }
  const future: UsageStatus = {
    connected: true,
    authMode: 'whatever-future-mode'
  }
  assert.equal(status.authMode, 'subscription')
  assert.equal(future.authMode, 'whatever-future-mode')
})

test('UsageApi accepts a minimal pure-format-only implementation', () => {
  const api: UsageApi = {
    status: async () => ({ connected: false }),
    connect: async () => ({ kind: 'cancelled' as const }),
    disconnect: async () => {},
    fetch: async () => ({ metrics: [], observedAt: new Date().toISOString() }),
    formatSessionMetrics: (raw: AgentContextUsage): UsageMetric[] => {
      const total = typeof raw.totalTokens === 'number' ? raw.totalTokens : 0
      const max = typeof raw.maxTokens === 'number' ? raw.maxTokens : undefined
      return [{ kind: 'token_utilization', id: 'context', label: 'Context', used: total, max }]
    }
  }
  // Compile-time only — calling status() would just return the dummy.
  assert.equal(typeof api.status, 'function')
  assert.equal(typeof api.formatSessionMetrics, 'function')
})

test('CapabilityMatrix declares the new usage flag', () => {
  const off: CapabilityMatrix = {
    partialMessages: false,
    hooks: { PreToolUse: false, PostToolUse: false },
    planMode: false,
    askUserQuestion: false,
    subagents: 'none',
    mcp: false,
    structuredPatch: false,
    resumeSession: false,
    liveModelSwitch: false,
    liveEffortSwitch: false,
    livePermissionModeSwitch: false,
    permissionGranularity: 'callback',
    usage: false
  }
  assert.equal(off.usage, false)
})

test('JackProvider.usage is optional', () => {
  const noUsage: JackProvider = {
    id: 'no-usage',
    label: 'NoUsage',
    detect: async () => ({ installed: true }),
    backends: [],
    defaultBackendId: 'sdk',
    capabilities: {} as CapabilityMatrix,
    modelDefaults: { oneShot: 'cheap-model' },
    toolCatalog: [],
    parseToolName: (rawName) => ({ kind: 'native', toolName: rawName }),
    applyKnowledgeContext: () => {},
    readSessionTranscript: async () => []
    // no `usage` field — host hides chip Connect affordance
  }
  assert.equal(noUsage.usage, undefined)
})

test('JackProvider.canonicalModelId is optional and folds same-model ids', () => {
  const withCanon: JackProvider = {
    id: 'canon',
    label: 'Canon',
    detect: async () => ({ installed: true }),
    backends: [],
    defaultBackendId: 'sdk',
    capabilities: {} as CapabilityMatrix,
    modelDefaults: { oneShot: 'cheap-model' },
    toolCatalog: [],
    parseToolName: (rawName) => ({ kind: 'native', toolName: rawName }),
    applyKnowledgeContext: () => {},
    readSessionTranscript: async () => [],
    // Strips the context-window decoration so `foo[1m]` and `foo` compare
    // equal for switch detection, while preserving genuine family differences.
    canonicalModelId: (modelId) => modelId.replace(/\[1m\]$/i, '')
  }
  assert.equal(withCanon.canonicalModelId?.('claude-opus-4-8[1m]'), 'claude-opus-4-8')
  assert.equal(withCanon.canonicalModelId?.('claude-opus-4-8'), 'claude-opus-4-8')
  assert.notEqual(
    withCanon.canonicalModelId?.('claude-fable-5'),
    withCanon.canonicalModelId?.('claude-opus-4-8')
  )

  const noCanon: JackProvider = { ...withCanon, id: 'no-canon' }
  delete (noCanon as { canonicalModelId?: unknown }).canonicalModelId
  assert.equal(noCanon.canonicalModelId, undefined)
})

test('JackProvider.sessionTranscriptState is optional and tri-state', async () => {
  // The tri-state is a closed union — asserting the three legal members and
  // that the conservative `'unknown'` is representable is the whole contract.
  const states: SessionTranscriptState[] = ['present', 'missing', 'unknown']
  assert.deepEqual(states, ['present', 'missing', 'unknown'])

  const withState: JackProvider = {
    id: 'transcript-state',
    label: 'TranscriptState',
    detect: async () => ({ installed: true }),
    backends: [],
    defaultBackendId: 'sdk',
    capabilities: {} as CapabilityMatrix,
    modelDefaults: { oneShot: 'cheap-model' },
    toolCatalog: [],
    parseToolName: (rawName) => ({ kind: 'native', toolName: rawName }),
    applyKnowledgeContext: () => {},
    readSessionTranscript: async () => [],
    // A provider that cannot honor a supplied configDir MUST fall back to
    // 'unknown' rather than probe the wrong root and risk a false 'missing'.
    sessionTranscriptState: async (opts: SessionTranscriptStateOptions) =>
      opts.configDir ? 'unknown' : 'present'
  }
  assert.equal(
    await withState.sessionTranscriptState?.({ providerSessionId: 's1' }),
    'present'
  )
  assert.equal(
    await withState.sessionTranscriptState?.({
      providerSessionId: 's1',
      configDir: '/some/pinned/root'
    }),
    'unknown'
  )

  // Presence-based gating: omitting the method means the host treats the
  // provider as all-'unknown' and never sweeps its sessions.
  const noState: JackProvider = { ...withState, id: 'no-transcript-state' }
  delete (noState as { sessionTranscriptState?: unknown }).sessionTranscriptState
  assert.equal(noState.sessionTranscriptState, undefined)
})

test('HostServices.fileCache is optional and cache semantics typecheck', () => {
  const kv = null as unknown as HostServices['kv']
  const auth = null as unknown as HostServices['auth']

  // Older hosts don't expose it — providers guard and compute directly.
  const legacy: HostServices = { kv, auth }
  assert.equal(legacy.fileCache, undefined)

  const store = new Map<string, { version: string; value: HostJsonValue }>()
  const fileCache: HostFileDerivedCache = {
    async getOrCompute(filePath, version, compute) {
      const hit = store.get(filePath)
      // Invalidation key is (mtime, size, version); the fake only models
      // `version` since it has no disk behind it.
      if (hit && hit.version === version) return hit.value as never
      const value = await compute()
      store.set(filePath, { version, value })
      return value
    },
    async prune(root, livePaths) {
      const live = new Set(livePaths)
      for (const key of [...store.keys()]) {
        if (key.startsWith(root) && !live.has(key)) store.delete(key)
      }
    }
  }
  const modern: HostServices = { kv, auth, fileCache }

  type Derived = { title: string; cwd: string }
  let computes = 0
  const compute = async (): Promise<Derived | null> => {
    computes += 1
    return { title: 'one', cwd: '/w' }
  }

  return (async () => {
    const first = await modern.fileCache?.getOrCompute('/t/a.jsonl', '1', compute)
    const second = await modern.fileCache?.getOrCompute('/t/a.jsonl', '1', compute)
    assert.deepEqual(second, first)
    assert.equal(computes, 1)

    // A bumped parser version invalidates rows written by the old parser.
    await modern.fileCache?.getOrCompute('/t/a.jsonl', '2', compute)
    assert.equal(computes, 2)

    // `null` is a cached value ("not a session"), not a miss.
    const notASession = await modern.fileCache?.getOrCompute(
      '/t/b.jsonl',
      '1',
      async () => null
    )
    assert.equal(notASession, null)

    await modern.fileCache?.prune('/t', ['/t/a.jsonl'])
    assert.equal(store.has('/t/b.jsonl'), false)
    assert.equal(store.has('/t/a.jsonl'), true)
  })()
})

test('AgentQueryOptions: elicitation, permission prompts, suggestions, ultracode are optional', () => {
  const legacy: AgentQueryOptions = { cwd: '/w' }
  assert.equal(legacy.onElicitation, undefined)
  assert.equal(legacy.permissionPrompts, undefined)

  const form: NormalizedElicitationRequest = {
    serverName: 'github',
    message: 'Pick a repo',
    mode: 'form',
    requestedSchema: { type: 'object', properties: { repo: { type: 'string' } } },
    raw: {}
  }
  const login: NormalizedElicitationRequest = {
    serverName: 'linear',
    message: 'Sign in',
    mode: 'url',
    url: 'https://example.com/oauth',
    elicitationId: 'e1',
    raw: {}
  }
  const unattended: AgentPermissionPrompts = 'none'
  const opts: AgentQueryOptions = {
    permissionPrompts: unattended,
    promptSuggestions: true,
    ultracode: true,
    onElicitation: async (req): Promise<NormalizedElicitationResult> =>
      req.mode === 'form'
        ? { action: 'accept', content: { repo: 'ottimis/jack' } }
        : { action: 'decline' }
  }
  return (async () => {
    assert.deepEqual(await opts.onElicitation?.(form), {
      action: 'accept',
      content: { repo: 'ottimis/jack' }
    })
    assert.deepEqual(await opts.onElicitation?.(login), { action: 'decline' })
  })()
})

test('AgentSession: sendNow / ultracode / directories / MCP control / commands / task output are presence-based', () => {
  type Required = Pick<
    AgentSession,
    | 'interrupt'
    | 'close'
    | 'getContextUsage'
    | 'stopTask'
    | 'setPermissionMode'
    | 'setModel'
    | 'setEffortLevel'
    | 'getSettings'
  >
  const base = null as unknown as Required & AsyncIterable<never>
  // An older backend without any of the new methods still satisfies the interface.
  const legacy: AgentSession = base
  assert.equal(legacy, null)

  const calls: string[] = []
  let listener: ((commands: SlashCommandDef[]) => void) | undefined
  const modern: Pick<
    AgentSession,
    | 'sendNow'
    | 'setUltracode'
    | 'addDirectory'
    | 'reconnectMcpServer'
    | 'toggleMcpServer'
    | 'subscribeCommands'
    | 'getTaskOutput'
  > = {
    sendNow: async (p) => void calls.push(`now:${p}`),
    setUltracode: async (on) => void calls.push(`ultra:${on}`),
    addDirectory: async (d) => void calls.push(`dir:${d}`),
    reconnectMcpServer: async (n) => void calls.push(`reconnect:${n}`),
    toggleMcpServer: async (n, on) => void calls.push(`toggle:${n}:${on}`),
    subscribeCommands: (cb) => {
      listener = cb
      cb([{ name: 'review', description: 'Review', scope: 'wire' }])
      return () => {
        listener = undefined
      }
    },
    getTaskOutput: async (id) => {
      if (id === 'agent-1') throw new Error('not a command task')
      return { output: 'tail\n', totalBytes: 9000, truncated: true }
    }
  }
  return (async () => {
    await modern.sendNow?.('stop and do X')
    await modern.setUltracode?.(true)
    await modern.addDirectory?.('/repo/other')
    await modern.reconnectMcpServer?.('github')
    await modern.toggleMcpServer?.('github', false)
    assert.deepEqual(calls, [
      'now:stop and do X',
      'ultra:true',
      'dir:/repo/other',
      'reconnect:github',
      'toggle:github:false'
    ])
    const seen: SlashCommandDef[][] = []
    const off = modern.subscribeCommands?.((c) => seen.push(c))
    assert.equal(seen.length, 1)
    assert.equal(seen[0]?.[0]?.scope, 'wire')
    off?.()
    assert.equal(listener, undefined)
    const out: AgentTaskOutput | undefined = await modern.getTaskOutput?.('bash-1')
    assert.deepEqual(out, { output: 'tail\n', totalBytes: 9000, truncated: true })
    await assert.rejects(() => modern.getTaskOutput?.('agent-1') ?? Promise.resolve())
  })()
})

test('CapabilityMatrix.sendNow / promptSuggestions / compactCommand / sessionDelegation and ProviderModelOption.supportsUltracode are optional', () => {
  const base: CapabilityMatrix = {
    partialMessages: false,
    hooks: { PreToolUse: false, PostToolUse: false },
    planMode: false,
    askUserQuestion: false,
    subagents: 'none',
    mcp: true,
    structuredPatch: false,
    resumeSession: false,
    liveModelSwitch: false,
    liveEffortSwitch: false,
    livePermissionModeSwitch: false,
    permissionGranularity: 'callback',
    usage: false,
    profiles: false,
    sandbox: false,
    oneshot: false,
    permissionModes: ['default']
  }
  assert.equal(base.sendNow, undefined)
  assert.equal(base.promptSuggestions, undefined)
  const modern: CapabilityMatrix = { ...base, sendNow: true, promptSuggestions: true }
  assert.equal(modern.sendNow, true)
  assert.equal(base.compactCommand, undefined)
  const compacting: CapabilityMatrix = { ...base, compactCommand: '/compact' }
  assert.equal(compacting.compactCommand, '/compact')
  assert.equal(base.sessionDelegation, undefined)
  const delegable: CapabilityMatrix = { ...base, sessionDelegation: true }
  assert.equal(delegable.sessionDelegation, true)

  const plain: ProviderModelOption = { value: 'sonnet', label: 'Sonnet' }
  assert.equal(plain.supportsUltracode, undefined)
  const ultra: ProviderModelOption = { value: 'opus', label: 'Opus', supportsUltracode: true }
  assert.equal(ultra.supportsUltracode, true)
})
