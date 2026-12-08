import { open } from 'yauzl'

export const metadataLimit = 256 * 1024

export function completeZip(path: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    open(path, { lazyEntries: true }, (error, zip) => {
      if (error && (error as NodeJS.ErrnoException).code) return reject(error)
      zip?.close()
      resolve(Boolean(zip))
    })
  })
}

export function archiveProperties(path: string): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    open(path, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error)
      const files = new Map<string, string>()
      const names = new Set(['system/build.prop', 'META-INF/com/android/metadata'])
      zip.on('error', error => { zip.close(); reject(error) })
      zip.on('end', () => resolve(files))
      zip.on('entry', entry => {
        if (!names.has(entry.fileName) || entry.uncompressedSize > metadataLimit) {
          zip.readEntry()
          return
        }
        zip.openReadStream(entry, (error, stream) => {
          if (error || !stream) { zip.close(); reject(error); return }
          const chunks: Buffer[] = []
          stream.on('error', error => { zip.close(); reject(error) })
          stream.on('data', (chunk: Buffer) => chunks.push(chunk))
          stream.on('end', () => {
            files.set(entry.fileName, Buffer.concat(chunks).toString('utf8'))
            if (files.size === names.size) { zip.close(); resolve(files) }
            else zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}
