import { runAgent, runWithVercelSDK, getToolsByNames, listTools } from '../agent/index.mjs'

export function registerAgentRoutes(app, { getProvider }) {
  app.post('/api/agent/run', async (req, res) => {
    try {
      const { provider: providerName, model, messages, tools: toolNames, maxSteps, systemPrompt } = req.body

      if (!providerName || !model || !messages) {
        return res.status(400).json({ error: 'Missing required fields: provider, model, messages' })
      }

      const provider = getProvider(providerName)
      if (!provider) {
        return res.status(400).json({ error: `Provider "${providerName}" not found` })
      }

      const tools = toolNames ? getToolsByNames(toolNames) : []
      const timeout = AbortSignal.timeout?.('timeout' in req.body ? req.body.timeout : 60000)
      const signal = req.signal ? AbortSignal.any([req.signal, timeout].filter(Boolean)) : timeout

      const result = await runAgent({
        provider,
        model,
        messages,
        tools,
        maxSteps: maxSteps ?? 10,
        signal,
        systemPrompt,
      })

      res.json(result)
    } catch (err) {
      res.status(500).json({ error: err.message })
    }
  })

  app.post('/api/agent/run/vercel', async (req, res) => {
    try {
      const { modelName, apiKey, baseURL, messages, tools: toolNames, maxSteps } = req.body

      if (!modelName || !apiKey || !messages) {
        return res.status(400).json({ error: 'Missing required fields: modelName, apiKey, messages' })
      }

      const tools = toolNames ? getToolsByNames(toolNames) : []
      const signal = req.signal ?? null

      const result = await runWithVercelSDK({
        modelName,
        apiKey,
        baseURL,
        messages,
        tools,
        maxSteps: maxSteps ?? 5,
        signal,
      })

      res.json(result)
    } catch (err) {
      res.status(500).json({ error: err.message })
    }
  })

  app.post('/api/agent/stream', async (req, res) => {
    try {
      const { provider: providerName, model, messages, tools: toolNames, maxSteps, systemPrompt } = req.body

      if (!providerName || !model || !messages) {
        return res.status(400).json({ error: 'Missing required fields: provider, model, messages' })
      }

      const provider = getProvider(providerName)
      if (!provider) {
        return res.status(400).json({ error: `Provider "${providerName}" not found` })
      }

      const tools = toolNames ? getToolsByNames(toolNames) : []

      res.setHeader('Content-Type', 'text/event-stream')
      res.setHeader('Cache-Control', 'no-cache')
      res.setHeader('Connection', 'keep-alive')

      const ac = new AbortController()
      req.on('close', () => ac.abort())

      const signal = ac.signal
      const timeout = setTimeout(() => ac.abort(), 120000)

      const emit = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }

      const originalRun = runAgent
      const result = await runAgent({
        provider,
        model,
        messages,
        tools,
        maxSteps: maxSteps ?? 10,
        signal,
        systemPrompt,
        onStep: (step) => emit('step', step),
      })

      clearTimeout(timeout)

      if (result.aborted) {
        emit('done', { aborted: true })
      } else {
        emit('done', { final: result.final, steps: result.steps })
      }

      res.end()
    } catch (err) {
      if (!res.headersSent) res.status(500).json({ error: err.message })
      res.end()
    }
  })

  app.get('/api/agent/tools', (req, res) => {
    res.json({ tools: listTools() })
  })
}
