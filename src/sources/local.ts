import { lstat, realpath } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import { buildFromMetadata } from '../build.ts'
import type { Build } from '../build.ts'
import { availableHashes, fingerprint, isMissing, optionalText } from '../checksums/archive.ts'
import { zipFiles } from '../checksums/prehash.ts'
import type { ChecksumStore } from '../checksums/store.ts'
import { archiveProperties, completeZip } from './archive.ts'
import { readCatalogCache, writeCatalogCache } from './catalog-cache.ts'
import type { CachedBuild } from './catalog-cache.ts'

export async function resolveBuildFile(root: string, segments: string[]) {
  if (segments.some(segment => !segment || segment.startsWith('.') || /[\\/\0]/.test(segment))) return
  const candidate = resolve(root, ...segments)
  try {
    const canonicalRoot = await realpath(root)
    const canonicalFile = await realpath(candidate)
    if (canonicalFile !== join(canonicalRoot, ...segments) || !(await lstat(canonicalFile)).isFile()) return
    return canonicalFile
  } catch (error) {
    if (!isMissing(error) && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error
  }
}

const urlPath = (root: string, file: string) =>
  '/builds/' + relative(root, file).split(sep).map(encodeURIComponent).join('/')

const catalogBatchSize = 8

async function inputRevision(path: string, zipRevision: string) {
  const stem = path.slice(0, -3)
  const files = [path + '.prop', path + '.metadata', path + '.md5sum', path + '.sha256sum',
    path + '.ota-hashes.json', stem + 'txt', stem + 'html']
  const companions = await Promise.all(files.map(async file => {
    try {
      return fingerprint(await lstat(file, { bigint: true }))
    } catch (error) {
      if (!isMissing(error)) throw error
      return ''
    }
  }))
  return JSON.stringify([zipRevision, ...companions])
}

async function localBuild(
  root: string, path: string, store: ChecksumStore, save: boolean, cached?: CachedBuild,
) {
  const file = await lstat(path, { bigint: true })
  if (!file.isFile()) return
  const revision = fingerprint(file)
  const inputs = save ? await inputRevision(path, revision) : ''
  if (cached?.revision === inputs && cached.build?.source === 'local') return cached
  const { md5 = '', sha256 = '' } = await availableHashes(path, store, revision)
  if (!md5 && !sha256) return
  const filename = basename(path)
  const embedded = await archiveProperties(path)
  const [prop, metadata, changes] = await Promise.all([
    embedded.get('system/build.prop') || optionalText(path + '.prop'),
    embedded.get('META-INF/com/android/metadata') || optionalText(path + '.metadata'),
    localChangelog(root, path),
  ])
  const build = buildFromMetadata({
    source: 'local', filename, size: Number(file.size), url: urlPath(root, path), changes,
    md5, sha256,
  }, prop, metadata, Number(file.mtimeMs / 1000n))
  if (build && fingerprint(await lstat(path, { bigint: true })) === revision) return { revision: inputs, build }
}

export function localBuildSource(
  root: string, store: ChecksumStore, warn: (error: unknown) => void, cachePath?: string,
) {
  let saved: Map<string, CachedBuild> | undefined
  return async () => {
    if (cachePath) saved ??= await readCatalogCache(cachePath, warn)
    const next = new Map<string, CachedBuild>()
    const builds: Build[] = []
    const pending: Promise<void | { path: string; entry: CachedBuild }>[] = []
    const collect = async () => {
      for (const result of await Promise.all(pending.splice(0))) {
        if (!result) continue
        const { path, entry } = result
        builds.push(entry.build)
        if (cachePath && entry.build.md5 && entry.build.sha256) next.set(path, entry)
      }
    }
    for await (const path of zipFiles(join(root, 'full'))) {
      pending.push(localBuild(root, path, store, Boolean(cachePath), saved?.get(path))
        .then(entry => { if (entry) return { path, entry } })
        .catch(error => { if (!isMissing(error)) warn(error) }))
      if (pending.length === catalogBatchSize) await collect()
    }
    await collect()
    if (cachePath && (next.size !== saved?.size || [...next].some(([path, entry]) => saved?.get(path) !== entry))) {
      try {
        await writeCatalogCache(cachePath, next)
        saved = next
      } catch (error) {
        warn(error)
      }
    }
    return builds
  }
}

async function localChangelog(root: string, zip: string) {
  for (const extension of ['txt', 'html']) {
    const candidate = zip.slice(0, -3) + extension
    if (await resolveBuildFile(root, relative(root, candidate).split(sep))) return urlPath(root, candidate)
  }
  return ''
}

export async function localDelta(root: string, source: Build, target: string, store: ChecksumStore) {
  const filename = `${source.incremental}-${target}.zip`
  const path = await resolveBuildFile(root, ['delta', filename])
  if (!path) return
  const info = await lstat(path, { bigint: true })
  const { md5 } = await availableHashes(path, store, fingerprint(info))
  if (!md5 || !await completeZip(path)) return
  return {
    date_created_unix: Number(info.mtimeMs / 1000n),
    filename,
    download_url: urlPath(root, join(root, 'delta', filename)),
    api_level: source.sdk,
    md5sum: md5,
    incremental: target,
  }
}

export async function readyDownload(path: string, store: ChecksumStore) {
  try {
    const revision = fingerprint(await lstat(path, { bigint: true }))
    const { md5, sha256 } = await availableHashes(path, store, revision)
    return Boolean(md5 || sha256) && await completeZip(path) &&
      revision === fingerprint(await lstat(path, { bigint: true }))
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
}
