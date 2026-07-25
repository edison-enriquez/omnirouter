export const search = {
  name: 'search',
  description: 'Performs a simulated web search for a query',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Search query' },
      maxResults: { type: 'number', description: 'Max results to return (default: 3)' },
    },
    required: ['query'],
  },
  async execute(args, { signal } = {}) {
    const db = {
      'population of spain': ['Spain population: 47.4 million (2024 est.)'],
      'capital of france': ['Paris is the capital of France.'],
      'distance earth moon': ['The average distance from Earth to the Moon is 384,400 km.'],
      'who wrote romeo and juliet': ['Romeo and Juliet was written by William Shakespeare.'],
      'president of usa': ['The current president of the United States is Joe Biden (as of 2024).'],
      'speed of light': ['The speed of light in vacuum is exactly 299,792,458 m/s.'],
    }

    const key = args.query.toLowerCase()
    let results = db[key] ?? [`No results found for "${args.query}" in simulated search.`]
    const max = args.maxResults ?? 3
    results = results.slice(0, max)

    return {
      query: args.query,
      results: results.map((text, i) => ({ index: i + 1, text })),
      simulated: true,
    }
  },
}
