import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { httpUrl } from './build.ts'

type Setting = string | number | boolean | Record<string, string>
type Settings = Record<string, Setting | undefined>

async function readJson(filename: string, fallback: unknown): Promise<unknown> {
  try {
    return JSON.parse(await readFile(filename, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw new Error(`Could not read ${filename}`, { cause: error })
  }
}

function oldestRelease(value: string) {
  if (!value) return 0
  const relative = /^(\d+) days? ago$/i.exec(value)
  const timestamp = relative ? Date.now() - Number(relative[1]) * 86_400_000 : Date.parse(value)
  if (!Number.isFinite(timestamp)) throw new Error('Invalid OldestGithubRelease')
  return timestamp
}

export async function loadConfig(env = process.env) {
  const raw = await readJson(env.LINEAGEOTA_CONFIG ?? 'lineageota.json', {})
  const settings = (Array.isArray(raw) ? raw[0] ?? {} : raw) as Settings
  if (!settings || typeof settings !== 'object') throw new Error('Invalid lineageota.json settings')
  const seconds = (key: string) => (Number(settings[key]) > 0 ? Number(settings[key]) : 86400) * 1000
  const baseUrl = env.LINEAGEOTA_BASE_PATH?.replace(/\/+$/, '') ?? ''
  if (baseUrl && (!httpUrl(baseUrl) || /[?#]/.test(baseUrl))) {
    throw new Error('LINEAGEOTA_BASE_PATH must be an absolute HTTP(S) URL without a query or fragment')
  }
  const port = Number(env.PORT ?? 3000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT')

  const configuredRepos = settings.DisableGithubBuilds === true
    ? [] : await readJson(env.LINEAGEOTA_GITHUB_CONFIG ?? 'github.json', [])
  if (!Array.isArray(configuredRepos)) throw new Error('github.json must be an array')
  const repositories = configuredRepos.map((entry: unknown) => {
    const name = typeof entry === 'object' && entry !== null && 'name' in entry ? entry.name : undefined
    if (typeof name !== 'string' || !/^[\w-]+\/[\w.-]+$/.test(name) || /\/\.{1,2}$/.test(name)) {
      throw new Error('Each GitHub release source must have a valid owner/repository name')
    }
    return name
  })
  const buildsDir = resolve(env.LINEAGEOTA_BUILDS_DIR ?? 'builds')
  const hashInterval = Number(env.LINEAGEOTA_HASH_INTERVAL ?? 30)
  if (!Number.isSafeInteger(hashInterval) || hashInterval < 0 || hashInterval > 86400) {
    throw new Error('LINEAGEOTA_HASH_INTERVAL must be a whole number from 0 to 86400 seconds')
  }
  const catalogInterval = Number(env.LINEAGEOTA_CATALOG_REFRESH_INTERVAL ?? 1)
  if (!Number.isSafeInteger(catalogInterval) || catalogInterval < 0 || catalogInterval > 86400) {
    throw new Error('LINEAGEOTA_CATALOG_REFRESH_INTERVAL must be a whole number from 0 to 86400 seconds')
  }
  return {
    port,
    host: env.HOST ?? '0.0.0.0',
    baseUrl,
    buildsDir,
    mongoUri: env.MONGODB_URI,
    mongoDatabase: env.MONGODB_DATABASE ?? 'lineageota',
    mongoNamespace: env.LINEAGEOTA_HASH_NAMESPACE ?? buildsDir,
    hashInterval: hashInterval * 1000,
    catalogInterval: catalogInterval * 1000,
    catalogCacheFile: env.LINEAGEOTA_CATALOG_CACHE_FILE || undefined,
    localEnabled: settings.DisableLocalBuilds !== true,
    localTtl: settings.EnableLocalCache === true ? seconds('LocalCacheTimeout') : 0,
    githubTtl: settings.EnableGithubCache === false ? 0 : seconds('GithubCacheTimeout'),
    repositories: [...new Set(repositories)],
    githubToken: env.GITHUB_TOKEN,
    maxReleases: Math.max(0, Math.floor(Number(settings.MaxGithubReleasesPerRepo) || 0)),
    oldestRelease: oldestRelease(String(settings.OldestGithubRelease ?? '')),
    brand: String(settings.BrandName || 'LineageOTA'),
    deviceNames: settings.DeviceNames ?? {},
    deviceVendors: settings.DeviceVendors ?? {},
    localHome: httpUrl(String(settings.LocalHomeURL ?? '')),
    githubHome: httpUrl(String(settings.GithubHomeURL ?? '')),
  }
}

export type Config = Awaited<ReturnType<typeof loadConfig>>
