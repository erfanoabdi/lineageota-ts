import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import type { BigIntStats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { basename } from 'node:path'
import { checksum } from '../build.ts'
import { completeZip, metadataLimit } from '../sources/archive.ts'
import type { ChecksumStore, Hashes } from './store.ts'

export function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

export async function optionalText(path: string) {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > metadataLimit) return ''
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const buffer = Buffer.alloc(metadataLimit + 1)
      const { bytesRead } = await file.read(buffer)
      return bytesRead > metadataLimit ? '' : buffer.subarray(0, bytesRead).toString('utf8')
    } finally {
      await file.close()
    }
  } catch (error) {
    if (isMissing(error)) return ''
    throw error
  }
}

export function fingerprint(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

export async function availableHashes(path: string, store: ChecksumStore, revision: string): Promise<Partial<Hashes>> {
  const filename = basename(path)
  const [md5Text, shaText] = await Promise.all([optionalText(path + '.md5sum'), optionalText(path + '.sha256sum')])
  const md5 = checksum(md5Text, filename, 32, true)
  const sha256 = checksum(shaText, filename, 64, true)
  if (md5 && sha256) return { md5, sha256 }
  return await store.get(path, revision) ?? { md5, sha256 }
}

export async function generateHashes(path: string, store: ChecksumStore, signal?: AbortSignal) {
  const info = await lstat(path, { bigint: true })
  if (!info.isFile()) return false
  const revision = fingerprint(info)
  const available = await availableHashes(path, store, revision)
  if (available.md5 && available.sha256) return false
  if (!await completeZip(path)) return

  const md5 = createHash('md5')
  const sha256 = createHash('sha256')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    if (fingerprint(await file.stat({ bigint: true })) !== revision) {
      throw new Error(`Archive changed before hashing: ${path}`)
    }
    const stream = file.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024, signal })
    for await (const chunk of stream) {
      md5.update(chunk)
      sha256.update(chunk)
    }
  } finally {
    await file.close()
  }
  const result = { md5: md5.digest('hex'), sha256: sha256.digest('hex') }
  if (fingerprint(await lstat(path, { bigint: true })) !== revision) {
    throw new Error(`Archive changed while hashing: ${path}`)
  }
  if ((available.md5 && available.md5 !== result.md5) || (available.sha256 && available.sha256 !== result.sha256)) {
    throw new Error(`Checksum sidecar does not match archive: ${path}`)
  }
  await store.put(path, { ...result, fingerprint: revision })
  return true
}
