export async function runWithVercelSDK({
  modelName,
  apiKey,
  baseURL,
  messages,
  tools = [],
  maxSteps = 5,
  signal,
}) {
  let sdk, openai, z
  try {
    sdk = await import('ai')
    openai = await import('@ai-sdk/openai')
    z = (await import('zod')).z
  } catch {
    return { error: 'Vercel AI SDK not installed. Install: npm install ai @ai-sdk/openai zod' }
  }

  if (signal?.aborted) return { steps: [], final: null, aborted: true }

  const provider = openai.createOpenAI({
    apiKey,
    baseURL: baseURL || 'https://api.openai.com/v1',
  })

  const vercelTools = {}
  for (const t of tools) {
    const zodSchema = jsonSchemaToZod(t.inputSchema, z)
    vercelTools[t.name] = sdk.tool({
      description: t.description,
      parameters: zodSchema,
      execute: async (args) => {
        if (signal?.aborted) throw new Error('Aborted')
        return t.execute(args, { signal })
      },
    })
  }

  try {
    const result = await sdk.generateText({
      model: provider.chat(modelName),
      messages: messages.map(m => ({
        role: m.role,
        content: m.content,
      })),
      tools: vercelTools,
      maxSteps,
      abortSignal: signal,
    })

    return {
      final: result.text,
      steps: (result.steps || []).map(s => {
        const toolCall = s.toolCalls?.[0]
        return {
          type: toolCall ? 'tool_call' : 'final',
          tool: toolCall?.toolName ?? null,
          args: toolCall?.args ?? null,
          content: s.text,
        }
      }),
      usage: result.usage ?? null,
    }
  } catch (err) {
    if (signal?.aborted) return { steps: [], final: null, aborted: true }
    return { error: err.message }
  }
}

function jsonSchemaToZod(schema, z) {
  if (!schema || !schema.properties) return z.object({})

  const shape = {}
  for (const [key, prop] of Object.entries(schema.properties)) {
    let field

    switch (prop.type) {
      case 'string':
        field = z.string().describe(prop.description ?? '')
        if (prop.enum) field = z.enum(prop.enum)
        break
      case 'number':
        field = z.number().describe(prop.description ?? '')
        break
      case 'integer':
        field = z.number().int().describe(prop.description ?? '')
        break
      case 'boolean':
        field = z.boolean().describe(prop.description ?? '')
        break
      case 'array':
        field = z.array(z.any()).describe(prop.description ?? '')
        break
      default:
        field = z.any().describe(prop.description ?? '')
    }

    if (schema.required?.includes(key)) {
      shape[key] = field
    } else {
      shape[key] = field.optional()
      if (prop.default !== undefined) {
        shape[key] = shape[key].default(prop.default)
      }
    }
  }

  return z.object(shape)
}
