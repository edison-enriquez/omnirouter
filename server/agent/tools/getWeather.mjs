export const getWeather = {
  name: 'getWeather',
  description: 'Obtiene la temperatura actual de una ciudad',
  inputSchema: {
    type: 'object',
    properties: {
      location: { type: 'string', description: 'City name' },
      units: { type: 'string', enum: ['celsius', 'fahrenheit'], description: 'Temperature unit (default: celsius)' },
    },
    required: ['location'],
  },
  async execute(args, { signal } = {}) {
    const temps = {
      'san francisco': { c: 18, f: 64 },
      'buenos aires': { c: 28, f: 82 },
      'madrid': { c: 35, f: 95 },
      'tokyo': { c: 22, f: 72 },
      'london': { c: 15, f: 59 },
      'new york': { c: 25, f: 77 },
      'paris': { c: 20, f: 68 },
      'berlin': { c: 17, f: 63 },
      'sydney': { c: 26, f: 79 },
      'moscow': { c: 10, f: 50 },
    }
    const key = args.location.toLowerCase()
    const match = temps[key]
    if (!match) {
      return { location: args.location, error: 'City not found in simulated data', simulated: true }
    }
    const temp = args.units === 'fahrenheit' ? match.f : match.c
    return {
      location: args.location,
      temperature: temp,
      units: args.units ?? 'celsius',
      simulated: true,
    }
  },
}
