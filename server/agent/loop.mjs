export async function runAgent({
  provider,
  model,
  messages,
  tools = [],
  maxSteps = 10,
  signal,
  systemPrompt = '',
  onStep,
}) {
  if (signal?.aborted) return { steps: [], final: null, aborted: true }

  const startTime = Date.now()
  const systemMsg = buildSystemMessage(tools, systemPrompt)

  const initialMessages = messages[0]?.role === 'system'
    ? [{ role: 'system', content: systemMsg }, ...messages.slice(1)]
    : [{ role: 'system', content: systemMsg }, ...messages]

  const conversation = initialMessages.map(m => ({ ...m }))
  const steps = []
  let totalTokens = { prompt: 0, completion: 0, total: 0 }
  let apiCalls = 0

  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) return { steps, final: null, aborted: true }

    let response
    try {
      response = await provider.chat({
        model,
        messages: conversation,
        stream: false,
        response_format: { type: 'json_object' },
        signal,
      })
      apiCalls++
    } catch (err) {
      if (signal?.aborted) return { steps, final: null, aborted: true }
      steps.push({ type: 'error', step, error: err.message })
      return { steps, final: err.message, error: err }
    }

    const content = typeof response === 'string'
      ? response
      : response?.choices?.[0]?.message?.content ?? response?.content ?? ''

    // Extract usage from response
    if (response?.usage) {
      totalTokens.prompt += response.usage.prompt_tokens ?? 0
      totalTokens.completion += response.usage.completion_tokens ?? 0
      totalTokens.total += response.usage.total_tokens ?? 0
    } else {
      // Estimate tokens from content
      const est = Math.ceil(content.length / 4)
      totalTokens.prompt += est
      totalTokens.completion += est
      totalTokens.total += est * 2
    }

    const parsed = tryParseJSON(content)

    if (!parsed) {
      steps.push({ type: 'final', content, step })
      return {
        steps,
        final: content,
        usage: {
          provider: provider.name ?? 'unknown',
          model: model ?? 'unknown',
          steps: step + 1,
          apiCalls,
          tokens: totalTokens,
          durationMs: Date.now() - startTime,
        },
      }
    }

    if (parsed.tool && parsed.args) {
      const tool = tools.find(t => t.name === parsed.tool)
      if (!tool) {
        conversation.push({ role: 'assistant', content })
        conversation.push({
          role: 'user',
          content: `[Tool result for "${parsed.tool}"]: Tool not found. Available: ${tools.map(t => t.name).join(', ')}`,
        })
        continue
      }

      let result
      try {
        result = await tool.execute(parsed.args, { signal })
      } catch (err) {
        if (signal?.aborted) return { steps, final: null, aborted: true }
        result = { error: err.message }
      }

      const toolStep = {
        type: 'tool_call',
        step,
        tool: parsed.tool,
        args: parsed.args,
        result,
        thought: parsed.thought ?? null,
      }
      steps.push(toolStep)
      onStep?.(toolStep)

      conversation.push({ role: 'assistant', content })
      conversation.push({
        role: 'user',
        content: `[Tool result for "${parsed.tool}"]: ${JSON.stringify(result)}`,
      })
    } else if (parsed.answer !== undefined) {
      const finalStep = { type: 'final', content: String(parsed.answer), step, thought: parsed.thought ?? null }
      steps.push(finalStep)
      onStep?.(finalStep)
      return {
        steps,
        final: String(parsed.answer),
        usage: {
          provider: provider.name ?? 'unknown',
          model: model ?? 'unknown',
          steps: step + 1,
          apiCalls,
          tokens: totalTokens,
          durationMs: Date.now() - startTime,
        },
      }
    } else {
      steps.push({ type: 'final', content: JSON.stringify(parsed), step })
      return {
        steps,
        final: JSON.stringify(parsed),
        usage: {
          provider: provider.name ?? 'unknown',
          model: model ?? 'unknown',
          steps: step + 1,
          apiCalls,
          tokens: totalTokens,
          durationMs: Date.now() - startTime,
        },
      }
    }
  }

  return {
    steps,
    final: `Agent stopped after ${maxSteps} steps without final answer`,
    stopped: true,
    usage: {
      provider: provider.name ?? 'unknown',
      model: model ?? 'unknown',
      steps: maxSteps,
      apiCalls,
      tokens: totalTokens,
      durationMs: Date.now() - startTime,
    },
  }
}

function buildSystemMessage(tools, systemPrompt) {
  let msg = systemPrompt || 'Eres un asistente útil con acceso a herramientas.'
  msg += '\n\nALWAYS respond with valid JSON. Never add text outside the JSON block.'

  if (tools.length === 0) {
    msg += '\n\nYou do not have access to any tools. Just answer the user directly.'
    return msg
  }

  const toolDescriptions = tools.map(t => {
    const props = t.inputSchema?.properties ?? {}
    const required = t.inputSchema?.required ?? []
    const argsHelp = Object.entries(props)
      .map(([k, v]) => {
        const req = required.includes(k) ? ' (required)' : ''
        return `  "${k}" (${v.type}${req}): ${v.description ?? ''}`
      })
      .join('\n')

    return `### ${t.name}\n${t.description}\nParameters:\n${argsHelp || '  none'}`
  }).join('\n\n')

  msg += `\n\nYou have access to these tools:\n\n${toolDescriptions}\n\n`
  msg += 'To use a tool, respond with JSON:\n'
  msg += '{"thought": "...", "tool": "tool_name", "args": {"param": "value"}}\n\n'
  msg += 'To give final answer:\n'
  msg += '{"thought": "...", "answer": "your response"}'

  return msg
}

function tryParseJSON(str) {
  if (!str) return null

  const jsonMatch = str.trim().match(/\{[\s\S]*\}/)
  const target = jsonMatch ? jsonMatch[0] : str.trim()

  try {
    const parsed = JSON.parse(target)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}
