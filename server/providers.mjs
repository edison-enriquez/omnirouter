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

    return {
      name: entry.id,
      async chat({ model, messages, response_format, signal }) {
        const body = { model: model || entry.models[0], messages }
        if (response_format?.type === 'json_object') body.response_format = response_format
        const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal,
        })
        if (!res.ok) throw new Error(`${entry.name} error ${res.status}: ${await res.text().catch(() => '')}`)
        const data = await res.json()
        return data?.choices?.[0]?.message?.content ?? JSON.stringify(data)
      },
    }
  }

  return null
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
      const hasKey = !!process.env[entry.envKey]
      available.push({ name: entry.id, title: entry.name, auth: 'apikey', free: entry.free, configured: hasKey, envKey: entry.envKey, models: entry.models || [] })
    }
  }
  return available
}

export function getCatalog() {
  return catalog
}
