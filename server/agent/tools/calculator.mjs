import vm from 'node:vm'

export const calculator = {
  name: 'calculator',
  description: 'Evaluates a mathematical expression and returns the result',
  inputSchema: {
    type: 'object',
    properties: {
      expression: { type: 'string', description: 'Math expression to evaluate, e.g. "15 * 27 + 42"' },
    },
    required: ['expression'],
  },
  async execute(args, { signal } = {}) {
    const expression = args.expression.trim()

    const allowed = /^[\d\s+\-*/().,%^]+$/
    if (!allowed.test(expression)) {
      return { error: 'Expression contains disallowed characters', expression }
    }

    try {
      const result = vm.runInNewContext(`Math.pow = Math.pow; ${expression}`, { Math })
      return { expression, result }
    } catch (err) {
      return { error: `Evaluation error: ${err.message}`, expression }
    }
  },
}
