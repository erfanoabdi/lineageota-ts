import type { Build, BuildSource } from './build.ts'

export function cacheSource(load: BuildSource, ttl: number) {
  let pending: Promise<Build[]> | undefined
  let cached: { builds: Build[]; expires: number } | undefined
  return () => {
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached.builds)
    pending ??= load().then(builds => {
      cached = { builds, expires: Date.now() + ttl }
      return builds
    }).finally(() => { pending = undefined })
    return pending
  }
}

function orderedBuilds(builds: Build[], device?: string, channels?: string[]) {
  const channelSet = new Set(channels?.map(channel => channel.toLowerCase()))
  const seen = new Set<string>()
  return builds.filter(build => {
    if (device && build.device !== device) return false
    if (channelSet.size && !channelSet.has(build.channel)) return false
    const identity = JSON.stringify([build.device, build.filename, build.sha256 || build.md5])
    if (seen.has(identity)) return false
    seen.add(identity)
    return true
  }).sort((a, b) => b.timestamp - a.timestamp || a.filename.localeCompare(b.filename))
}

export function catalog(sources: BuildSource[], onError: (error: unknown) => void) {
  const empty: Build[] = []
  let snapshot: { inputs: (Build[] | undefined)[]; raw: Build[]; all: Build[]; byDevice: Map<string, Build[]> } | undefined
  return async (device?: string, channels?: string[]) => {
    const results = await Promise.allSettled(sources.map(load => load()))
    const inputs = results.map(result => {
      if (result.status === 'fulfilled') return result.value
      onError(result.reason)
      return undefined
    })
    if (inputs.length && inputs.every(input => !input)) {
      throw Object.assign(new Error('Build sources are unavailable'), { statusCode: 503 })
    }
    if (!snapshot || inputs.some((input, index) => input !== snapshot?.inputs[index])) {
      const raw = inputs.flatMap(input => input ?? [])
      const all = orderedBuilds(raw)
      snapshot = { inputs, raw, all, byDevice: Map.groupBy(all, build => build.device) }
    }
    if (channels?.length) return orderedBuilds(snapshot.raw, device, channels)
    return device ? (snapshot.byDevice.get(device) ?? empty) : snapshot.all
  }
}

export function backgroundSource(load: BuildSource, interval: number, onError: (error: unknown) => void) {
  let snapshot: Build[] | undefined
  let refresh: Promise<Build[]> | undefined
  let timer: NodeJS.Timeout | undefined
  let closed = false

  const update = () => {
    if (refresh) return refresh
    refresh = load().then(builds => {
      snapshot = builds
      return builds
    }).finally(() => { refresh = undefined })
    return refresh
  }

  const poll = () => {
    void update().catch(onError).finally(() => {
      if (!closed) timer = setTimeout(poll, interval).unref()
    })
  }

  return {
    read: () => snapshot ? Promise.resolve(snapshot) : update(),
    start: poll,
    async close() {
      closed = true
      clearTimeout(timer)
      await refresh?.catch(() => undefined)
    },
  }
}
