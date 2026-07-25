export const getTime = {
  name: 'getTime',
  description: 'Gets the current date and time information',
  inputSchema: {
    type: 'object',
    properties: {
      timezone: { type: 'string', description: 'Timezone (e.g. "America/New_York", defaults to UTC)' },
      format: { type: 'string', enum: ['full', 'date', 'time', 'iso'], description: 'Output format (default: full)' },
    },
    required: [],
  },
  async execute(args, { signal } = {}) {
    const format = args.format ?? 'full'
    const tz = args.timezone ?? 'UTC'

    const now = new Date()

    const formatters = {
      full: { dateStyle: 'full', timeStyle: 'long' },
      date: { dateStyle: 'full' },
      time: { timeStyle: 'long' },
      iso: {},
    }

    try {
      const opts = formatters[format] ?? formatters.full
      const locale = 'en-US'

      let formatted
      if (format === 'iso') {
        formatted = now.toISOString()
      } else {
        formatted = new Intl.DateTimeFormat(locale, { ...opts, timeZone: tz }).format(now)
      }

      return {
        datetime: formatted,
        timezone: tz,
        format,
        unix: Math.floor(now.getTime() / 1000),
        iso: now.toISOString(),
        dayOfWeek: now.toLocaleDateString(locale, { weekday: 'long', timeZone: tz }),
        date: now.toLocaleDateString(locale, { ...formatters.date, timeZone: tz }),
      }
    } catch (err) {
      const fallback = now.toISOString()
      return {
        datetime: fallback,
        timezone: 'UTC (fallback)',
        format: 'iso',
        unix: Math.floor(now.getTime() / 1000),
        iso: fallback,
        error: `Invalid timezone "${tz}", using UTC`,
      }
    }
  },
}
