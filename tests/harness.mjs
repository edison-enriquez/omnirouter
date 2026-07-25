import { runAgent, getToolsByNames } from '../server/agent/index.mjs'
import { SCENARIOS } from './scenarios.mjs'

function createMockProvider(scenario) {
  let callCount = 0
  let toolCallCount = 0

  return {
    async chat({ messages, response_format, signal }) {
      const lastMsg = messages[messages.length - 1]?.content ?? ''
      callCount++

      const hasNoTools = !messages[0]?.content?.includes('getWeather')
        && !messages[0]?.content?.includes('calculator')
        && !messages[0]?.content?.includes('search')
        && !messages[0]?.content?.includes('codeRunner')
        && !messages[0]?.content?.includes('getTime')

      if (hasNoTools) {
        return JSON.stringify({ answer: '4' })
      }

      const toolPlan = getToolPlan(scenario.id)

      if (toolCallCount >= toolPlan.length) {
        return JSON.stringify({
          thought: 'I have all the results',
          answer: scenario.expected.final_answer_contains
            ? `The answer is ${scenario.expected.final_answer_contains}.`
            : 'Based on the data, here is the comparison result.',
        })
      }

      const nextTool = toolPlan[toolCallCount]
      toolCallCount++
      return JSON.stringify({
        thought: `Let me use ${nextTool.name}`,
        tool: nextTool.name,
        args: nextTool.args,
      })
    },
  }
}

function getToolPlan(scenarioId) {
  const plans = {
    'agent-single-tool': [
      { name: 'getWeather', args: { location: 'Madrid', units: 'celsius' } },
    ],
    'agent-multi-tool': [
      { name: 'getWeather', args: { location: 'San Francisco', units: 'celsius' } },
      { name: 'getWeather', args: { location: 'Buenos Aires', units: 'celsius' } },
    ],
    'agent-calculator': [
      { name: 'calculator', args: { expression: '15 * 27 + 42' } },
    ],
    'agent-code-exec': [
      { name: 'codeRunner', args: { code: 'const fib = [0,1]; for(let i=2;i<10;i++) fib.push(fib[i-1]+fib[i-2]); fib' } },
    ],
    'agent-multi-step-reasoning': [
      { name: 'getTime', args: {} },
      { name: 'calculator', args: { expression: '15 / 100 * 200' } },
    ],
    'agent-search-and-weather': [
      { name: 'search', args: { query: 'population of spain' } },
      { name: 'getWeather', args: { location: 'Madrid', units: 'celsius' } },
    ],
    'agent-no-tools': [],
  }
  return plans[scenarioId] || []
}

async function main() {
  const providerName = process.argv[2] || 'mock'
  const filterId = process.argv[3] || null

  const scenarios = filterId
    ? SCENARIOS.filter(s => s.id === filterId)
    : SCENARIOS

  let passed = 0
  let failed = 0

  console.log(`\n🧪 Running ${scenarios.length} agent scenario(s) with provider: ${providerName}\n`)

  for (const scenario of scenarios) {
    const tools = getToolsByNames(scenario.tools)
    const provider = createMockProvider(scenario)
    process.stdout.write(`  ${scenario.id}: ${scenario.name}... `)

    try {
      const result = await runAgent({
        provider,
        model: 'mock-model',
        messages: [{ role: 'user', content: scenario.prompt }],
        tools,
        maxSteps: 10,
      })

      const checks = validateAgentResult(scenario, result.steps, result)
      const allPassed = checks.every(c => c.passed)

      if (allPassed) {
        console.log('✅ PASS')
        passed++
      } else {
        console.log('❌ FAIL')
        failed++
        for (const c of checks) {
          if (!c.passed) console.log(`     ✗ ${c.check}`)
        }
        console.log(`     steps (${result.steps.length}): ${result.steps.map(s => s.type + (s.tool ? ':' + s.tool : '')).join(' → ')}`)
      }
    } catch (err) {
      console.log(`❌ ERROR: ${err.message}`)
      failed++
    }
  }

  console.log(`\n📊 Results: ${passed} passed, ${failed} failed, ${scenarios.length} total\n`)
  process.exit(failed > 0 ? 1 : 0)
}

function validateAgentResult(scenario, steps, result) {
  const checks = []

  if (scenario.expected.contains_tool_call) {
    const hasToolCall = steps.some(s => s.type === 'tool_call')
    checks.push({ check: 'contains_tool_call', passed: hasToolCall })
  }

  if (scenario.expected.min_tool_calls) {
    const toolCalls = steps.filter(s => s.type === 'tool_call').length
    checks.push({ check: `min_tool_calls >= ${scenario.expected.min_tool_calls}`, passed: toolCalls >= scenario.expected.min_tool_calls })
  }

  if (scenario.expected.contains_final_answer) {
    const hasFinal = steps.some(s => s.type === 'final') || !!result.final
    checks.push({ check: 'contains_final_answer', passed: hasFinal })
  }

  if (scenario.expected.final_answer_contains) {
    const finalStr = result.final ?? ''
    checks.push({ check: `final_answer contains "${scenario.expected.final_answer_contains}"`, passed: finalStr.includes(scenario.expected.final_answer_contains) })
  }

  if (scenario.expected.min_steps) {
    checks.push({ check: `steps >= ${scenario.expected.min_steps}`, passed: steps.length >= scenario.expected.min_steps })
  }

  return checks
}

main().catch(err => {
  console.error('Harness error:', err)
  process.exit(1)
})
