import { loadConfig } from './config.ts'
import { createApp } from './http/app.ts'

const config = await loadConfig()
const server = createApp(config, true)
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close().catch(error => {
      server.log.error(error)
      process.exitCode = 1
    })
  })
}
await server.listen({ port: config.port, host: config.host })
