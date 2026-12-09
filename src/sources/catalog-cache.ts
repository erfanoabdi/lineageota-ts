import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { Build } from '../build.ts'
import { isMissing } from '../checksums/archive.ts'

export interface CachedBuild {
  revision: string
  build: Build
}

export async function readCatalogCache(path: string, warn: (error: unknown) => void) {
  try {
    const data = JSON.parse(await readFile(path, 'utf8')) as { version: number; entries: [string, CachedBuild][] }
    if (data.version === 1 && Array.isArray(data.entries)) return new Map(data.entries)
  } catch (error) {
    if (!isMissing(error)) warn(error)
  }
  return new Map<string, CachedBuild>()
}

export async function writeCatalogCache(path: string, entries: Map<string, CachedBuild>) {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify({ version: 1, entries: [...entries] }), { mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}
