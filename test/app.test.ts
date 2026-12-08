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

  const config = await loadConfig({ LINEAGEOTA_BUILDS_DIR: root, LINEAGEOTA_BASE_PATH: 'https://ota.example/rom' })
  const app = createApp({ ...config, localTtl: 60_000 })
  t.after(() => app.close())

  const next = await app.inject('/rom/api/v1/test_device/NIGHTLY/first')
  assert.equal(next.statusCode, 200)
  assert.deepEqual(next.json().response.map((build: { filename: string }) => build.filename), [filename, older])
  assert.equal((await app.inject('/rom/api/v1/test_device')).json().response.length, 2)
  assert.deepEqual((await app.inject('/api/v1/test_device/stable')).json().response, [])
  const legacy = await app.inject({
    method: 'POST', url: '/api', payload: { params: { device: 'different_device', channels: ['nightly'] } },
  })
  assert.deepEqual(legacy.json(), { id: null, result: [], error: null })

  const [build] = (await app.inject('/rom/api/v2/devices/test_device/builds')).json()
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
  const range = await app.inject({ url, headers: { range: 'bytes=0-3' } })
  assert.equal(range.statusCode, 206)
  assert.deepEqual(range.rawPayload, contents.subarray(0, 4))
  assert.equal((await app.inject({ method: 'HEAD', url })).headers['content-length'], String(contents.length))
  assert.equal((await app.inject(url + '.prop')).statusCode, 404)
  assert.equal((await app.inject(url.replace(filename, 'alias.zip'))).statusCode, 404)
  assert.match(String((await app.inject(url.replace(/zip$/, 'html'))).headers['content-security-policy']), /sandbox/)
  assert.match((await app.inject('/')).body, /test_device/)

  const update = await app.inject({
    method: 'POST', url: '/api/v1/build/get_delta', payload: { source_incremental: 'first', target_incremental: 'second' },
  })
  assert.equal(update.json().download_url, 'https://ota.example/rom/builds/delta/first-second.zip')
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
