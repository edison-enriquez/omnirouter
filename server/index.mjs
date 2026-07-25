import 'dotenv/config'
import http from 'node:http'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getProvider, listProviders, getTTSProvider, listTTSProviders } from './providers.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))

function parseJSONBody(req) {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      try { resolve(JSON.parse(body)) } catch { reject(new Error('Invalid JSON body')) }
    })
  })
}

function sendJSON(res, status, data) {
  const json = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  })
  res.end(json)
}

function sendHTML(res, html) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
    'Pragma': 'no-cache',
    'Expires': '0',
  })
  res.end(html)
}

const FRONTEND_HTML = readFileSync(join(__dirname, '..', 'frontend', 'public', 'index.html'), 'utf-8')

const app = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')

  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }

  const url = new URL(req.url, `http://${req.headers.host}`)
  const path = url.pathname

  // Serve frontend
  if (path === '/' || path === '/index.html') {
    return sendHTML(res, FRONTEND_HTML)
  }

  // API routes
  if (req.method === 'POST' && path.startsWith('/api/agent')) {
    let body
    try { body = await parseJSONBody(req) } catch { sendJSON(res, 400, { error: 'Invalid JSON' }); return }
    req.body = body

    if (path === '/api/agent/run') return handleRoute(req, res, 'run')
    if (path === '/api/agent/run/vercel') return handleRoute(req, res, 'vercel')
    if (path === '/api/agent/stream') return handleRoute(req, res, 'stream')
  }

  if (req.method === 'GET' && path === '/api/agent/tools') {
    const { listTools } = await import('./agent/index.mjs')
    return sendJSON(res, 200, { tools: listTools() })
  }

  if (req.method === 'GET' && path === '/api/providers') {
    return sendJSON(res, 200, { providers: listProviders() })
  }

  if (req.method === 'GET' && path === '/api/tts/providers') {
    return sendJSON(res, 200, { providers: listTTSProviders() })
  }

  if (req.method === 'POST' && path === '/api/tts') {
    let body
    try { body = await parseJSONBody(req) } catch { sendJSON(res, 400, { error: 'Invalid JSON' }); return }

    const { provider: providerName, model, text } = body
    if (!providerName || !text) return sendJSON(res, 400, { error: 'Missing required fields: provider, text' })

    const ttsProvider = getTTSProvider(providerName)
    if (!ttsProvider) return sendJSON(res, 400, { error: `TTS provider "${providerName}" not found` })

    try {
      const ac = new AbortController()
      req.on('close', () => ac.abort())
      const result = await ttsProvider.tts({ model: model || ttsProvider.models[0], text, signal: ac.signal })

      if (result.audio) {
        const audioBuffer = Buffer.from(result.audio, 'base64')
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Content-Length': audioBuffer.length,
          'Access-Control-Allow-Origin': '*',
        })
        res.end(audioBuffer)
      } else {
        sendJSON(res, 200, result)
      }
    } catch (err) {
      sendJSON(res, 500, { error: err.message })
    }
    return
  }

  sendJSON(res, 404, { error: 'Not found' })
})

async function handleRoute(req, res, route) {
  const { runAgent, runWithVercelSDK, getToolsByNames } = await import('./agent/index.mjs')

  try {
    if (route === 'run') {
      const { provider: providerName, model, messages, tools: toolNames, maxSteps, systemPrompt } = req.body
      if (!providerName || !model || !messages) return sendJSON(res, 400, { error: 'Missing required fields: provider, model, messages' })

      const provider = getProvider(providerName)
      if (!provider) return sendJSON(res, 400, { error: `Provider "${providerName}" not found` })

      const tools = toolNames ? getToolsByNames(toolNames) : []
      const ac = new AbortController()
      req.on('close', () => ac.abort())

      const result = await runAgent({ provider, model, messages, tools, maxSteps: maxSteps ?? 10, signal: ac.signal, systemPrompt })
      sendJSON(res, 200, result)

    } else if (route === 'vercel') {
      const { modelName, apiKey, baseURL, messages, tools: toolNames, maxSteps } = req.body
      if (!modelName || !apiKey || !messages) return sendJSON(res, 400, { error: 'Missing required fields' })
      const tools = toolNames ? getToolsByNames(toolNames) : []
      const result = await runWithVercelSDK({ modelName, apiKey, baseURL, messages, tools, maxSteps: maxSteps ?? 5, signal: req.signal })
      sendJSON(res, 200, result)

    } else if (route === 'stream') {
      const { provider: providerName, model, messages, tools: toolNames, maxSteps, systemPrompt } = req.body
      if (!providerName || !model || !messages) return sendJSON(res, 400, { error: 'Missing required fields' })

      const provider = getProvider(providerName)
      if (!provider) return sendJSON(res, 400, { error: `Provider "${providerName}" not found` })

      const tools = toolNames ? getToolsByNames(toolNames) : []
      const ac = new AbortController()
      req.on('close', () => ac.abort())

      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'Access-Control-Allow-Origin': '*' })
      const emit = (event, data) => { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) }

      const result = await runAgent({ provider, model, messages, tools, maxSteps: maxSteps ?? 10, signal: ac.signal, systemPrompt, onStep: (step) => emit('step', step) })
      if (result.aborted) emit('done', { aborted: true })
      else emit('done', { final: result.final, steps: result.steps })
      res.end()
    }
  } catch (err) {
    if (!res.headersSent) sendJSON(res, 500, { error: err.message })
  }
}

const PORT = process.env.PORT || 3001
app.listen(PORT, () => {
  const all = listProviders()
  const usable = all.filter(p => p.auth === 'none' || p.configured)
  console.log(`\n  🔄 OmniRouter running at http://localhost:${PORT}`)
  console.log(`  🤖 POST /api/agent/run`)
  console.log(`  🌐 Providers: ${usable.map(p => p.name).join(', ') || 'none'}\n`)
})
