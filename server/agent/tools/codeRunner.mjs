import vm from 'node:vm'

export const codeRunner = {
  name: 'codeRunner',
  description: 'Executes JavaScript code in a sandboxed environment and returns the output',
  inputSchema: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'JavaScript code to execute' },
      timeout: { type: 'number', description: 'Execution timeout in ms (default: 3000)' },
    },
    required: ['code'],
  },
  async execute(args, { signal } = {}) {
    const code = args.code.trim()
    const timeout = Math.min(args.timeout ?? 3000, 10000)

    const logs = []
    const mockConsole = {
      log: (...args) => logs.push(args.map(String).join(' ')),
      warn: (...args) => logs.push('[warn] ' + args.map(String).join(' ')),
      error: (...args) => logs.push('[error] ' + args.map(String).join(' ')),
    }

    try {
      const result = vm.runInNewContext(code, {
        console: mockConsole,
        Math,
        JSON,
        parseInt,
        parseFloat,
        isNaN,
        isFinite,
        Array,
        Object,
        String,
        Number,
        Boolean,
        Date,
        RegExp,
        Map,
        Set,
        Promise,
        setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, timeout)),
      }, { timeout })

      return {
        result: result === undefined ? null : result,
        logs,
        code,
      }
    } catch (err) {
      return {
        error: err.message,
        logs,
        code,
      }
    }
  },
}
