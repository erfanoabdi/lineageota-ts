import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadConfig } from '../src/config.ts'
import { createApp } from '../src/http/app.ts'
import { githubBuilds } from '../src/sources/github.ts'
import { cacheSource } from '../src/catalog.ts'
import { checksumStore } from '../src/checksums/store.ts'
import { prehash } from '../src/checksums/prehash.ts'
import { localBuildSource } from '../src/sources/local.ts'

test('serves legacy and modern feeds, byte ranges, and local deltas', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lineageota-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const full = join(root, 'full', 'test device', 'nightly')
  const delta = join(root, 'delta')
  await mkdir(full, { recursive: true })
  await mkdir(delta)
  const filename = 'lineage-23.2-20260619-NIGHTLY-test_device-signed.zip'
  const older = 'lineage-23.2-20260618-NIGHTLY-test_device-signed.zip'
  const fixture = new URL('./fixtures/ota.zip', import.meta.url)
  await copyFile(fixture, join(full, filename))
  await copyFile(fixture, join(full, older))
  await writeFile(join(full, filename + '.prop'), 'ro.build.version.incremental=second\n')
  await writeFile(join(full, older + '.prop'), 'ro.build.version.incremental=first\nro.build.date.utc=1781771958\n')
  await writeFile(join(full, filename.replace(/zip$/, 'html')), '<p>Build notes</p>')
  await copyFile(fixture, join(delta, 'first-second.zip'))
  await symlink(join(full, filename), join(full, 'alias.zip'))

  const config = await loadConfig({ LINEAGEOTA_BUILDS_DIR: root })
  const store = checksumStore(config)
  const report = (path: string, error?: unknown) => assert.ifError(error)
  assert.deepEqual(await prehash(root, store, report), { generated: 3, reused: 0, pending: 0, failed: 0 })
  assert.deepEqual(await prehash(root, store, report), { generated: 0, reused: 3, pending: 0, failed: 0 })
  const app = createApp({ ...config, hashInterval: 0, localTtl: 60_000 })
  t.after(() => app.close())

  const proxy = { 'x-forwarded-host': 'ota.example', 'x-forwarded-proto': 'https', 'x-forwarded-prefix': '/rom' }
  const next = await app.inject({ url: '/rom/api/v1/test_device/NIGHTLY/first', headers: proxy })
  assert.equal(next.statusCode, 200)
  assert.deepEqual(next.json().response.map((build: { filename: string }) => build.filename), [filename, older])
  assert.equal((await app.inject({ url: '/rom/api/v1/test_device', headers: proxy })).json().response.length, 2)
  assert.deepEqual((await app.inject('/api/v1/test_device/stable')).json().response, [])
  const legacy = await app.inject({
    method: 'POST', url: '/api', payload: { params: { device: 'different_device', channels: ['nightly'] } },
  })
  assert.deepEqual(legacy.json(), { id: null, result: [], error: null })

  const [build] = (await app.inject({ url: '/api/v2/devices/test_device/builds', headers: proxy })).json()
  const contents = await readFile(fixture)
  const sha256 = createHash('sha256').update(contents).digest('hex')
  assert.deepEqual(build, {
    datetime: 1781858358, type: 'nightly', version: '23.2',
    files: [{
      filename, os_sdk_level: 36, os_patch_level: '2026-06-01', ota_property_files: 'payload.bin:100:200',
      sha256, size: contents.length, url: `https://ota.example/rom/builds/full/test%20device/nightly/${filename}`,
    }],
  })
  assert.equal((await app.inject('/api/v2')).json().length, 2)
  const url = new URL(build.files[0].url).pathname
  const range = await app.inject({ url, headers: { ...proxy, range: 'bytes=0-3' } })
  assert.equal(range.statusCode, 206)
  assert.deepEqual(range.rawPayload, contents.subarray(0, 4))
  assert.equal((await app.inject({ method: 'HEAD', url, headers: proxy })).headers['content-length'], String(contents.length))
  assert.equal((await app.inject({ url: url + '.prop', headers: proxy })).statusCode, 404)
  assert.equal((await app.inject({ url: url.replace(filename, 'alias.zip'), headers: proxy })).statusCode, 404)
  assert.match(String((await app.inject({ url: url.replace(/zip$/, 'html'), headers: proxy })).headers['content-security-policy']), /sandbox/)
  assert.match((await app.inject('/')).body, /test_device/)

  const update = await app.inject({
    method: 'POST', url: '/api/v1/build/get_delta', headers: proxy, payload: { source_incremental: 'first', target_incremental: 'second' },
  })
  assert.equal(update.json().download_url, 'https://ota.example/rom/builds/delta/first-second.zip')
})

test('keeps cached feeds scoped to the requested origin', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lineageota-origin-'))
  await mkdir(join(root, 'full'))
  const name = 'lineage-24.0-20261204-nightly-lynx-signed.zip'
  await copyFile(new URL('./fixtures/ota.zip', import.meta.url), join(root, 'full', name))
  const config = await loadConfig({ LINEAGEOTA_BUILDS_DIR: root, LINEAGEOTA_HASH_INTERVAL: '0' })
  const store = checksumStore(config)
  await prehash(root, store, (_path, error) => assert.ifError(error))
  const app = createApp(config)
  t.after(async () => {
    await app.close()
    await rm(root, { recursive: true, force: true })
  })
  for (const host of ['ota.example', 'ota-2.example', 'ota.example']) {
    const response = await app.inject({ url: '/api/v2/devices/lynx/builds', headers: { host } })
    assert.equal(response.statusCode, 200)
    assert.equal(response.json()[0].files[0].url, `http://${host}/builds/full/${name}`)
  }
  const proxied = await app.inject({
    url: '/api/v2/devices/lynx/builds',
    headers: { host: 'internal:3000', forwarded: 'for=192.0.2.1;proto=https;host="public.example:8443"' },
  })
  assert.equal(proxied.json()[0].files[0].url, `https://public.example:8443/builds/full/${name}`)
  assert.match(String(proxied.headers.vary), /X-Forwarded-Proto/)
  const invalid = await app.inject({
    url: '/api/v2/devices/lynx/builds',
    headers: { host: 'ota.example', 'x-forwarded-host': 'attacker.example@ota.example', 'x-forwarded-prefix': '/../bad' },
  })
  assert.equal(invalid.json()[0].files[0].url, `http://ota.example/builds/full/${name}`)
})

test('selects the largest GitHub package and reads its matching companion assets', async () => {
  const name = 'lineage-23.2-20260619-NIGHTLY-test_device.zip'
  const prefix = 'https://github.com/example/device/releases/download/v1/'
  const updated_at = '2026-06-19T12:00:00Z'
  const asset = (name: string, size: number) => ({ name, size, updated_at, browser_download_url: prefix + name })
  const request: typeof fetch = async (input, options) => {
    const url = String(input)
    if (url.startsWith('https://api.github.com/')) {
      assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer test-token')
      return Response.json([{ published_at: updated_at, draft: false, assets: [
        asset('recovery.zip', 100), asset(name, 2000), asset('build.prop', 100),
        asset(name + '.metadata', 100), asset('release.md5sum', 150), asset(name + '.sha256sum', 120),
      ] }])
    }
    assert.equal(new Headers(options?.headers).has('authorization'), false)
    const data: Record<string, string> = {
      'build.prop': 'ro.build.version.incremental=123\n',
      [name + '.metadata']: 'post-sdk-level=36\nota-property-files=payload.bin:10:20\n',
      'release.md5sum': `${'c'.repeat(32)}  recovery.zip\n${'a'.repeat(32)}  ${name}\n`,
      [name + '.sha256sum']: `${'b'.repeat(64)} *${name}\n`,
    }
    return new Response(data[url.slice(prefix.length)])
  }
  const [build] = await githubBuilds('example/device', {
    githubToken: 'test-token', maxReleases: 0, oldestRelease: 0,
  }, request)
  assert.equal(build?.filename, name)
  assert.equal(build?.md5, 'a'.repeat(32))
  assert.equal(build?.sha256, 'b'.repeat(64))
  assert.equal(build?.propertyFiles, 'payload.bin:10:20')
})

test('coalesces simultaneous catalog refreshes and retries a failed load', async () => {
  let calls = 0
  const cached = cacheSource(async () => {
    if (++calls === 1) throw new Error('temporary failure')
    return []
  }, 1000)
  await assert.rejects(cached(), /temporary failure/)
  await Promise.all([cached(), cached()])
  await cached()
  assert.equal(calls, 2)
})

test('skips unprepared archives and invalidates old hashes after a ZIP is replaced', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lineageota-checksums-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const full = join(root, 'full')
  await mkdir(full)
  const filename = 'lineage-24.0-20261204-nightly-lynx-signed.zip'
  const archive = join(full, filename)
  const payload = await readFile(new URL('./fixtures/ota.zip', import.meta.url))
  await writeFile(archive, payload)
  const config = await loadConfig({
    LINEAGEOTA_BUILDS_DIR: root,
    LINEAGEOTA_HASH_INTERVAL: '0',
    LINEAGEOTA_CATALOG_REFRESH_INTERVAL: '0',
  })
  const app = createApp(config)
  t.after(() => app.close())
  const feed = async () => (await app.inject('/api/v2/devices/lynx/builds')).json()
  assert.deepEqual(await feed(), [])

  const publishedSha = createHash('sha256').update(payload).digest('hex')
  await writeFile(archive + '.sha256sum', publishedSha + '\n')
  assert.equal((await feed())[0].files[0].sha256, publishedSha)
  assert.deepEqual((await app.inject('/api/v1/lynx')).json().response, [])
  const store = checksumStore(config)
  const report = (path: string, error?: unknown) => assert.ifError(error)
  assert.equal((await prehash(root, store, report)).generated, 1)
  await rm(archive + '.sha256sum')
  assert.equal((await feed())[0].files[0].sha256, publishedSha)

  const replacement = Buffer.from(payload)
  replacement[10] ^= 1
  await writeFile(archive, replacement)
  assert.deepEqual(await feed(), [])
  assert.equal((await prehash(root, store, report)).generated, 1)
  assert.equal((await feed())[0].files[0].sha256, createHash('sha256').update(replacement).digest('hex'))
})

test('restores a saved catalog and revalidates changed or removed builds', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lineageota-catalog-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const full = join(root, 'full')
  await mkdir(full)
  const name = 'lineage-24.0-20261204-nightly-lynx-signed.zip'
  const zip = join(full, name)
  await copyFile(new URL('./fixtures/ota.zip', import.meta.url), zip)
  const cachePath = join(root, 'catalog.json')
  let reads = 0
  const store = {
    async get() {
      reads++
      return { md5: 'a'.repeat(32), sha256: 'b'.repeat(64) }
    },
    async put() {},
    async close() {},
  }
  const warn = (error: unknown) => assert.ifError(error)
  const initial = await localBuildSource(root, store, warn, cachePath)()
  assert.equal(initial[0]?.filename, name)
  assert.equal(reads, 1)
  const restored = localBuildSource(root, store, warn, cachePath)
  assert.deepEqual(await restored(), initial)
  assert.equal(reads, 1)
  await writeFile(zip + '.prop', 'ro.build.version.sdk=37\n')
  assert.equal((await restored())[0]?.sdk, '37')
  assert.equal(reads, 2)
  await rm(zip)
  assert.deepEqual(await localBuildSource(root, store, warn, cachePath)(), [])
  assert.equal(reads, 2)
})

test('reuses prepared checksums across MongoDB connections', {
  skip: !process.env.LINEAGEOTA_TEST_MONGODB_URI,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'lineageota-mongo-'))
  const full = join(root, 'full')
  await mkdir(full)
  const filename = 'lineage-24.0-20261204-nightly-lynx-signed.zip'
  const archive = join(full, filename)
  await copyFile(new URL('./fixtures/ota.zip', import.meta.url), archive)
  const config = await loadConfig({
    LINEAGEOTA_BUILDS_DIR: root,
    LINEAGEOTA_HASH_INTERVAL: '0',
    MONGODB_URI: process.env.LINEAGEOTA_TEST_MONGODB_URI,
  })
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    const { MongoClient } = await import('mongodb')
    const client = new MongoClient(config.mongoUri!)
    try {
      await client.db(config.mongoDatabase).collection<{ _id: string }>('archive_checksums')
        .deleteOne({ _id: JSON.stringify([config.mongoNamespace, 'full/' + filename]) })
    } finally {
      await client.close()
    }
  })

  const store = checksumStore(config)
  const report = (path: string, error?: unknown) => assert.ifError(error)
  try {
    assert.equal((await prehash(root, store, report)).generated, 1)
  } finally {
    await store.close()
  }

  const app = createApp(config)
  try {
    const feed = await app.inject('/api/v2/devices/lynx/builds')
    assert.equal(feed.statusCode, 200)
    const expected = createHash('sha256').update(await readFile(archive)).digest('hex')
    assert.equal(feed.json()[0].files[0].sha256, expected)
    await assert.rejects(readFile(archive + '.ota-hashes.json'), { code: 'ENOENT' })
  } finally {
    await app.close()
  }
})
