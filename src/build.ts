import { createHash } from 'node:crypto'

export interface Build {
  device: string
  version: string
  channel: string
  incremental: string
  timestamp: number
  sdk: string
  patchLevel: string
  propertyFiles: string
  filename: string
  size: number
  url: string
  changes: string
  md5: string
  sha256: string
  source: 'local' | 'github'
}

export type BuildSource = () => Promise<Build[]>

export function properties(contents = '') {
  const entries = new Map<string, string>()
  for (const line of contents.split(/\r\n?|\n/)) {
    const separator = line.indexOf('=')
    const key = line.slice(0, separator).trim()
    if (separator > 0 && key && !key.startsWith('#')) {
      entries.set(key, line.slice(separator + 1).trim())
    }
  }
  return entries
}

export function checksum(contents: string, filename: string, length: number, singleFile = false) {
  for (const line of contents.trim().split(/\r?\n/)) {
    const [, hash, name] = /^(\S+)(?:\s+(.+))?$/.exec(line.trim()) ?? []
    if (hash?.length !== length || !/^[a-f0-9]+$/i.test(hash)) continue
    if (name?.replace(/^\*/, '') === filename || (!name && singleFile)) return hash.toLowerCase()
  }
  return ''
}

export function httpUrl(value: string) {
  const url = URL.parse(value)
  return url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
    ? value : ''
}

export function buildFromMetadata(
  asset: Pick<Build, 'filename' | 'size' | 'url' | 'changes' | 'md5' | 'sha256' | 'source'>,
  propText: string,
  metadataText: string,
  fallbackTimestamp: number,
): Build | undefined {
  const match = /^(\w+)-(\d+(?:\.\d+)*)-(\d{8})(?:_\d+)?-([\w+]+)-([\w]+)(?:-([\w]+))?(?:-signed)?\.zip$/i.exec(asset.filename)
  const [, brand = '', version = '', date = '', release = '', model = '', suffix = ''] = match ?? []
  const prop = properties(propText)
  const metadata = properties(metadataText)
  const device = prop.get('ro.lineage.device') || prop.get('ro.cm.device') ||
    (brand.toLowerCase() === 'cm' && suffix && suffix !== 'signed' ? suffix : model) ||
    metadata.get('pre-device')?.split(',')[0]?.trim()
  const romVersion = version || prop.get('ro.lineage.build.version') || prop.get('ro.cm.build.version')
  if (!device || !romVersion) return

  let channel = (prop.get('ro.lineage.releasetype') || release.replace(/\d/g, '') || 'stable').toLowerCase()
  const [major = 0, minor = 0] = romVersion.split('.').map(Number)
  if (brand === 'cm' || (brand === 'lineage' && (major < 14 || (major === 14 && minor < 1)))) {
    if (channel === 'experimental') channel = 'snapshot'
    if (channel === 'unofficial') channel = 'nightly'
  }

  const filenameTimestamp = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T00:00:00+14:00`) / 1000
  const preferred = prop.get('ro.build.date.utc') || metadata.get('post-timestamp')
  const timestamp = Number(preferred ?? (asset.source === 'local' && Number.isFinite(filenameTimestamp)
    ? filenameTimestamp : fallbackTimestamp))
  return {
    ...asset,
    url: (asset.source === 'local' && httpUrl(prop.get('ro.build.ota.url') ?? '')) || asset.url,
    device, version: romVersion, channel,
    timestamp: Number.isSafeInteger(timestamp) ? timestamp : fallbackTimestamp,
    incremental: prop.get('ro.build.version.incremental') || metadata.get('post-build-incremental') || '',
    sdk: prop.get('ro.build.version.sdk') || metadata.get('post-sdk-level') || '',
    patchLevel: prop.get('ro.build.version.security_patch') || metadata.get('post-security-patch-level') || '',
    propertyFiles: metadata.get('ota-property-files') || '',
  }
}

export function publicUrl(path: string, base: string) {
  return path.startsWith('/') ? base + path : path
}

export function legacyBuild(build: Build, base: string) {
  return {
    incremental: build.incremental,
    api_level: build.sdk,
    url: publicUrl(build.url, base),
    timestamp: build.timestamp,
    md5sum: build.md5,
    changes: publicUrl(build.changes, base),
    channel: build.channel,
    filename: build.filename,
    romtype: build.channel,
    datetime: build.timestamp,
    version: build.version,
    id: createHash('sha256').update(`${build.timestamp}${build.device}${build.sdk}`).digest('hex'),
    size: build.size,
  }
}

export function modernBuild(build: Build, base: string) {
  return {
    datetime: build.timestamp,
    files: [{
      filename: build.filename,
      os_patch_level: build.patchLevel,
      os_sdk_level: Number(build.sdk) || 0,
      ota_property_files: build.propertyFiles,
      sha256: build.sha256,
      size: build.size,
      url: publicUrl(build.url, base),
    }],
    type: build.channel,
    version: build.version,
  }
}
