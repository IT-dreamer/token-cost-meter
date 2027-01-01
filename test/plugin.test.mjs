// Run: node --test test/
// Loads desktop/plugin.js with the host SDK and React stubbed out, then
// exercises the pure accounting internals exported as `__test`.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const src = readFileSync(new URL('../desktop/plugin.js', import.meta.url), 'utf8')
const stub = `
const atom = v => { let s = v; return { get: () => s, set: n => { s = n }, listen: () => () => {} } }
const noop = () => null
const Badge = noop, Button = noop, Codicon = noop, SegmentedControl = noop, Tip = noop
const cn = (...a) => a.filter(Boolean).join(' ')
const host = { state: { focusedSessionId: atom(null), focusedStoredSessionId: atom(null), focusedSessionOwner: atom(null), focusedUsage: atom(null), model: atom(''), profile: atom(''), focusedSessionProfile: atom('') }, notify() {}, navigate(p) { globalThis.__nav.push(p); globalThis.window.location.hash = '#' + p }, request: async () => null }
const queryClient = { fetchQuery: async q => q.queryFn(), getQueryData: () => null }
const usePluginI18n = () => key => key, useValue = value => value.get()
const useQuery = query => ({ data: (globalThis.__queryData || {})[JSON.stringify(query?.queryKey)], isError: false, isLoading: false })
const jsx = (type, props) => ({ type, props }), jsxs = jsx
`
const body = src
  .replace(/import \{[^}]*\} from '@hermes\/plugin-sdk'\n/, stub)
  .replace(/import \{ jsx, jsxs \} from 'react\/jsx-runtime'\n/, '')
globalThis.__nav = []
globalThis.window = { location: { hash: '' }, addEventListener() {}, removeEventListener() {} }
const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'tcm-'))
const file = join(dir, 'plugin.mjs')
writeFileSync(file, `${body}\nexport { LedgerPage, writeClipboard, useLive, host }; export const setOsApi = value => { osApi = value }\n`)
const { default: plugin, __test: T, LedgerPage, writeClipboard, useLive, host, setOsApi } = await import(pathToFileURL(file).href)

test('persisted usage replaces observed counters and rejects a different profile or session', () => {
  const observed = { input: 100 }
  const response = { version: 1, profile: 'dev', sessionId: 'chat', rows: [
    { model: 'main', provider: 'vendor', input: 100, output: 5, cacheRead: 10, cacheWrite: 1, calls: 2, recordedCost: 0, unpricedTokens: 116 },
    { model: 'worker', provider: 'vendor', input: 30, output: 3, cacheRead: 4, cacheWrite: 2, calls: 1, recordedCost: 0.02, unpricedTokens: 0 }
  ] }
  const select = (payload, profile = 'dev', sessionId = 'chat') =>
    T.persistedBucket?.(payload, profile, sessionId) || observed
  assert.equal(select(response).input, 130)
  assert.equal(select(response).cacheRead, 14)
  assert.equal(select(response).calls, 3)
  assert.equal(select(response).cost, 0.02)
  assert.equal(select(response).unpricedTokens, 116)
  assert.equal(select(response, 'other'), observed)
  assert.equal(select(response, 'dev', 'another'), observed)
  assert.equal(select({ ...response, rows: [] }), observed)
  assert.equal(select({ ...response, sessionId: null, rows: [] }, 'dev', null).input, 0)
  assert.equal(select({ ...response, rows: [{ ...response.rows[0], input: -1 }] }), observed)
})

test('clipboard writes through the SDK and never falls back to a private bridge', async () => {
  const writes = []
  const privateWrites = []
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: text => privateWrites.push(text) } }
  })
  window.hermesDesktop = { writeClipboard: text => privateWrites.push(text) }
  try {
    setOsApi({ writeClipboard: async text => { writes.push(text); return true } })
    assert.equal(await writeClipboard('ledger JSON'), true)
    assert.deepEqual(writes, ['ledger JSON'])
    setOsApi({ writeClipboard: async () => false })
    assert.equal(await writeClipboard('unavailable'), false)
    setOsApi({ writeClipboard: async () => { throw new Error('unavailable') } })
    assert.equal(await writeClipboard('denied'), false)
    setOsApi(null)
    assert.equal(await writeClipboard('missing'), false)
    assert.deepEqual(privateWrites, [])
  } finally {
    delete window.hermesDesktop
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
    else delete globalThis.navigator
    setOsApi(null)
  }
})

test('Escape closes the ledger only when the ledger owns the event', async () => {
  const { onKeyDown } = LedgerPage().props
  assert.equal(typeof onKeyDown, 'function')
  const button = { tagName: 'BUTTON' }
  const input = { tagName: 'INPUT' }
  const textbox = { tagName: 'DIV', isContentEditable: true }
  const outside = { tagName: 'BUTTON' }
  const currentTarget = { isConnected: true, contains: el => [button, input, textbox].includes(el) }
  window.location.hash = '#/previous'
  T.openLedger()
  const start = globalThis.__nav.length
  const key = (target, options) => {
    const nativeEvent = { defaultPrevented: false }
    onKeyDown({ key: 'Escape', target, currentTarget, nativeEvent, ...options })
    return nativeEvent
  }
  const flush = () => new Promise(resolve => setTimeout(resolve, 0))
  key(outside)
  key(input)
  key(textbox)
  key(button, { defaultPrevented: true })
  key(button, { key: 'Enter' })
  const hostDialogEscape = key(button)
  hostDialogEscape.defaultPrevented = true
  await flush()
  assert.equal(globalThis.__nav.length, start)
  key(button)
  currentTarget.isConnected = false
  await flush()
  assert.equal(globalThis.__nav.length, start)
  currentTarget.isConnected = true
  key(button)
  await flush()
  assert.deepEqual(globalThis.__nav.slice(start), ['/previous'])
})

const NOW = new Date(2026, 9, 21, 12).getTime()
const copilotPayload = rates => ({
  model: 'claude-opus-5',
  provider: 'github-copilot',
  providers: [
    { slug: 'nous', pricing: { 'claude-opus-5': { input: '$9', output: '$9', cache: '$9' } } },
    { slug: 'github-copilot', pricing: rates ? { 'claude-opus-5': rates } : {} }
  ]
})

function frame(type, seq, payload, generation = seq) {
  return { type, seq, payload, session_id: 's', replay_epoch: 'wire-1', authority_epoch: 1, execution_generation: generation }
}

function rawFrame(seq, model, provider, { input = 100, output = 10, read = 50, write = 0, calls = 1, generation = seq } = {}) {
  return frame('session.usage', seq, {
    model, provider, input_tokens: input, output_tokens: output, cache_read_tokens: read, cache_write_tokens: write, api_calls: calls,
    usage: { model, input, output, prompt: input + read + write, calls, cache_hit_pct: 80 }
  }, generation)
}

const switchTo = (seq, model, provider, lazy = true) => frame('session.info', seq, { model, provider, lazy })
const liveLedger = (led, event, payload = null) => T.applyUsageEvent(led, event, { now: NOW, storedId: 'chat', payload })
const fromZero = (model, provider) => liveLedger(T.emptyLedger(), switchTo(0, model, provider))

test('a first reading only baselines; profile fallback and late storedId do not restart the stream', () => {
  const step = (led, event, profile, storedId) => T.applyUsageEvent(led, event, { now: NOW, profile, storedId })
  let led = step(T.emptyLedger(), rawFrame(1, 'A', 'openai', { input: 4000 }), 'fallback')
  assert.deepEqual(led.days, {})
  led = step(led, { ...rawFrame(2, 'A', 'openai', { input: 4200, calls: 2 }), profile: 'owner' }, 'owner', 'chat')
  led = step(led, rawFrame(3, 'A', 'openai', { input: 4250, calls: 3 }), 'fallback', 'chat')
  assert.deepEqual(T.summarize(led, () => true, null).rows.map(r => [r.profile, r.input, r.calls]), [['owner', 250, 2]])
  assert.equal(led.sessions.chat.input, 250)
  assert.equal(led.sessions.chat.coverageIncomplete, true)
})

test('a replayed lazy snapshot cannot arm full first-frame accounting', () => {
  let led = liveLedger(T.emptyLedger(), { ...switchTo(1, 'A', 'openai'), replayed: true })
  led = liveLedger(led, rawFrame(2, 'A', 'openai', { input: 1000 }))
  led = liveLedger(led, rawFrame(3, 'A', 'openai', { input: 1020, calls: 2 }))
  assert.equal(led.sessions.chat.input, 20)
})

test('an observed raw zero baseline counts the next delta without a coverage warning', () => {
  let led = liveLedger(T.emptyLedger(), rawFrame(1, 'A', 'openai', { input: 0, output: 0, read: 0, calls: 0 }))
  led = liveLedger(led, rawFrame(2, 'A', 'openai', { input: 20, output: 2 }))
  assert.equal(led.sessions.chat.input, 20)
  assert.notEqual(led.sessions.chat.coverageIncomplete, true)
})

test('upgrade leaves ambiguous profile-keyed checkpoints and historic charges untouched', () => {
  let led = liveLedger(fromZero('A', 'openai'), rawFrame(1, 'A', 'openai', { input: 1000 }))
  led = { ...led, snapshots: { '["stream","dev","s"]': Object.values(led.snapshots)[0] } }
  const historic = led.days
  const step = (l, seq, input) => T.applyUsageEvent(l, rawFrame(seq, 'A', 'openai', { input }), { profile: 'dev', now: NOW })
  led = step(led, 2, 1100)
  assert.equal(led.days, historic)
  led = step(led, 3, 1125)
  assert.equal(T.summarize(led, () => true, null).rows.reduce((sum, row) => sum + row.input, 0), 1025)
})

test('same-epoch canonical reset resumes below the old high-water mark', () => {
  const exact = (seq, generation, input, output, calls) => ({
    ...rawFrame(seq, 'A', 'openai', { generation, input, output, calls, read: 0 }), admission_id: `admission-${generation}`
  })
  let led = liveLedger(T.emptyLedger(), switchTo(0, 'A', 'openai'))
  const initial = exact(1, 1, 1000, 100, 100)
  led = liveLedger(led, initial)
  led = liveLedger(led, frame('message.complete', 2, { usage: { ...initial.payload.usage, cache_read: 0, cache_write: 0 } }, 1))
  const idle = rawFrame(3, 'A', 'openai', { input: 1100, output: 100, calls: 101, read: 0 })
  delete idle.execution_generation
  delete idle.authority_epoch
  led = liveLedger(led, idle)
  led = liveLedger(led, exact(4, 2, 10, 1, 1))
  assert.equal(led.sessions.chat.input, 1100)
  assert.equal(led.sessions.chat.coverageIncomplete, true)
  assert.equal(liveLedger(led, exact(5, 1, 1110, 110, 102)), led)
  for (let i = 2; i <= 60; i++) led = liveLedger(led, exact(i + 3, 2, i * 10, i, i))
  assert.deepEqual([led.sessions.chat.input, led.sessions.chat.output, led.sessions.chat.calls], [1690, 159, 160])
})

test('replayed or projected regressions cannot establish a reset baseline', () => {
  let led = liveLedger(T.emptyLedger(), switchTo(0, 'A', 'openai'))
  const initial = { ...rawFrame(1, 'A', 'openai', { input: 1000, calls: 10 }), admission_id: 'before' }
  const low = { ...rawFrame(2, 'A', 'openai', { input: 100, calls: 1 }), admission_id: 'after' }
  led = liveLedger(led, initial)
  led = liveLedger(led, { ...low, replayed: true })
  led = liveLedger(led, { ...low, seq: 3, type: 'message.complete' })
  led = liveLedger(led, { ...initial, seq: 4, execution_generation: 2, admission_id: 'after', payload: rawFrame(4, 'A', 'openai', { input: 1010, calls: 11 }).payload })
  assert.equal(led.sessions.chat.input, 1010)
})

test('equal runtime IDs on distinct connections have independent baselines', () => {
  let led = T.emptyLedger()
  for (const [connectionId, input] of [['one', 1000], ['two', 2000]]) {
    const step = (l, seq, value) => liveLedger(l, { ...rawFrame(seq, 'A', 'openai', { input: value }), connectionId })
    led = step(led, 1, input)
    led = step(led, 2, input + 10)
  }
  assert.deepEqual(Object.values(led.sessions).map(row => row.input), [10, 10])
})

test('a gap followed by a projected or replayed rollback does not rebill the old range', () => {
  const raw = (seq, input, calls) => rawFrame(seq, 'A', 'openai', { input, calls })
  for (const rollback of [{ ...raw(2, 100, 1), type: 'message.complete' }, { ...raw(2, 100, 1), replayed: true }, raw(2, 100, 1)]) {
    let led = liveLedger(fromZero('A', 'openai'), raw(1, 1000, 10))
    led = liveLedger(led, { type: 'session.replay_gap', session_id: 's', payload: { replay_epoch: 'wire-1' } })
    led = liveLedger(led, rollback)
    led = liveLedger(led, raw(3, 1010, 11))
    led = liveLedger(led, raw(4, 1020, 12))
    assert.deepEqual([led.sessions.chat.input, led.sessions.chat.calls], [1010, 11])
  }
})

test('registered intake and meter use the focused connection, not a namesake runtime on another gateway', async () => {
  const events = new Map(), storage = new Map(), disposers = []
  const state = host.state
  state.focusedSessionId.set('s')
  state.focusedStoredSessionId.set('chat-a')
  state.focusedSessionOwner.set({ connectionId: 'local', profile: 'dev' })
  state.focusedSessionProfile.set('dev')
  state.model.set('stale')
  try {
    plugin.register({ storage: { get: (k, fallback) => storage.get(k) ?? fallback, set: (k, v) => storage.set(k, v) },
      onDispose: fn => disposers.push(fn), onEvent: (type, fn) => events.set(type, fn), i18n: { register() {} }, register() {} })
    const info = switchTo(1, 'new-route', 'custom:x')
    await events.get('session.info')({ ...info, connectionId: 'local', profile: 'dev', payload: { ...info.payload, stored_session_id: 'chat-a' } })
    assert.deepEqual([useLive().model, useLive().provider], ['new-route', 'custom:x'])
    await events.get('session.usage')({ ...rawFrame(2, 'new-route', 'custom:x'), connectionId: 'local', profile: 'dev' })
    for (const [seq, input] of [[1, 1010], [2, 1020]]) {
      await events.get('session.usage')({ ...rawFrame(seq, 'remote-model', 'openai', { input }), connectionId: 'remote', profile: 'ops' })
    }
    let ledger = storage.get('ledger.v2')
    assert.deepEqual(Object.values(ledger.sessions).map(row => row.input), [100])
    assert.equal(T.summarize(ledger, () => true, null).rows.find(r => r.profile === 'ops').input, 10)
    // Focus IDs can momentarily describe different chats.
    state.focusedStoredSessionId.set('chat-b')
    await events.get('session.usage')({ ...rawFrame(3, 'new-route', 'custom:x', { input: 110 }), connectionId: 'local', profile: 'dev' })
    state.focusedStoredSessionId.set('chat-a')
    state.focusedSessionOwner.set({ connectionId: 'remote', profile: 'ops' })
    state.focusedUsage.set({ model: 'remote-model', input: 1020, calls: 1 })
    await events.get('session.info')({ ...frame('session.info', 3, { stored_session_id: 'chat-a' }), connectionId: 'remote', profile: 'ops' })
    assert.equal(useLive().bucket.coverageIncomplete, true)
    assert.equal(useLive().bucket.input, 0)
    await events.get('session.usage')({ ...rawFrame(4, 'remote-model', 'openai', { input: 1050 }), connectionId: 'remote', profile: 'ops' })
    ledger = storage.get('ledger.v2')
    assert.deepEqual(Object.values(ledger.sessions).map(row => row.input), [110, 30])
    assert.equal(useLive().bucket.input, 30)
  } finally {
    for (const dispose of disposers) dispose()
    for (const [key, value] of Object.entries({ focusedSessionId: null, focusedStoredSessionId: null, focusedSessionOwner: null, focusedSessionProfile: '', focusedUsage: null, model: '' })) state[key].set(value)
  }
})

test('changing a route hint cannot make a lower projection rebill old usage', () => {
  for (const gap of [false, true]) {
    let led = liveLedger(fromZero('A', 'custom:old'), rawFrame(1, 'A', 'custom', { input: 1000, calls: 10 }))
    if (gap) led = liveLedger(led, { type: 'session.replay_gap', session_id: 's' })
    led = liveLedger(led, switchTo(2, 'A', 'custom:new', false))
    led = liveLedger(led, frame('message.complete', 3, { usage: { model: 'A', input: 100, output: 10, calls: 1 } }))
    led = liveLedger(led, rawFrame(4, 'A', 'custom', { input: 1010, calls: 11 }))
    led = liveLedger(led, rawFrame(5, 'A', 'custom', { input: 1020, calls: 12 }))
    assert.deepEqual([led.sessions.chat.input, led.sessions.chat.calls], [1010, 11])
  }
})

test('metadata-only session info preserves a same-authority lazy boundary after a gap', () => {
  let led = liveLedger(fromZero('A', 'openai'), rawFrame(1, 'A', 'openai', { input: 1000, calls: 10 }))
  led = liveLedger(led, { type: 'session.replay_gap', session_id: 's' })
  led = liveLedger(led, switchTo(2, 'B', 'openai'))
  led = liveLedger(led, frame('session.info', 3, { stored_session_id: 'chat' }))
  led = liveLedger(led, rawFrame(4, 'B', 'openai', { input: 10, calls: 1 }))
  led = liveLedger(led, rawFrame(5, 'B', 'openai', { input: 20, calls: 2 }))
  assert.equal(led.sessions.chat.input, 1020)
})

test('a metadata-only frame in a new replay epoch cannot pin the old high-water mark', () => {
  let led = liveLedger(fromZero('A', 'openai'), rawFrame(1, 'A', 'openai', { input: 1000, calls: 10 }))
  led = liveLedger(led, { ...frame('session.info', 1, { stored_session_id: 'chat' }, 1), replay_epoch: 'wire-2' })
  led = liveLedger(led, { ...rawFrame(2, 'A', 'openai', { input: 10, calls: 1 }), replay_epoch: 'wire-2' })
  led = liveLedger(led, { ...rawFrame(3, 'A', 'openai', { input: 20, calls: 2 }), replay_epoch: 'wire-2' })
  assert.equal(led.sessions.chat.input, 1010)
})

test('a gap and an unstamped or projected tick cannot erase authentic reset evidence', () => {
  const exact = (seq, gen, input, calls) => ({ ...rawFrame(seq, 'A', 'openai', { generation: gen, input, calls }), admission_id: `turn-${gen}` })
  for (const type of ['session.usage', 'message.complete']) {
    let led = liveLedger(fromZero('A', 'openai'), exact(1, 1, 1000, 10))
    led = liveLedger(led, { type: 'session.replay_gap', session_id: 's' })
    led = liveLedger(led, { ...rawFrame(2, 'A', 'openai', { generation: 1, input: 1000, calls: 10 }), type })
    led = liveLedger(led, exact(3, 2, 10, 1))
    led = liveLedger(led, exact(4, 2, 20, 2))
    assert.deepEqual([led.sessions.chat.input, led.sessions.chat.calls], [1010, 11])
  }
})

test('A → B → A → C → B → D: each run is counted once; delayed frames cannot change price or route', () => {
  const suppliers = ['vendor-a', 'vendor-b', 'other-a', 'vendor-c', 'vendor-b', 'vendor-d']
  const models = ['A', 'B', 'A', 'C', 'B', 'D']
  const quotes = [1, 2, 3, 4, 2, 5]
  let led = T.emptyLedger()
  for (const [i, model] of models.entries()) {
    const seq = i * 4 + 1
    const provider = suppliers[i]
    const rate = `$${quotes[i]}`
    // The currently selected catalog provider is deliberately different.
    const catalog = { provider: 'vendor-d', providers: [{ slug: provider, pricing: { [model]: { input: rate, output: rate, cache: rate } } }] }
    const info = switchTo(seq, model, provider)
    info.payload.usage = { model, input: 999_999 }
    const usage = rawFrame(seq + 1, model, provider)
    led = liveLedger(led, info, catalog)
    led = liveLedger(led, usage, catalog)
    led = liveLedger(led, frame('message.complete', seq + 2, { usage: usage.payload.usage }), catalog)
    assert.equal(liveLedger(led, usage, catalog), led)
  }
  const late = rawFrame(100, 'A', 'vendor-a', { generation: 2, input: 9999 })
  assert.equal(liveLedger(led, late), led)
  assert.equal(liveLedger(led, switchTo(5, 'B', 'vendor-b')), led)
  const b = led.sessions.chat
  assert.deepEqual([b.input, b.output, b.cacheRead, b.calls, b.model], [600, 60, 300, 6, 'D'])
  const { rows, totals } = T.summarize(led, () => true, null)
  assert.deepEqual(rows.filter(r => r.model === 'A').map(r => [r.provider, r.input]).sort(), [['other-a', 100], ['vendor-a', 100]])
  assert.equal(rows.find(r => r.model === 'B').calls, 2)
  assert.equal(totals.hitPct, 300 / 900 * 100)
  assert.ok(Math.abs(b.cost - 0.00272) < 1e-10)
})

test('same model on another custom line uses the confirmed provider, not the current catalog route', () => {
  let led = liveLedger(T.emptyLedger(), switchTo(1, 'A', 'custom:first'))
  led = liveLedger(led, rawFrame(2, 'A', 'custom'))
  led = liveLedger(led, switchTo(3, 'A', 'custom:second'))
  led = liveLedger(led, rawFrame(4, 'A', 'custom'))
  assert.deepEqual(T.summarize(led, () => true, null).rows.map(r => [r.provider, r.calls]).sort(),
    [['custom:first', 1], ['custom:second', 1]])
})

test('rounding cannot make the ledger invent a reset or cache write', () => {
  const first = rawFrame(1, 'A', 'openai', { input: 1000, read: 8000, write: 1000 })
  const second = rawFrame(2, 'A', 'openai', { input: 1010, read: 8000, write: 1000, calls: 2 })
  let led = liveLedger(fromZero('A', 'openai'), first)
  led = liveLedger(led, second)
  assert.deepEqual([led.sessions.chat.input, led.sessions.chat.cacheRead, led.sessions.chat.cacheWrite], [1010, 8000, 1000])
  const projected = [first, second].map(e => ({ ...e, payload: { usage: e.payload.usage } }))
  led = projected.reduce((l, e) => liveLedger(l, e), fromZero('A', 'openai'))
  assert.equal(led.sessions.chat.input, 10_010)
  assert.equal(led.sessions.chat.cacheUnknown, 10_010)
  assert.equal(led.sessions.chat.pricedTokens, 0)
  assert.equal(T.summarize(led, () => true, null).totals.hitPct, null)
})

test('a route change without a confirmed reset establishes a baseline, not a second bill', () => {
  let led = liveLedger(fromZero('A', 'openai'), rawFrame(1, 'A', 'openai'))
  led = liveLedger(led, switchTo(2, 'B', 'anthropic', false))
  led = liveLedger(led, rawFrame(3, 'B', 'anthropic', { input: 200, calls: 2 }))
  assert.equal(led.sessions.chat.input, 100)
  assert.equal(led.sessions.chat.coverageIncomplete, true)
  led = liveLedger(led, rawFrame(4, 'B', 'anthropic', { input: 230, calls: 3 }))
  assert.equal(led.sessions.chat.input, 130)
})

test('regression on the same route without a boundary is not booked as a reset', () => {
  let led = liveLedger(fromZero('A', 'openai'), rawFrame(1, 'A', 'openai'))
  led = liveLedger(led, rawFrame(2, 'A', 'openai', { input: 50, read: 0 }))
  assert.equal(led.sessions.chat.input, 100)
  assert.equal(led.sessions.chat.coverageIncomplete, true)
  led = liveLedger(led, rawFrame(3, 'A', 'openai', { input: 110, calls: 2 }))
  assert.equal(led.sessions.chat.input, 110)
})

test('a replay gap preserves earlier charges and refuses the first ambiguous snapshot', () => {
  let led = liveLedger(fromZero('A', 'openai'), rawFrame(1, 'A', 'openai'))
  led = liveLedger(led, { type: 'session.replay_gap', session_id: 's', payload: { replay_epoch: 'wire-1', latest_seq: 5 } })
  led = liveLedger(led, rawFrame(6, 'A', 'openai', { input: 500 }))
  assert.equal(led.sessions.chat.input, 100)
  assert.equal(led.sessions.chat.coverageIncomplete, true)
})

test('a conversation priced from more than one publisher says so instead of naming one', () => {
  let led = liveLedger(fromZero('gpt-6.2-sol', 'custom:x'), rawFrame(1, 'gpt-6.2-sol', 'custom:x'),
    { providers: [{ slug: 'openai', pricing: { 'gpt-6.2-sol': { input: '$2', output: '$8', cache: '$1' } } }] })
  led = liveLedger(led, switchTo(2, 'DeepSeek-V4.1-Flash', 'custom:x'))
  led = liveLedger(led, rawFrame(3, 'DeepSeek-V4.1-Flash', 'custom:x'))
  const { rows } = T.summarize(led, () => true, null)
  const merged = { ...rows[0], officialSlugs: [...new Set(rows.flatMap(r => r.officialSlugs || []))] }
  const { totals } = T.summarize(led, () => true, null)
  assert.deepEqual(merged.officialSlugs.sort(), ['deepseek', 'openai'])
  assert.equal(totals.cacheEstimated, false)
})

test('cache hit rate survives a model switch: known split only, marked when partial', () => {
  // A: 800 read / 200 fresh. B: split unknown (projection only). A again: 900 read / 100 fresh.
  let led = liveLedger(fromZero('A', 'openai'), rawFrame(1, 'A', 'openai', { input: 200, read: 800 }))
  led = liveLedger(led, switchTo(2, 'B', 'openai'))
  led = liveLedger(led, { ...rawFrame(3, 'B', 'openai'), payload: { usage: { model: 'B', input: 400, prompt: 400, output: 10, calls: 1 } } })
  led = liveLedger(led, switchTo(4, 'A', 'openai'))
  led = liveLedger(led, rawFrame(5, 'A', 'openai', { input: 100, read: 900, calls: 2 }))
  const b = led.sessions.chat
  assert.deepEqual([b.cacheRead, b.cacheUnknown], [1700, 400])
  const { totals } = T.summarize(led, () => true, null)
  // 1700 read / (1700 + 300 known fresh) — the 400 unknown-split tokens are excluded, not counted as misses
  assert.equal(totals.hitPct, 1700 / 2000 * 100)
  assert.equal(T.hitPctOf(b), 1700 / 2000 * 100)
  assert.equal(T.hitPctOf({ ...b, cacheRead: 0, cacheUnknown: b.input }), null)
})

test('a multi-model conversation tracks each model separately for the hover breakdown', () => {
  let led = liveLedger(fromZero('A', 'openai'), rawFrame(1, 'A', 'openai'))
  led = liveLedger(led, switchTo(2, 'B', 'openai'))
  led = liveLedger(led, rawFrame(3, 'B', 'openai', { input: 300, read: 100 }))
  const b = led.sessions.chat
  assert.deepEqual(b.models, ['A', 'B'])
  assert.equal(b.byModel.A.tokens, 160)
  assert.equal(b.byModel.B.tokens, 410)
  assert.equal(b.byModel.A.cost + b.byModel.B.cost, b.cost)
})

test('GLM and MiMo resolve to their publisher because the publisher namespace is stripped', () => {
  const g = T.resolveRates({ model: 'glm-5.3', provider: 'custom:rakuten-work', payload: null, remembered: null })
  assert.equal(g.origin, 'official')
  assert.equal(g.foreignSlug, 'zai')
  assert.deepEqual([g.rates.input, g.rates.output], [1.4, 4.4])
  for (const id of ['zai/glm-5.3', 'zai-org/glm-5.3', 'zhipu/glm-5.3', 'GLM-5.3']) {
    const r = T.resolveRates({ model: id, provider: 'custom:rakuten-work', payload: null, remembered: null })
    assert.equal(r.origin, 'official', id)
    assert.equal(r.foreignSlug, 'zai', id)
    assert.equal(r.rates.input, 1.4, id)
  }
  const mimo = T.resolveRates({ model: 'MiMo-V2.6-Pro', provider: 'custom:rakuten-work', payload: null, remembered: null })
  assert.equal(mimo.origin, 'official')
  assert.equal(mimo.foreignSlug, 'xiaomi')
  assert.deepEqual([mimo.rates.input, mimo.rates.output, mimo.rates.cache], [0.435, 0.87, 0.0036])
  // An unpublished version stays unpriced instead of borrowing a neighbour's rate.
  const unknown = T.resolveRates({ model: 'glm-9.9', provider: 'custom:rakuten-work', payload: null, remembered: null })
  assert.equal(unknown.origin, 'none')
})

test('platform prices follow verified route identity, never the MiMo version or a private gateway name', () => {
  const model = 'mimo-v2.5'
  const rate = { input: 0.14, output: 0.28, cache: 0.0028 }
  assert.deepEqual(T.resolveRates({ model, provider: 'tokenharbor' }).rates, rate)
  assert.equal(T.resolveRates({ model, provider: 'xiaomi' }).rates, null)
  assert.equal(T.resolveRates({ model, provider: 'opencode-go' }).rates, null)
  assert.equal(T.resolveRates({ model: `${model}:free`, provider: 'tokenharbor' }).rates.output, 0)
  const provider = 'custom:harbor'
  const payload = { provider, model, providers: [{ slug: provider, is_current: true, api_url: 'https://tokenharbor.ai/v1' }] }
  assert.deepEqual(T.resolveRates({ model, provider, payload }).rates, rate)
  for (const api_url of ['https://tokenharbor.ai.example.com/v1', 'http://tokenharbor.ai/v1', 'https://tokenharbor.ai/not-v1']) {
    assert.equal(T.resolveRates({ model, provider, payload: { ...payload, providers: [{ ...payload.providers[0], api_url }] } }).rates, null)
  }
  assert.equal(T.resolveRates({ model, provider, payload: { ...payload, provider: 'other' } }).rates, null)
  assert.equal(T.resolveRates({ model: 'xiaomi/glm-5.3', provider: 'custom:private' }).rates, null)
})

test('OpenCode Go usage value is not PAYG; quotas and conditional prices do not turn into false zeroes', () => {
  const provider = 'opencode-go'
  const r = T.resolveRates({ model: 'mimo-v2.6-pro', provider })
  assert.equal(r.origin, 'planvalue')
  assert.equal(r.rates.cache, 0.003625)
  assert.equal(r.billing.modelRule.monthlyUsageUsd['go-plus'], 60)
  assert.equal(T.resolveRates({ model: 'opencode-zen/deepseek-v4.1-flash', provider: 'opencode-zen' }).rates.input, 0.12)
  assert.equal(T.resolveRates({ model: 'kilo-auto/efficient', provider: 'kilocode' }).rates, null)
  assert.equal(T.resolveRates({ model: 'glm-5.3', provider: 'zai-coding-plan', payload: {
    providers: [{ slug: 'zai-coding-plan', pricing: { 'glm-5.3': { input: 0, output: 0 } } }]
  } }).rates, null)
  const book = (provider, model, extra = {}) => T.applyUsage(T.emptyLedger(), {
    provider, now: NOW, sessionId: 'run', storedId: 's',
    usage: { model, input: 1_000_000, output: 100, cache_read: 100, cache_write: 0, ...extra }
  }).sessions.s
  assert.ok(book(provider, 'mimo-v2.6-pro').sources.planvalue)
  const hours = book(provider, 'deepseek-v4.1-flash')
  assert.equal(hours.pricedTokens, 0)
  assert.equal(hours.unpricedTokens, 1_000_200)
  assert.equal(hours.saved, 0)
  assert.equal(book(provider, 'deepseek-v4.1-flash', { cost_usd: 0.12 }).cost, 0.12)
  assert.equal(book('xiaomi-token-plan-sgp', 'mimo-v2.6-pro').pricedTokens, 0)
})

test('readUsage: hit% present — gap split into reads + writes, input not reduced twice', () => {
  const u = T.readUsage({ input: 100, prompt: 150, cache_hit_pct: 20, output: 10 })
  assert.equal(u.input, 100)
  assert.equal(u.cacheRead, 30)
  assert.equal(u.cacheWrite, 20)
  assert.equal(u.input + u.cacheRead + u.cacheWrite, 150)
  assert.equal(u.cacheEstimated, true)
})

test('readUsage: no hit% — gap is all cache writes, exact', () => {
  const u = T.readUsage({ input: 100, prompt: 150, output: 1 })
  assert.deepEqual([u.input, u.cacheRead, u.cacheWrite, u.cacheEstimated], [100, 0, 50, false])
})

test('readUsage: raw cache fields win and are exact', () => {
  const u = T.readUsage({ input: 100, prompt: 160, cache_read: 40, cache_write: 20, cache_hit_pct: 99 })
  assert.deepEqual([u.input, u.cacheRead, u.cacheWrite, u.cacheEstimated], [100, 40, 20, false])
})

test('readUsage: input fell back to prompt — split by hit%', () => {
  const u = T.readUsage({ input: 200, prompt: 200, cache_hit_pct: 50 })
  assert.deepEqual([u.input, u.cacheRead], [100, 100])
  assert.equal(u.cacheEstimated, true)
})

test('readUsage: plain usage, junk hit%', () => {
  const u = T.readUsage({ input: 10, output: 5, cache_hit_pct: 'x' })
  assert.deepEqual([u.input, u.output, u.cacheRead, u.cacheWrite], [10, 5, 0, 0])
})

test('resolveRates: own provider wins over a foreign row with the same model', () => {
  const r = T.resolveRates({ model: 'claude-opus-5', provider: 'github-copilot', payload: copilotPayload({ input: '$5', output: '$25', cache: '$0.5' }) })
  assert.equal(r.origin, 'live')
  assert.deepEqual(r.rates, { input: 5, output: 25, cache: 0.5 })
})

test('resolveRates: empty own catalog uses the bundled table of the same provider', () => {
  const model = 'claude-opus-5.6'
  const r = T.resolveRates({ model, provider: 'github-copilot', payload: {
    providers: [
      { slug: 'github-copilot', pricing: {} },
      { slug: 'nous', pricing: { [model]: { input: '$999', output: '$999' } } }
    ]
  } })
  assert.equal(r.origin, 'bundled')
  assert.ok(r.rates.input < 999)
})

test('resolveRates: remembered rates are scoped by provider', () => {
  const remembered = { 'github-copilot|m': { input: 1, output: 2, cache: 0.1 } }
  assert.equal(T.resolveRates({ model: 'm', provider: 'github-copilot', remembered }).origin, 'remembered')
  assert.equal(T.resolveRates({ model: 'm', provider: 'openai', remembered }).origin, 'none')
})

test('resolveRates: unknown provider uses the exact publisher public reference', () => {
  const r = T.resolveRates({ model: 'claude-opus-5', provider: '', payload: null })
  assert.equal(r.origin, 'official')
  assert.equal(r.providerUnknown, true)
  assert.equal(r.foreignSlug, 'anthropic')
})

test('DeepSeek: official model ID, versioned name and documented alias agree', () => {
  const doc = JSON.parse(readFileSync(new URL('../scripts/deepseek-pricing.json', import.meta.url), 'utf8'))
  const [input, output, cache] = doc.models['deepseek-flash'].off_peak
  for (const model of ['DeepSeek-V4.1-Flash', 'DeepSeek-V4.1-Flash-1214', 'deepseek-ai/DeepSeek-V4.1-Flash', 'deepseek-flash']) {
    const r = T.resolveRates({ model, provider: 'custom:rakuten-starter', payload: { providers: [
      { slug: 'openrouter', pricing: { [model]: { input: '$9', output: '$9' } } }
    ] } })
    assert.equal(r.origin, 'official', model)
    assert.equal(r.foreignSlug, 'deepseek', model)
    assert.deepEqual(r.rates, { input, output, cache }, model)
  }
  const own = T.resolveRates({ model: 'deepseek-flash', provider: 'deepseek' })
  assert.equal(own.origin, 'bundled')
  assert.deepEqual(own.rates, { input, output, cache })
})

test('DeepSeek: an unverified version remains unpriced, even with a reseller quote', () => {
  for (const model of ['DeepSeek-V4.1-Flash-Coding', 'DeepSeek-V4.1-Flash-1017', 'DeepSeek-V4-Flash', 'DeepSeek-V4.01-Flash', 'other-lab/DeepSeek-V4.1-Flash']) {
    const r = T.resolveRates({ model, provider: 'custom:unknown', payload: { providers: [
      { slug: 'openrouter', pricing: { [model]: { input: '$0.10', output: '$0.50' } } }
    ] } })
    assert.equal(r.origin, 'none', model)
    assert.equal(r.rates, null, model)
  }
  // The legacy API alias DOES have a supported price on DeepSeek's own route.
  assert.equal(T.resolveRates({ model: 'deepseek-v4-flash', provider: 'deepseek' }).origin, 'bundled')
})

test('the same model picks distinct quotes on two public suppliers', () => {
  const model = 'DeepSeek-V4.1-Flash'
  const first = T.resolveRates({ model, provider: 'deepinfra' })
  const second = T.resolveRates({ model, provider: 'openrouter' })
  for (const r of [first, second]) assert.equal(r.origin, 'bundled')
  assert.ok(first.rates.input > 0 && second.rates.input > 0)
  assert.notDeepEqual(first.rates, second.rates)
  assert.deepEqual(T.resolveRates({ model: 'deepseek/deepseek-v4.1-flash', provider: 'openrouter' }).rates, second.rates)
  assert.deepEqual(T.resolveRates({ model: 'deepseek-ai/DeepSeek-V4.1-Flash', provider: 'deepinfra' }).rates, first.rates)
})

test('live prices do not guess across namespaces or use a partial quote as free', () => {
  const payload = { providers: [{ slug: 'active', pricing: {
    'lab-a/shared': { input: '$2', output: '$3' },
    'lab-b/shared': { input: '$4', output: '$5' },
    partial: { input: '$7' }
  } }] }
  for (const model of ['shared', 'lab-c/shared', 'partial']) {
    assert.equal(T.resolveRates({ model, provider: 'active', payload }).origin, 'none')
  }
  assert.equal(T.resolveRates({ model: 'lab-b/shared', provider: 'active', payload }).rates.input, 4)
})

test('official reference dollars, provider and price source are persisted and exported', () => {
  const ledger = T.applyUsage(T.emptyLedger(), {
    now: NOW, provider: 'custom:rakuten-starter', sessionId: 's', storedId: 'conv',
    usage: { model: 'DeepSeek-V4.1-Flash', input: 1_000_000, output: 1_000_000, cache_read: 1_000_000 }
  })
  const s = T.summarize(ledger, () => true, null)
  assert.equal(s.rows[0].provider, 'custom:rakuten-starter')
  assert.equal(s.rows[0].foreignSlug, 'deepseek')
  assert.ok(Math.abs(s.rows[0].cost - 0.753) < 1e-12)
  assert.equal(ledger.sessions.conv.sources.official, 3_000_000)
  assert.equal(s.totals.foreignTokens, 3_000_000)
  assert.match(T.ledgerCsv(ledger), /,0\.753,official,/)
})

test('cache-write rate is applied even if cache reads are explicitly free', () => {
  const payload = { providers: [{ slug: 'test-provider', pricing: {
    m: { input: '$2', output: '$10', cache: 'free', cacheWrite: '$3' }
  } }] }
  const ledger = T.applyUsage(T.emptyLedger(), {
    now: NOW, payload, provider: 'test-provider', sessionId: 's',
    usage: { model: 'm', input: 1_000_000, output: 1_000_000, cache_read: 1_000_000, cache_write: 1_000_000 }
  })
  assert.equal(T.summarize(ledger, () => true, null).totals.cost, 15)
})

test('applyUsage: deltas, settlement at record time, no-op on repeat', () => {
  const payload = copilotPayload({ input: '$5', output: '$25', cache: '$0.5' })
  let led = T.emptyLedger()
  const args = { now: NOW, payload, profile: 'p', provider: 'github-copilot', sessionId: 's1' }
  led = T.applyUsage(led, { ...args, usage: { model: 'claude-opus-5', input: 1_000_000, output: 0, calls: 1 } })
  const same = T.applyUsage(led, { ...args, usage: { model: 'claude-opus-5', input: 1_000_000, output: 0, calls: 1 } })
  assert.equal(same, led)
  led = T.applyUsage(led, { ...args, usage: { model: 'claude-opus-5', input: 1_000_000, output: 1_000_000, calls: 2 } })
  const s = T.summarize(led, () => true, null)
  assert.equal(s.rows.length, 1)
  assert.equal(s.rows[0].cost, 30)
  assert.equal(s.rows[0].calls, 2)
  assert.equal(s.rows[0].provider, 'github-copilot')

  // Catalog price change later must NOT move the settled total.
  const cheaper = copilotPayload({ input: '$1', output: '$1', cache: '$0.1' })
  const s2 = T.summarize(led, () => true, T.legacyPricer(cheaper, {}))
  assert.equal(s2.totals.cost, 30)
})

test('applyUsage: a confirmed new run adopts its counters from zero', () => {
  const payload = copilotPayload({ input: '$1', output: '$1', cache: '$1' })
  const args = { now: NOW, payload, provider: 'github-copilot', sessionId: 's' }
  let led = T.applyUsage(T.emptyLedger(), { ...args, usage: { model: 'claude-opus-5', input: 500, calls: 3 } })
  led = T.applyUsage(led, { ...args, newRun: true, usage: { model: 'claude-opus-5', input: 100, calls: 1 } })
  const r = T.summarize(led, () => true, null).rows[0]
  assert.equal(r.input, 600)
  assert.equal(r.calls, 4)
})

test('applyUsage: same model on two providers stays in separate buckets', () => {
  let led = T.emptyLedger()
  led = T.applyUsage(led, { now: NOW, provider: 'github-copilot', sessionId: 'a', usage: { model: 'claude-opus-5', input: 10 } })
  led = T.applyUsage(led, { now: NOW, provider: 'anthropic', sessionId: 'b', usage: { model: 'claude-opus-5', input: 10 } })
  assert.equal(T.summarize(led, () => true, null).rows.length, 2)
})

test('applyUsage: unpriced tokens tracked, not silently zero', () => {
  const led = T.applyUsage(T.emptyLedger(), { now: NOW, provider: 'x', sessionId: 's', usage: { model: 'no-such-model-zz', input: 42 } })
  const s = T.summarize(led, () => true, null)
  assert.equal(s.totals.unpricedTokens, 42)
  assert.equal(s.totals.known, false)
  assert.equal(s.rows[0].cost, null)
})

test('applyUsage: gateway cost_usd preferred and diffed', () => {
  const args = { now: NOW, provider: 'openrouter', sessionId: 's' }
  let led = T.applyUsage(T.emptyLedger(), { ...args, usage: { model: 'm', input: 10, cost_usd: 0.5 } })
  led = T.applyUsage(led, { ...args, usage: { model: 'm', input: 20, cost_usd: 0.75 } })
  const r = T.summarize(led, () => true, null).rows[0]
  assert.equal(r.cost, 0.75)
  assert.equal(r.sources.gateway, 20)
})

test('retention is by calendar date (400 days), not by count', () => {
  let led = T.emptyLedger()
  const old = new Date(2025, 0, 1).getTime()
  led = T.applyUsage(led, { now: old, provider: 'p', sessionId: 'o', usage: { model: 'm', input: 1 } })
  led = T.applyUsage(led, { now: NOW, provider: 'p', sessionId: 'n', usage: { model: 'm', input: 1 } })
  assert.deepEqual(Object.keys(led.days), [T.dayKey(NOW)])
  // 121 distinct recent days all survive (v1 capped at 120).
  let l2 = T.emptyLedger()
  for (let i = 0; i < 121; i++) {
    const at = new Date(2026, 9, 21 - i, 12).getTime()
    l2 = T.applyUsage(l2, { now: NOW, provider: 'p', sessionId: `s${i}`, usage: { model: 'm', input: 1 } })
    l2 = T.applyUsage(l2, { now: at, provider: 'p', sessionId: `t${i}`, usage: { model: 'm', input: 1 } })
  }
  assert.equal(Object.keys(l2.days).length, 121)
  assert.equal(l2.since, T.daysAgoKey(120, NOW))
})

test('v1 migration keeps tokens, marks them legacy, never fakes a settled cost', () => {
  const v1 = {
    v: 1,
    days: { '2026-10-01': { 'claude-opus-5': { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, calls: 1 } } },
    rates: { 'claude-opus-5': { input: 5, output: 25, cache: 0.5 } },
    snapshots: { 's::claude-opus-5': { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, calls: 1 } }
  }
  const store = { get: (k, d) => (k === 'ledger.v1' ? v1 : d) }
  const { ledger, migrated } = T.readStoredLedger(store, NOW)
  assert.equal(migrated, true)
  assert.equal(ledger.v, 2)
  const s = T.summarize(ledger, () => true, T.legacyPricer(null, ledger.legacyRates))
  assert.equal(s.rows[0].legacy, true)
  assert.equal(s.rows[0].cost, 5)
  assert.equal(s.totals.legacyTokens, 1_000_000)
  // Continuing the same session after upgrade must not double count.
  const next = T.applyUsageEvent(ledger, rawFrame(1, 'claude-opus-5', 'github-copilot', { input: 1_000_000 }), { now: NOW })
  assert.deepEqual(next.days, ledger.days)
  const incremented = T.applyUsageEvent(next, rawFrame(2, 'claude-opus-5', 'github-copilot', { input: 1_000_010 }), { now: NOW })
  assert.equal(T.summarize(incremented, () => true, null).rows.find(r => !r.legacy).input, 10)
})

test('CSV export: header, settled cost, formula injection neutralised', () => {
  let led = T.applyUsage(T.emptyLedger(), {
    now: NOW,
    payload: copilotPayload({ input: '$5', output: '$25', cache: '$0.5' }),
    profile: '=HYPERLINK("x")',
    provider: 'github-copilot',
    sessionId: 's',
    usage: { model: 'claude-opus-5', input: 1_000_000, calls: 1 }
  })
  const csv = T.ledgerCsv(led).trim().split('\r\n')
  assert.equal(csv.length, 2)
  assert.ok(csv[0].startsWith('date,profile,provider,model'))
  assert.ok(csv[1].includes(`"'=HYPERLINK(""x"")"`))
  assert.ok(csv[1].includes(',5,live,'))
  assert.equal(T.csvCell(-3), '-3')
})

test('daysAgoKey is DST-safe local calendar math', () => {
  assert.equal(T.daysAgoKey(1, new Date(2026, 2, 9, 0, 30).getTime()), '2026-03-08')
  assert.equal(T.daysAgoKey(0, NOW), T.dayKey(NOW))
})

test('close returns to the route the ledger was opened from', () => {
  window.location.hash = '#/session/abc'
  T.openLedger()
  assert.equal(window.location.hash, '#/token-cost')
  T.closeLedger()
  assert.equal(__nav.at(-1), '/session/abc')
})

test('close works when the page was reached via sidebar nav (hashchange)', () => {
  window.location.hash = '#/token-cost'
  T.onHashChange({ oldURL: 'app://x/index.html#/settings?tab=a' })
  T.closeLedger()
  assert.equal(__nav.at(-1), '/settings?tab=a')
})

test('close never loops back onto the ledger; falls back to new chat', () => {
  assert.equal(T.isLedgerRoute('/token-cost?x=1'), true)
  assert.equal(T.isLedgerRoute('/token-costs'), false)
  window.location.hash = '#/token-cost'
  T.onHashChange({ oldURL: 'app://x/#/token-cost' })
  T.closeLedger()
  assert.notEqual(__nav.at(-1), '/token-cost')
})

test('per-conversation totals survive a restart (new runtime id, counters reset)', () => {
  let led = T.emptyLedger()
  const u = (input, output, cacheRead, calls) => ({ model: 'gpt-4o', input, output, cache_read: cacheRead, calls, total: input + output + cacheRead })
  led = T.applyUsage(led, { now: 1e12, sessionId: 'run-1', storedId: 'conv-A', usage: u(1000, 200, 500, 2) })
  led = T.applyUsage(led, { now: 1e12 + 1, sessionId: 'run-1', storedId: 'conv-A', usage: u(1500, 300, 900, 3) })
  // app restarted, conversation resumed under a fresh runtime id, counters from 0
  led = T.applyUsage(led, { now: 1e12 + 2, sessionId: 'run-2', storedId: 'conv-A', usage: u(100, 50, 400, 1) })
  const s = led.sessions['conv-A']
  assert.equal(s.input, 1600)
  assert.equal(s.output, 350)
  assert.equal(s.cacheRead, 1300)
  assert.equal(s.calls, 4)
  assert.equal(s.firstAt, 1e12)
  assert.equal(s.lastAt, 1e12 + 2)
  // per-day ledger agrees with the conversation total
  const day = Object.values(Object.values(led.days)[0])[0]
  assert.equal(day.input, s.input)
  assert.ok(Math.abs(day.cost - s.cost) < 1e-12)
})

test('no stored id -> day ledger only, no session entry', () => {
  const led = T.applyUsage(T.emptyLedger(), { sessionId: 'r', usage: { model: 'gpt-4o', input: 10, output: 5, calls: 1 } })
  assert.deepEqual(led.sessions, {})
})

test('ledgers saved before this change load with an empty sessions map', () => {
  const store = { get: k => (k === 'ledger.v2' ? { v: 2, days: {}, rates: {}, snapshots: {} } : null) }
  const { ledger } = T.readStoredLedger(store)
  assert.deepEqual(ledger.sessions, {})
})

test('the gateway connection "local" and an absent owner hint share one conversation bucket (issue #14)', () => {
  assert.equal(T.localConnection('local'), '')
  assert.equal(T.localConnection(' remote '), 'remote')
  assert.equal(T.localConnection(null), '')
  assert.equal(T.localConnection(undefined), '')
  assert.equal(T.localConnection(''), '')
  assert.deepEqual(T.conversationKeys('', 'chat'), ['chat', JSON.stringify(['conversation', 'local', 'chat'])])
  assert.deepEqual(T.conversationKeys('remote', 'chat'), [JSON.stringify(['conversation', 'remote', 'chat'])])
  assert.deepEqual(T.conversationKeys('', ''), [])

  // The gateway stamps every local frame with `connectionId: "local"`; the pane's
  // owner hint reports the same connection as absent. Both must key the same bucket.
  const stamped = (seq, input) => ({ ...rawFrame(seq, 'A', 'openai', { input }), connectionId: 'local' })
  let led = T.applyUsageEvent(T.emptyLedger(), stamped(1, 1000), { profile: 'dev', storedId: 'chat', now: NOW })
  led = T.applyUsageEvent(led, stamped(2, 1010), { profile: 'dev', storedId: 'chat', now: NOW })
  assert.deepEqual(Object.keys(led.sessions), ['chat'])
  assert.deepEqual(Object.keys(led.snapshots), [JSON.stringify(['runtime', '', 's'])])
  // the pane's own lookup (owner hint: null → '') finds it, a remote gateway's does not
  assert.equal(T.conversationBucket(led.sessions, '', 'chat').input, 10)
  assert.equal(T.conversationBucket(led.sessions, 'remote', 'chat'), null)
})

test('a checkpoint written under the old "local" key is adopted, not re-baselined (issue #14)', () => {
  // The previous build left this stream under ["runtime","local",sid] with the
  // durable conversation already bound. A fresh checkpoint would lose that binding.
  let led = T.applyUsageEvent(T.emptyLedger(), rawFrame(1, 'A', 'openai', { input: 1000 }),
    { profile: 'dev', storedId: 'chat', now: NOW })
  const currentKey = Object.keys(led.snapshots)[0]
  const legacyKey = JSON.stringify(['runtime', 'local', 's'])
  led = { ...led, snapshots: { [legacyKey]: led.snapshots[currentKey] } }

  // next frame, stamped "local" as the gateway does, with no stored id in hand
  led = T.applyUsageEvent(led, { ...rawFrame(3, 'A', 'openai', { input: 1030 }), connectionId: 'local' },
    { profile: 'dev', now: NOW })

  assert.deepEqual(Object.keys(led.snapshots), [currentKey])
  // adopted: the delta books into the same conversation instead of re-baselining
  assert.equal(led.sessions.chat.input, 30)
  assert.equal(led.snapshots[currentKey].storedId, 'chat')
})

test('a checkpoint that lost its conversation binding inherits it from the old key (issue #14)', () => {
  // The new-shape checkpoint was already written by a build that could not bind it.
  let led = T.applyUsageEvent(T.emptyLedger(), rawFrame(1, 'A', 'openai', { input: 1000 }),
    { profile: 'dev', now: NOW })
  assert.deepEqual(led.sessions, {})
  const currentKey = Object.keys(led.snapshots)[0]
  const legacyKey = JSON.stringify(['runtime', 'local', 's'])
  led = { ...led, snapshots: { ...led.snapshots, [legacyKey]: { ...led.snapshots[currentKey], storedId: 'chat' } } }

  led = T.applyUsageEvent(led, { ...rawFrame(3, 'A', 'openai', { input: 1030 }), connectionId: 'local' },
    { profile: 'dev', now: NOW })

  // the binding moves onto the live checkpoint and the old key is retired
  assert.deepEqual(Object.keys(led.snapshots), [currentKey])
  assert.equal(led.snapshots[currentKey].storedId, 'chat')
  assert.equal(led.sessions.chat.input, 30)
})

test('a conversation split across both key shapes is read as one total (issue #14)', () => {
  const bucket = (input, cost, lastAt, extra = {}) => ({
    input, output: 0, cacheRead: 0, cacheWrite: 0, cacheUnknown: 0, calls: 1,
    cost, pricedTokens: input, unpricedTokens: 0, saved: 0, legacy: false,
    model: 'A', profile: 'dev', provider: 'openai', sources: { live: input },
    byModel: { A: { tokens: input, cost, priced: input } }, models: ['A'],
    firstAt: lastAt, lastAt, ...extra
  })
  // v1.2.1 wrote the connection-qualified key while an upgrade had left the bare one.
  const sessions = {
    chat: bucket(500, 0.25, NOW - 5000, { coverageIncomplete: true }),
    [JSON.stringify(['conversation', 'local', 'chat'])]: bucket(1000, 0.5, NOW, { model: 'A' })
  }
  const merged = T.conversationBucket(sessions, '', 'chat')
  assert.deepEqual(
    [merged.input, merged.pricedTokens, merged.unpricedTokens, merged.cost, merged.calls],
    [1500, 1500, 0, 0.75, 2]
  )
  assert.equal(merged.lastAt, NOW)
  assert.equal(merged.firstAt, NOW - 5000)
  assert.equal(merged.coverageIncomplete, true)
  assert.deepEqual(merged.sources, { live: 1500 })
  assert.deepEqual(merged.byModel.A, { tokens: 1500, cost: 0.75, priced: 1500 })
  // a single bucket is returned untouched, and a remote connection never merges local ones
  assert.equal(T.conversationBucket({ chat: sessions.chat }, '', 'chat').input, 500)
  assert.equal(T.conversationBucket(sessions, 'remote', 'chat'), null)
})

test('a persisted row without a price falls through to the ledger (issue #14)', async () => {
  const priced = { ...T.emptyLedger() }
  priced.sessions.chat = {
    input: 1000, output: 0, cacheRead: 0, cacheWrite: 0, cacheUnknown: 0, calls: 2,
    cost: 0.75, pricedTokens: 1000, unpricedTokens: 0, saved: 0, legacy: false,
    model: 'A', profile: 'dev', provider: 'openai', sources: { live: 1000 },
    byModel: {}, models: ['A'], firstAt: NOW - 1000, lastAt: NOW
  }
  const storage = new Map([['ledger.v2', priced]])
  const disposers = []
  const rows = unpriced => ({
    version: 1, profile: 'dev', sessionId: 'chat',
    rows: [{ model: 'A', provider: 'openai', input: 1000, output: 0, cacheRead: 0, cacheWrite: 0, calls: 2,
      recordedCost: unpriced ? 0 : 2.5, unpricedTokens: unpriced ? 1000 : 0 }]
  })
  const key = JSON.stringify(['token-cost-meter', 'persisted-usage-v1', 'dev', 's', 'chat'])
  try {
    plugin.register({
      storage: { get: (k, fallback) => storage.get(k) ?? fallback, set: (k, v) => storage.set(k, v) },
      rest: async () => rows(true),
      onDispose: fn => disposers.push(fn), onEvent() {}, i18n: { register() {} }, register() {}
    })
    host.state.focusedSessionId.set('s')
    host.state.focusedStoredSessionId.set('chat')
    host.state.focusedSessionOwner.set(null)
    host.state.focusedSessionProfile.set('dev')
    host.state.focusedUsage.set({ model: 'A', provider: 'openai', input: 1000, calls: 2 })

    // The gateway recorded the route as unbillable (`cost_status: "unknown"`):
    // the ledger's settled amount must win instead of the row's zero.
    globalThis.__queryData = { [key]: rows(true) }
    const unpricedRow = useLive()
    assert.equal(unpricedRow.cost, 0.75)
    assert.notEqual(unpricedRow.costSource, 'recorded')

    // A row that does carry a price still wins over the observed ledger.
    globalThis.__queryData = { [key]: rows(false) }
    const pricedRow = useLive()
    assert.equal(pricedRow.cost, 2.5)
    assert.equal(pricedRow.costSource, 'recorded')
  } finally {
    delete globalThis.__queryData
    for (const dispose of disposers) dispose()
    host.state.focusedSessionId.set(null)
    host.state.focusedStoredSessionId.set(null)
    host.state.focusedSessionOwner.set(null)
    host.state.focusedSessionProfile.set('')
    host.state.focusedUsage.set(null)
    T.$ledger.set(T.emptyLedger())
  }
})

test('an unknown conversation is priced from its live counters instead of showing nothing (issue #14)', () => {
  // A live stream with a known route, but no conversation bucket for the chat.
  const catalog = { model: 'A', provider: 'openai', providers: [{ slug: 'openai', pricing: { A: { input: '$5', output: '$25', cache: '$0.5' } } }] }
  let ledger = T.emptyLedger()
  ledger = T.applyUsageEvent(ledger, rawFrame(1, 'A', 'openai', { input: 100 }), { profile: 'dev', now: NOW, payload: catalog })
  ledger = T.applyUsageEvent(ledger, rawFrame(2, 'A', 'openai', { input: 110 }), { profile: 'dev', now: NOW, payload: catalog })
  assert.deepEqual(ledger.sessions, {})
  const storage = new Map([['ledger.v2', ledger]])
  const disposers = []
  try {
    plugin.register({
      storage: { get: (k, fallback) => storage.get(k) ?? fallback, set: (k, v) => storage.set(k, v) },
      onDispose: fn => disposers.push(fn), onEvent() {}, i18n: { register() {} }, register() {}
    })
    host.state.focusedSessionId.set('s')
    host.state.focusedStoredSessionId.set(null)
    host.state.focusedSessionOwner.set(null)
    host.state.focusedSessionProfile.set('dev')
    host.state.focusedUsage.set({ model: 'A', provider: 'openai', input: 1_000_000, output: 0, prompt: 1_000_000, calls: 1 })
    // No bucket for this conversation: the live counters are priced, not dropped.
    const live = useLive()
    assert.equal(live.cost, 5)
    assert.notEqual(live.costSource, 'none')
    assert.equal(live.saved, 0)
  } finally {
    for (const dispose of disposers) dispose()
    host.state.focusedSessionId.set(null)
    host.state.focusedStoredSessionId.set(null)
    host.state.focusedSessionOwner.set(null)
    host.state.focusedSessionProfile.set('')
    host.state.focusedUsage.set(null)
    T.$ledger.set(T.emptyLedger())
  }
})

test('side pane docks as a tab beside Files (shares the right-sidebar toggle)', () => {
  assert.deepEqual(T.PANE_DATA.dock, { pane: 'files', pos: 'center' })
  assert.equal(T.PANE_DATA.placement, 'right')
})
