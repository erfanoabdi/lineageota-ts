import { buildFromMetadata, checksum } from '../build.ts'
import type { Build } from '../build.ts'
import type { Config } from '../config.ts'
import { metadataLimit } from './archive.ts'

interface Asset {
  name: string
  browser_download_url: string
  updated_at: string
  size: number
  digest?: string | null
}

interface Release {
  draft: boolean
  published_at: string
  assets: Asset[]
}

function downloadUrl(asset: Asset) {
  const url = URL.parse(asset.browser_download_url)
  if (!url || url.origin !== 'https://github.com' || !url.pathname.includes('/releases/download/')) {
    throw new Error('Invalid GitHub release asset URL')
  }
  return url.href
}

async function assetText(asset: Asset | undefined, request: typeof fetch) {
  if (!asset || asset.size > metadataLimit) return ''
  const response = await request(downloadUrl(asset), { signal: AbortSignal.timeout(15_000) })
  if (!response.ok || !response.body) throw new Error(`Could not download GitHub asset ${asset.name}`)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks).toString('utf8')
      size += value.length
      if (size > metadataLimit) {
        await reader.cancel()
        return ''
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

async function releaseBuild(release: Release, request: typeof fetch) {
  const assets = release.assets
  const zip = assets.filter(asset => /\.zip$/i.test(asset.name)).sort((a, b) => b.size - a.size)[0]
  if (!zip) return
  const find = (...names: string[]) => names.map(name => assets.find(asset => asset.name === name)).find(Boolean)
  const stem = zip.name.slice(0, -4)
  const changelog = find(stem + '.html', stem + '.txt') ??
    assets.find(asset => /\.html$/i.test(asset.name))
  const [prop, metadata] = await Promise.all([
    assetText(find(zip.name + '.prop', 'build.prop') ?? assets.find(asset => asset.name.endsWith('.prop')), request),
    assetText(find(zip.name + '.metadata', 'metadata'), request),
  ])

  const findChecksum = async (extension: string, length: number) => {
    const exact = find(zip.name + extension)
    const candidates = [exact, ...assets.filter(asset => asset !== exact && asset.name.endsWith(extension))]
    for (const asset of candidates) {
      const value = checksum(await assetText(asset, request), zip.name, length, Boolean(asset && asset === exact))
      if (value) return value
    }
    return ''
  }
  const digest = /^sha256:([\da-f]{64})$/i.exec(zip.digest ?? '')?.[1]?.toLowerCase()
  const [md5, sha256] = await Promise.all([
    findChecksum('.md5sum', 32),
    digest || findChecksum('.sha256sum', 64),
  ])

  return buildFromMetadata({
    source: 'github', filename: zip.name, size: zip.size, url: downloadUrl(zip),
    changes: changelog ? downloadUrl(changelog) : '', md5, sha256,
  }, prop, metadata, Math.floor((Date.parse(zip.updated_at) || Date.parse(release.published_at) || 0) / 1000))
}

export async function githubBuilds(
  repository: string,
  config: Pick<Config, 'githubToken' | 'maxReleases' | 'oldestRelease'>,
  request = fetch,
) {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'lineageota-ts',
  }
  if (config.githubToken) headers.Authorization = `Bearer ${config.githubToken}`
  const builds: Build[] = []
  let remaining = config.maxReleases || Infinity
  for (let page = 1; remaining > 0; page++) {
    const url = `https://api.github.com/repos/${repository}/releases?per_page=100&page=${page}`
    const response = await request(url, { headers, signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} for ${repository}`)
    const releases = await response.json() as Release[]
    for (const release of releases.slice(0, remaining)) {
      remaining--
      if (release.draft || Date.parse(release.published_at) < config.oldestRelease) continue
      const build = await releaseBuild(release, request)
      if (build) builds.push(build)
    }
    if (releases.length < 100) break
  }
  return builds
}
