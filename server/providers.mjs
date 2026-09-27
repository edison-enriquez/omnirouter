import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const catalog = JSON.parse(readFileSync(join(__dirname, 'free-providers', 'providers-catalog.json'), 'utf-8'))

const PROVIDERS = {}
const TTS_PROVIDERS = {}

// ── Mock provider (always available) ──────────────────────
PROVIDERS.mock = {
  name: 'mock',
  async chat({ model, messages, response_format, signal }) {
    const lastMsg = messages[messages.length - 1]?.content ?? ''
    const sysMsg = messages[0]?.content ?? ''
    const hasTools = sysMsg.includes('getWeather')
      || sysMsg.includes('calculator')
      || sysMsg.includes('search')
      || sysMsg.includes('codeRunner')
      || sysMsg.includes('getTime')

    if (!hasTools) {
      return JSON.stringify({ answer: `Mock response to: "${lastMsg}"` })
    }

    if (response_format?.type === 'json_object') {
      if (lastMsg.includes('[Tool result')) {
        return JSON.stringify({ thought: 'I have the results', answer: 'Simulated result.' })
      }
      if (sysMsg.includes('getWeather')) {
        return JSON.stringify({ thought: 'Checking weather', tool: 'getWeather', args: { location: 'Madrid', units: 'celsius' } })
      }
      if (sysMsg.includes('calculator')) {
        return JSON.stringify({ thought: 'Calculating', tool: 'calculator', args: { expression: '2 + 2' } })
      }
      if (sysMsg.includes('codeRunner')) {
        return JSON.stringify({ thought: 'Running code', tool: 'codeRunner', args: { code: '1 + 1' } })
      }
      if (sysMsg.includes('getTime')) {
        return JSON.stringify({ thought: 'Getting time', tool: 'getTime', args: { timezone: 'UTC' } })
      }
      if (sysMsg.includes('search')) {
        return JSON.stringify({ thought: 'Searching', tool: 'search', args: { query: lastMsg } })
      }
    }
    return JSON.stringify({ answer: 'Mock: simulated answer.' })
  },
}

// ── Mock TTS provider (always available) ──────────────────
TTS_PROVIDERS.mock = {
  name: 'mock',
  models: ['mock-tts'],
  async tts({ model, text, signal }) {
    return { audio: null, format: 'mp3', note: 'Mock TTS: no audio generated' }
  },
}

// ── Generate providers from catalog ────────────────────────
for (const entry of catalog) {
  if (entry.id === 'mock') continue

  const provider = createProviderForEntry(entry)
  if (provider) {
    PROVIDERS[entry.id] = provider
  }

  // Create TTS providers
  if (entry.type === 'tts') {
    const ttsProvider = createTTSProvider(entry)
    if (ttsProvider) {
      TTS_PROVIDERS[entry.id] = ttsProvider
    }
  }
}

function createProviderForEntry(entry) {
  // ── OpenCode Zen: authenticated gateway with per-family endpoints ──
  // Docs: https://opencode.ai/docs/zen (updated Sep 2026)
  // GPT/Grok/Muse → POST /responses (Responses API)
  // Claude/Qwen-Plus → POST /messages (Anthropic Messages API, x-api-key auth)
  // rest (incl. Gemini) → POST /chat/completions
  if (entry.id === 'opencode') {
    return createOpenCodeProvider(entry)
  }

  if (entry.auth === 'none') {
    if (entry.type === 'ollama') {
      return {
        name: entry.id,
        async chat({ model, messages, response_format, signal }) {
          const baseUrl = process.env.OLLAMA_BASE_URL || entry.baseUrl
          const body = { model: model || 'llama3.2', messages, stream: false }
          if (response_format?.type === 'json_object') body.format = 'json'
          const res = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal,
          })
          if (!res.ok) throw new Error(`${entry.name} error ${res.status}: ${await res.text().catch(() => '')}`)
          const data = await res.json()
          return data?.message?.content ?? JSON.stringify(data)
        },
      }
    }

    if (entry.type === 'openai') {
      return {
        name: entry.id,
        async chat({ model, messages, response_format, signal }) {
          const body = { model: model || entry.models[0], messages }
          if (response_format?.type === 'json_object') body.response_format = response_format
          const res = await fetch(`${entry.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal,
          })
          if (!res.ok) throw new Error(`${entry.name} error ${res.status}: ${await res.text().catch(() => '')}`)
          const data = await res.json()
          return data?.choices?.[0]?.message?.content ?? JSON.stringify(data)
        },
      }
    }
  }

  if (entry.auth === 'apikey') {
    const apiKey = process.env[entry.envKey]
    if (!apiKey) return null

    let baseUrl = entry.baseUrl
    if (entry.type === 'cloudflare' && entry.envAccountId) {
      const accountId = process.env[entry.envAccountId]
      if (!accountId) return null
      baseUrl = baseUrl.replace('ACCOUNT_ID', accountId)
    }

    const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`
    return {
      name: entry.id,
      async chat({ model, messages, response_format, signal }) {
        const primary = model || entry.models[0]
        // entry.fallback: on a retryable failure, move on to the next catalog model.
        const candidates = entry.fallback ? [primary, ...entry.models.filter(m => m !== primary)] : [primary]
        let lastErr
        for (const id of candidates) {
          try {
            const content = await chatOpenAICompatible({ entry, url, apiKey, model: id, messages, response_format, signal })
            if (id !== primary) console.warn(`[${entry.id}] answered by fallback model ${id} (requested ${primary})`)
            return content
          } catch (err) {
            if (signal?.aborted || !err.retryable) throw err
            lastErr = err
            if (candidates.length > 1) console.warn(`[${entry.id}] ${id} failed (${err.message.slice(0, 100)}), trying next model`)
          }
        }
        throw lastErr
      },
    }
  }

  return null
}

// ── OpenAI-compatible chat with retries ──
// - 429: wait (Retry-After or backoff) and retry a couple of times.
// - Models without structured outputs (400) or that return empty content in JSON
//   mode get one retry without response_format; the agent prompt already asks for JSON.
// - 404/429/5xx, errors inside a 200 body and empty replies are marked retryable so
//   the caller can fall back to another model.
const RATE_LIMIT_RETRIES = 2

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason) }, { once: true })
  })
}

function providerError(message, retryable) {
  const err = new Error(message)
  err.retryable = retryable
  return err
}

async function chatOpenAICompatible({ entry, url, apiKey, model, messages, response_format, signal }) {
  let useJsonMode = response_format?.type === 'json_object'
  for (let attempt = 0; ; attempt++) {
    const body = { model, messages }
    if (useJsonMode) body.response_format = response_format
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal,
    })

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      if (res.status === 400 && useJsonMode && /structured.?outputs|response_format|json_object/i.test(text)) {
        useJsonMode = false
        continue
      }
      // Daily quotas (e.g. OpenRouter "free-models-per-day") don't clear by waiting.
      if (res.status === 429 && attempt < RATE_LIMIT_RETRIES && !/per.?day|daily/i.test(text)) {
        const retryAfter = Number(res.headers.get('retry-after'))
        await sleep(retryAfter > 0 ? Math.min(retryAfter, 10) * 1000 : 1000 * 2 ** attempt, signal)
        continue
      }
      const retryable = res.status === 404 || res.status === 429 || res.status >= 500
      throw providerError(`${entry.name} error ${res.status}: ${text}`, retryable)
    }

    const data = await res.json()
    const upstreamError = data?.error || data?.choices?.[0]?.error
    if (upstreamError) {
      throw providerError(`${entry.name} upstream error: ${upstreamError.message || JSON.stringify(upstreamError)}`, true)
    }
    const content = data?.choices?.[0]?.message?.content
    if (content) return content
    if (useJsonMode) {
      useJsonMode = false
      continue
    }
    throw providerError(`${entry.name} model "${model}" returned an empty response`, true)
  }
}

// ── OpenCode Zen ──
// Free models (*-free, big-pickle) are only served to the OpenCode app itself, so they
// go through a local `opencode serve` (npm run dev:opencode). Paid models go straight
// to the Zen API with OPENCODE_API_KEY.
const OPENCODE_MESSAGES_MODELS = new Set(['qwen3.6-plus', 'qwen3.8-flash'])

function isOpenCodeFreeModel(model) {
  const m = String(model || '')
  return m.endsWith('-free') || m === 'big-pickle'
}

function openCodeServerConfig() {
  return {
    url: (process.env.OPENCODE_SERVER_URL || 'http://127.0.0.1:4096').replace(/\/+$/, ''),
    username: process.env.OPENCODE_SERVER_USERNAME || 'opencode',
    password: process.env.OPENCODE_SERVER_PASSWORD,
  }
}

export function isOpenCodeConfigured() {
  return !!(process.env.OPENCODE_SERVER_PASSWORD || process.env.OPENCODE_API_KEY)
}

function getOpenCodeRoute(model) {
  const m = String(model || '')
  if (m.startsWith('jev-')) return 'systemone-unsupported'
  if (m.startsWith('gpt-') || m.startsWith('grok-') || m.startsWith('muse-')) return 'responses'
  if (m.startsWith('claude-') || OPENCODE_MESSAGES_MODELS.has(m)) return 'messages'
  // gemini-*, qwen/deepseek/glm/kimi/minimax + *-free → /chat/completions (Bearer).
  // NOTE: the docs list a Google-native /models/<id> endpoint for Gemini, but it
  // rejects the Zen key ("Missing/Invalid API key"); /chat/completions accepts it.
  return 'chat'
}

function toAnthropicPayload(model, messages, response_format) {
  let system = ''
  const rest = []
  for (const m of messages || []) {
    const content = Array.isArray(m.content)
      ? m.content.map(p => (typeof p === 'string' ? p : (p.text ?? JSON.stringify(p)))).join('\n')
      : String(m.content ?? '')
    if (m.role === 'system') system += (system ? '\n' : '') + content
    else rest.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content })
  }
  const body = { model, max_tokens: 2048, messages: rest }
  if (system) body.system = system
  if (response_format?.type === 'json_object') body.system = `${body.system || ''}\n\nRespond with valid JSON only.`.trim()
  return body
}

function extractAnthropicText(data) {
  if (typeof data?.content === 'string') return data.content
  if (Array.isArray(data?.content)) {
    return data.content.map(b => (typeof b === 'string' ? b : (b.text ?? ''))).join('')
  }
  return ''
}

function toResponsesInput(messages) {
  return (messages || []).map(m => {
    const content = Array.isArray(m.content)
      ? m.content.map(p => (typeof p === 'string' ? p : (p.text ?? JSON.stringify(p)))).join('\n')
      : String(m.content ?? '')
    const role = m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user'
    return { role, content }
  })
}

function extractResponsesText(data) {
  if (typeof data?.output_text === 'string' && data.output_text) return data.output_text
  if (Array.isArray(data?.output)) {
    let out = ''
    for (const item of data.output) {
      if (typeof item?.content === 'string') out += item.content
      else if (Array.isArray(item?.content)) {
        for (const c of item.content) {
          if (typeof c === 'string') out += c
          else if (c.text) out += c.text
        }
      }
    }
    if (out) return out
  }
  return data?.choices?.[0]?.message?.content
    ?? data?.choices?.[0]?.text
    ?? ''
}

async function openCodeError(res, model) {
  const text = await res.text().catch(() => '')
  if (res.status === 401) {
    return new Error(`OpenCode Zen error 401: invalid/missing OPENCODE_API_KEY. ${text}`)
  }
  if (res.status === 402) {
    return new Error(`OpenCode Zen error 402: no funds for "${model}". Add billing at https://opencode.ai/auth or pick another provider.`)
  }
  if (res.status === 403 && text.includes('FreeTierError')) {
    return new Error(`OpenCode Zen error 403: free model "${model}" only works through the OpenCode server — run \`npm run dev:opencode\`.`)
  }
  return new Error(`OpenCode Zen error ${res.status}: ${text}`)
}

// OpenCode server API: one throwaway session per call; /generate returns plain text
// without running OpenCode's own agent/tools.
function toTranscript(messages, response_format) {
  const parts = []
  for (const m of messages || []) {
    const content = Array.isArray(m.content)
      ? m.content.map(p => (typeof p === 'string' ? p : (p.text ?? JSON.stringify(p)))).join('\n')
      : String(m.content ?? '')
    const label = m.role === 'system' ? 'System' : m.role === 'assistant' ? 'Assistant' : 'User'
    parts.push(`${label}: ${content}`)
  }
  if (response_format?.type === 'json_object') parts.push('System: Respond with valid JSON only.')
  parts.push('Assistant:')
  return parts.join('\n\n')
}

async function openCodeServerChat({ model, messages, response_format, signal }) {
  const { url, username, password } = openCodeServerConfig()
  if (!password) {
    throw new Error('OpenCode free models need the local OpenCode server: set OPENCODE_SERVER_PASSWORD in .env and run `npm run dev:opencode`.')
  }
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
  }
  const call = async (path, init) => {
    let res
    try {
      res = await fetch(`${url}${path}`, { headers, ...init })
    } catch (err) {
      if (err.name === 'AbortError') throw err
      throw new Error(`OpenCode server not reachable at ${url} — run \`npm run dev:opencode\`. (${err.message})`)
    }
    if (res.status === 401) throw new Error('OpenCode server rejected the credentials: OPENCODE_SERVER_PASSWORD does not match the running `opencode serve`.')
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`OpenCode server error ${res.status}: ${text}`)
    }
    return res.status === 204 ? null : res.json()
  }

  const session = await call('/api/session', {
    method: 'POST',
    body: JSON.stringify({ title: 'omnirouter', model: { providerID: 'opencode', id: model } }),
    signal,
  })
  const sessionID = session?.data?.id
  if (!sessionID) throw new Error(`OpenCode server did not return a session: ${JSON.stringify(session)}`)
  try {
    const out = await call(`/api/session/${sessionID}/generate`, {
      method: 'POST',
      body: JSON.stringify({ prompt: toTranscript(messages, response_format) }),
      signal,
    })
    const text = out?.data?.text ?? ''
    if (!text) throw new Error(`OpenCode model "${model}" returned an empty response.`)
    return text
  } finally {
    call(`/api/session/${sessionID}`, { method: 'DELETE' }).catch(() => {})
  }
}

function createOpenCodeProvider(entry) {
  const base = entry.baseUrl.replace(/\/+$/, '')
  return {
    name: entry.id,
    async chat({ model, messages, response_format, signal }) {
      const id = model || entry.models[0]
      if (isOpenCodeFreeModel(id)) {
        return openCodeServerChat({ model: id, messages, response_format, signal })
      }
      const apiKey = process.env[entry.envKey || 'OPENCODE_API_KEY']
      if (!apiKey) {
        throw new Error(
          `OpenCode Zen paid model "${id}" needs OPENCODE_API_KEY (https://opencode.ai/auth). Free models (*-free) work via the local OpenCode server.`,
        )
      }
      const route = getOpenCodeRoute(id)
      if (route === 'systemone-unsupported') {
        throw new Error(`Model "${id}" (Jev/SystemOne) is not a chat model. Use https://opencode.ai/zen/v1/systemone directly.`)
      }
      const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` }

      if (route === 'responses') {
        const body = { model: id, input: toResponsesInput(messages) }
        if (response_format?.type === 'json_object') body.text = { format: { type: 'json_object' } }
        const res = await fetch(`${base}/responses`, { method: 'POST', headers, body: JSON.stringify(body), signal })
        if (!res.ok) throw await openCodeError(res, id)
        const data = await res.json()
        return extractResponsesText(data) || JSON.stringify(data)
      }

      if (route === 'messages') {
        // Anthropic-style auth: x-api-key + anthropic-version (Bearer → 401).
        const body = toAnthropicPayload(id, messages, response_format)
        const res = await fetch(`${base}/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify(body),
          signal,
        })
        if (!res.ok) throw await openCodeError(res, id)
        const data = await res.json()
        return extractAnthropicText(data) || JSON.stringify(data)
      }

      const body = { model: id, messages }
      if (response_format?.type === 'json_object') body.response_format = response_format
      const res = await fetch(`${base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal })
      if (!res.ok) throw await openCodeError(res, id)
      const data = await res.json()
      return data?.choices?.[0]?.message?.content ?? JSON.stringify(data)
    },
  }
}

function createTTSProvider(entry) {
  if (entry.type === 'tts' && entry.providerType === 'cloudflare') {
    const apiKey = process.env[entry.envKey]
    if (!apiKey) return null

    const accountId = process.env[entry.envAccountId]
    if (!accountId) return null

    const baseUrl = entry.baseUrl.replace('ACCOUNT_ID', accountId)

    return {
      name: entry.id,
      models: entry.models || [],
      async tts({ model, text, signal }) {
        const res = await fetch(`${baseUrl}/run/${model}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({ text }),
          signal,
        })
        if (!res.ok) throw new Error(`${entry.name} TTS error ${res.status}: ${await res.text().catch(() => '')}`)

        const contentType = res.headers.get('content-type') || ''
        if (contentType.includes('audio')) {
          const buffer = Buffer.from(await res.arrayBuffer())
          return { audio: buffer.toString('base64'), format: 'mp3' }
        }

        const data = await res.json()
        if (data.result?.audio) {
          return { audio: data.result.audio, format: 'mp3' }
        }
        throw new Error('No audio in response')
      },
    }
  }

  return null
}

export function getProvider(name) {
  return PROVIDERS[name] ?? null
}

export function getTTSProvider(name) {
  return TTS_PROVIDERS[name] ?? null
}

export function listTTSProviders() {
  const available = []
  for (const entry of catalog) {
    if (entry.type === 'tts') {
      const hasKey = entry.envKey ? !!process.env[entry.envKey] : true
      const hasAccount = entry.envAccountId ? !!process.env[entry.envAccountId] : true
      available.push({
        name: entry.id,
        title: entry.name,
        configured: hasKey && hasAccount,
        models: entry.models || [],
      })
    }
  }
  return available
}

export function listProviders() {
  const available = []
  for (const entry of catalog) {
    if (entry.id === 'mock') {
      available.push({ name: 'mock', title: entry.name, auth: entry.auth, free: entry.free, models: entry.models || ['mock'] })
      continue
    }
    if (entry.type === 'tts') continue
    if (entry.auth === 'none') {
      available.push({ name: entry.id, title: entry.name, auth: 'none', free: true, models: entry.models || [] })
    } else if (entry.auth === 'apikey') {
      const hasKey = entry.id === 'opencode' ? isOpenCodeConfigured() : !!process.env[entry.envKey]
      available.push({ name: entry.id, title: entry.name, auth: 'apikey', free: entry.free, configured: hasKey, envKey: entry.envKey, models: entry.models || [] })
    }
  }
  return available
}

export function getCatalog() {
  return catalog
}
