import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { buildFromMetadata, checksum } from '../build.ts'
import type { Build } from '../build.ts'
import { archiveProperties, metadataLimit } from './archive.ts'

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

export async function resolveBuildFile(root: string, segments: string[]) {
  if (segments.some(segment => !segment || segment.startsWith('.') || /[\\/\0]/.test(segment))) return
  const candidate = resolve(root, ...segments)
  try {
    const canonicalRoot = await realpath(root)
    const canonicalFile = await realpath(candidate)
    if (canonicalFile !== join(canonicalRoot, ...segments) || !(await lstat(canonicalFile)).isFile()) return
    return canonicalFile
  } catch (error) {
    if (!missing(error) && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error
  }
}

async function optionalText(path: string) {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > metadataLimit) return ''
    const file = await open(path, 'r')
    try {
      const buffer = Buffer.alloc(metadataLimit + 1)
      const { bytesRead } = await file.read(buffer)
      return bytesRead > metadataLimit ? '' : buffer.subarray(0, bytesRead).toString('utf8')
    } finally {
      await file.close()
    }
  } catch (error) {
    if (missing(error)) return ''
    throw error
  }
}

async function checksums(path: string, filename: string, sha = true) {
  let md5 = checksum(await optionalText(path + '.md5sum'), filename, 32, true)
  let sha256 = sha ? checksum(await optionalText(path + '.sha256sum'), filename, 64, true) : ''
  const md5Hash = md5 ? undefined : createHash('md5')
  const shaHash = sha && !sha256 ? createHash('sha256') : undefined
  if (md5Hash || shaHash) {
    for await (const chunk of createReadStream(path)) {
      md5Hash?.update(chunk)
      shaHash?.update(chunk)
    }
    md5 ||= md5Hash?.digest('hex') ?? ''
    sha256 ||= shaHash?.digest('hex') ?? ''
  }
  return { md5, sha256 }
}

async function* archives(directory: string): AsyncGenerator<string> {
  try {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) yield* archives(path)
      else if (entry.isFile() && entry.name.endsWith('.zip')) yield path
    }
  } catch (error) {
    if (!missing(error)) throw error
  }
}

const urlPath = (root: string, file: string) =>
  '/builds/' + relative(root, file).split(sep).map(encodeURIComponent).join('/')

export async function localBuilds(root: string, warn: (error: unknown) => void) {
  const builds: Build[] = []
  if ((await lstat(join(root, 'full')).catch(error => {
    if (!missing(error)) throw error
  }))?.isSymbolicLink()) return builds

  for await (const path of archives(join(root, 'full'))) {
    try {
      const file = await lstat(path)
      const filename = path.split(sep).at(-1)!
      const embedded = await archiveProperties(path).catch(() => new Map<string, string>())
      const prop = embedded.get('system/build.prop') || await optionalText(path + '.prop')
      const metadata = embedded.get('META-INF/com/android/metadata') || await optionalText(path + '.metadata')
      const changes = await localChangelog(root, path)
      const build = buildFromMetadata({
        source: 'local', filename, size: file.size, url: urlPath(root, path), changes,
        md5: '', sha256: '',
      }, prop, metadata, Math.floor(file.mtimeMs / 1000))
      if (build) builds.push({ ...build, ...await checksums(path, filename) })
    } catch (error) {
      warn(error)
    }
  }
  return builds
}

async function localChangelog(root: string, zip: string) {
  for (const extension of ['txt', 'html']) {
    const candidate = zip.slice(0, -3) + extension
    if (await resolveBuildFile(root, relative(root, candidate).split(sep))) return urlPath(root, candidate)
  }
  return ''
}

export async function localDelta(root: string, source: Build, target: string) {
  const filename = `${source.incremental}-${target}.zip`
  const path = await resolveBuildFile(root, ['delta', filename])
  if (!path) return
  const info = await lstat(path)
  return {
    date_created_unix: Math.floor(info.mtimeMs / 1000),
    filename,
    download_url: urlPath(root, join(root, 'delta', filename)),
    api_level: source.sdk,
    md5sum: (await checksums(path, filename, false)).md5,
    incremental: target,
  }
}
