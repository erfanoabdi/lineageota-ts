import type { Build } from '../build.ts'

export function feedJson(serialize: (builds: Build[], base: string) => unknown) {
  const bodies = new WeakMap<Build[], { base: string; json: string }>()
  return (builds: Build[], base: string) => {
    const cached = bodies.get(builds)
    if (cached?.base === base) return cached.json

    // Keep at most one origin per list, including when the origin comes from the request.
    const json = JSON.stringify(serialize(builds, base))
    bodies.set(builds, { base, json })
    return json
  }
}
