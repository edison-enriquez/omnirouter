import { getWeather, calculator, search, codeRunner, getTime } from './tools/index.mjs'

const BUILTIN_TOOLS = {
  getWeather,
  calculator,
  search,
  codeRunner,
  getTime,
}

export function getTool(name) {
  return BUILTIN_TOOLS[name] ?? null
}

export function listTools() {
  return Object.values(BUILTIN_TOOLS).map(t => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }))
}

export function getToolsByNames(names) {
  if (!names) return Object.values(BUILTIN_TOOLS)
  if (names.length === 0) return []
  return names.map(name => {
    const tool = BUILTIN_TOOLS[name]
    if (!tool) throw new Error(`Tool "${name}" not found. Available: ${Object.keys(BUILTIN_TOOLS).join(', ')}`)
    return tool
  })
}
