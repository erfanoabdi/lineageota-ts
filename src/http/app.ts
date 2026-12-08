import staticFiles from '@fastify/static'
import Fastify from 'fastify'
import type { FastifyRequest } from 'fastify'
import { basename, dirname, extname } from 'node:path'
import { legacyBuild, modernBuild, publicUrl } from '../build.ts'
import { cacheSource, catalog } from '../catalog.ts'
import type { Config } from '../config.ts'
import { githubBuilds } from '../sources/github.ts'
import { localBuilds, localDelta, resolveBuildFile } from '../sources/local.ts'
import { buildPage } from './page.ts'

interface LegacyParams {
  device?: string
  channels?: string[]
}

function legacyParams(body: unknown): LegacyParams {
  if (!body || typeof body !== 'object' || !('params' in body)) return {}
  const params = body.params
  if (!params || typeof params !== 'object') return {}
  const device = 'device' in params && typeof params.device === 'string' ? params.device : undefined
  const channels = 'channels' in params && Array.isArray(params.channels)
    ? params.channels.filter((value): value is string => typeof value === 'string') : undefined
  return { device, channels }
}

export function createApp(config: Config, logger = false) {
  const mount = config.baseUrl ? new URL(config.baseUrl).pathname.replace(/\/$/, '') : ''
  const app = Fastify({
    logger,
    bodyLimit: 16 * 1024,
    routerOptions: { ignoreTrailingSlash: true },
    rewriteUrl(request) {
      const url = request.url ?? '/'
      if (mount && (url === mount || url.startsWith(mount + '?'))) return '/' + url.slice(mount.length)
      return mount && url.startsWith(mount + '/') ? url.slice(mount.length) : url
    },
  })
  const base = (request: FastifyRequest) => config.baseUrl || `${request.protocol}://${request.host}`
  const warn = (err: unknown) => app.log.warn({ err }, 'Could not load OTA builds')
  const sources = config.repositories.map(repository =>
    cacheSource(() => githubBuilds(repository, config), config.githubTtl))
  if (config.localEnabled) sources.unshift(cacheSource(() => localBuilds(config.buildsDir, warn), config.localTtl))
  const builds = catalog(sources, warn)
  app.register(staticFiles, { root: config.buildsDir, serve: false })
  app.get('/healthz', async () => ({ status: 'ok' }))
  app.get('/', async (request, reply) => {
    return reply.type('text/html').header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'")
      .send(buildPage(await builds(), config, base(request)))
  })

  app.route({
    method: ['GET', 'POST'],
    url: '/api',
    handler: async request => {
      const { device, channels } = legacyParams(request.body)
      return { id: null, result: (await builds(device, channels)).map(build => legacyBuild(build, base(request))), error: null }
    },
  })
  for (const route of ['/api/v1/:device', '/api/v1/:device/:channel/:incremental?']) {
    app.get<{ Params: { device: string; channel?: string } }>(route, async request => {
      const { device, channel } = request.params
      return { id: null, response: (await builds(device, channel ? [channel] : undefined))
        .map(build => legacyBuild(build, base(request))), error: null }
    })
  }
  app.post<{ Body: { source_incremental?: string; target_incremental?: string } }>('/api/v1/build/get_delta', async request => {
    const source = request.body?.source_incremental
    const target = request.body?.target_incremental
    const unavailable = { errors: { message: 'Unable to find delta' } }
    if (!config.localEnabled || typeof source !== 'string' || !source || typeof target !== 'string' ||
        !target || source === target || !/^[\w.]+$/.test(source) || !/^[\w.]+$/.test(target)) return unavailable

    const local = (await builds()).filter(build => build.source === 'local')
    for (const build of local.filter(build => build.incremental === source)) {
      if (!local.some(entry => entry.device === build.device && entry.incremental === target)) continue
      const delta = await localDelta(config.buildsDir, build, target)
      if (delta) return { ...delta, download_url: publicUrl(delta.download_url, base(request)) }
    }
    return unavailable
  })
  app.get('/api/v2', async request => (await builds()).map(build => modernBuild(build, base(request))))
  app.get<{ Params: { device: string } }>('/api/v2/devices/:device/builds', async request =>
    (await builds(request.params.device)).map(build => modernBuild(build, base(request))))

  app.get<{ Params: { '*': string } }>('/builds/*', async (request, reply) => {
    const segments = request.params['*'].split('/')
    const kind = segments[0]
    const extension = extname(segments.at(-1) ?? '')
    const valid = kind === 'full' ? ['.zip', '.html', '.txt'].includes(extension) :
      kind === 'delta' && segments.length === 2 && extension === '.zip'
    const file = config.localEnabled && valid && await resolveBuildFile(config.buildsDir, segments)
    if (!file) return reply.callNotFound()
    reply.header('X-Content-Type-Options', 'nosniff')
    if (extension === '.html') reply.header('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'")
    return reply.sendFile(basename(file), dirname(file))
  })
  return app
}
