// Starts the local OpenCode server that OmniRouter uses for OpenCode Zen free models.
import 'dotenv/config'
import { spawn } from 'node:child_process'

const password = process.env.OPENCODE_SERVER_PASSWORD
if (!password) {
  console.error('OPENCODE_SERVER_PASSWORD is not set in .env')
  process.exit(1)
}
const { hostname, port } = new URL(process.env.OPENCODE_SERVER_URL || 'http://127.0.0.1:4096')

const child = spawn('opencode', ['serve', '--hostname', hostname, '--port', port || '4096'], {
  stdio: 'inherit',
  env: { ...process.env, OPENCODE_SERVER_PASSWORD: password },
})
child.on('error', err => {
  console.error(err.code === 'ENOENT'
    ? 'opencode CLI not found — install it: curl -fsSL https://opencode.ai/install | bash'
    : err.message)
  process.exit(1)
})
child.on('exit', code => process.exit(code ?? 0))
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
