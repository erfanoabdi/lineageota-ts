import { checksumStore } from './checksums/store.ts'
import { prehash, schedulePrehash } from './checksums/prehash.ts'
import { loadConfig } from './config.ts'

const config = await loadConfig()
const store = checksumStore(config)
const abort = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => abort.abort())
}
const report = (path: string, error?: unknown) => {
  if (error) console.error(path, error)
  else console.log('Hashed', path)
}
try {
  if (process.argv.includes('--watch')) {
    if (!config.hashInterval) throw new Error('Set a positive LINEAGEOTA_HASH_INTERVAL for --watch')
    const stop = schedulePrehash(config.buildsDir, store, config.hashInterval, report)
    await new Promise<void>(resolve => abort.signal.addEventListener('abort', () => resolve(), { once: true }))
    await stop()
  } else {
    const result = await prehash(config.buildsDir, store, report, abort.signal)
    console.log(result)
    if (result.failed) process.exitCode = 1
  }
} finally {
  await store.close()
}
