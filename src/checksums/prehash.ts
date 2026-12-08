import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { generateHashes, isMissing } from './archive.ts'
import type { ChecksumStore } from './store.ts'

export async function* zipFiles(directory: string, recursive = true): AsyncGenerator<string> {
  try {
    if (!(await lstat(directory)).isDirectory()) return
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory() && recursive) yield* zipFiles(path)
      else if (entry.isFile() && entry.name.endsWith('.zip')) yield path
    }
  } catch (error) {
    if (!isMissing(error)) throw error
  }
}

export async function prehash(
  root: string,
  store: ChecksumStore,
  report: (path: string, error?: unknown) => void,
  signal?: AbortSignal,
) {
  const result = { generated: 0, reused: 0, pending: 0, failed: 0 }
  for (const scope of ['full', 'delta']) {
    for await (const path of zipFiles(join(root, scope), scope === 'full')) {
      signal?.throwIfAborted()
      try {
        const generated = await generateHashes(path, store, signal)
        if (generated) {
          result.generated++
          report(path)
        } else if (generated === false) result.reused++
        else result.pending++
      } catch (error) {
        signal?.throwIfAborted()
        if (isMissing(error)) continue
        result.failed++
        report(path, error)
      }
    }
  }
  return result
}

export function schedulePrehash(
  root: string,
  store: ChecksumStore,
  interval: number,
  report: (path: string, error?: unknown) => void,
) {
  const abort = new AbortController()
  let active: Promise<unknown> | undefined
  const run = () => {
    active = prehash(root, store, report, abort.signal).catch(error => {
      if (!abort.signal.aborted) report(root, error)
    }).finally(() => {
      if (!abort.signal.aborted) timer = setTimeout(run, interval)
    })
  }
  let timer = setTimeout(run, 0)
  return async () => {
    clearTimeout(timer)
    abort.abort()
    await active
  }
}
