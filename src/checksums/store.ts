import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { relative } from 'node:path'
import { MongoClient } from 'mongodb'
import type { Config } from '../config.ts'

export interface Hashes {
  md5: string
  sha256: string
}

interface ChecksumRecord extends Hashes {
  fingerprint: string
}

export interface ChecksumStore {
  get(path: string, fingerprint: string): Promise<Hashes | undefined>
  put(path: string, record: ChecksumRecord): Promise<void>
  close(): Promise<void>
}

function matching(record: ChecksumRecord | null, fingerprint: string) {
  if (record?.fingerprint !== fingerprint ||
      !/^[a-f0-9]{32}$/.test(record.md5) || !/^[a-f0-9]{64}$/.test(record.sha256)) return
  return { md5: record.md5, sha256: record.sha256 }
}

export function checksumStore(config: Pick<Config, 'mongoUri' | 'mongoDatabase' | 'mongoNamespace' | 'buildsDir'>): ChecksumStore {
  if (config.mongoUri) {
    const client = new MongoClient(config.mongoUri, { serverSelectionTimeoutMS: 2000, socketTimeoutMS: 5000 })
    const collection = client.db(config.mongoDatabase).collection<ChecksumRecord & { _id: string }>('archive_checksums')
    const key = (path: string) => JSON.stringify([config.mongoNamespace, relative(config.buildsDir, path)])
    return {
      async get(path, fingerprint) {
        return matching(await collection.findOne({ _id: key(path), fingerprint }), fingerprint)
      },
      async put(path, record) {
        const _id = key(path)
        await collection.updateOne({ _id }, { $set: record }, { upsert: true })
      },
      close: () => client.close(),
    }
  }

  return {
    async get(path, fingerprint) {
      const contents = await readFile(path + '.ota-hashes.json', 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error
        return ''
      })
      if (!contents) return
      try {
        return matching(JSON.parse(contents), fingerprint)
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
    },
    async put(path, record) {
      const sidecar = path + '.ota-hashes.json'
      const temporary = sidecar + '.' + randomUUID()
      try {
        await writeFile(temporary, JSON.stringify(record) + '\n', { flag: 'wx' })
        await rename(temporary, sidecar)
      } finally {
        await unlink(temporary).catch(error => {
          if (error.code !== 'ENOENT') throw error
        })
      }
    },
    async close() {},
  }
}
