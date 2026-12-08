import { checksumStore } from './checksums/store.ts'
import { prehash } from './checksums/prehash.ts'
import { loadConfig } from './config.ts'

const config = await loadConfig()
const store = checksumStore(config)
const abort = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => abort.abort())
}
try {
  const result = await prehash(config.buildsDir, store, (path, error) => {
    if (error) console.error(path, error)
    else console.log('Hashed', path)
  }, abort.signal)
  console.log(result)
  if (result.failed) process.exitCode = 1
} finally {
  await store.close()
}
