# LineageOTA TS

A TypeScript server for distributing LineageOS and CyanogenMod over-the-air updates. Serve ROM ZIPs from disk, GitHub Releases, or both. The web index groups downloadable builds by device.

## Run locally

Use Node.js 24 and npm.

```sh
npm ci
npm run build
mkdir -p builds/full builds/delta
npm start
```

Open `http://localhost:3000/` for the build index. Use `npm run dev` for watch mode and `npm test` for the integration tests.

## Host OTA builds

Place full ZIPs under `builds/full`. You can organize them into nested directories. Use a name like `lineage-23.2-20260619-NIGHTLY-device-signed.zip` so the server can infer the device and version. The server reads Android properties and OTA metadata from the ZIP and falls back to `<filename>.zip.prop` and `<filename>.zip.metadata` sidecars. Put `<filename>.txt` or `<filename>.html` next to the ZIP for a changelog, where `<filename>` excludes the `.zip` suffix.

Publish completed ZIPs with an atomic rename on the same filesystem. Prepare the checksums before sending updater traffic to a new archive.

## Prepare checksums

```sh
npm run build
npm run prehash
```

The pre-hash command scans both build directories, computes MD5 and SHA-256 together in a single streaming pass, and skips packages whose checksums are already prepared. The server also prepares new packages in the background at startup and checks again 30 seconds after each pass by default. Set `LINEAGEOTA_HASH_INTERVAL=0` to manage preparation exclusively through the command or externally supplied checksum files.

With `MONGODB_URI` set, the worker and command store checksums in MongoDB, and later runs reuse them. Use the same MongoDB database, namespace, and underlying build files for both. Configure a separate namespace for each independent archive directory sharing a database. Without MongoDB, the command and worker store an atomic `.zip.ota-hashes.json` file next to each ZIP. For a read-only Docker mount, run pre-hash against the writable host directory or use MongoDB. If pre-hashing on the host for a container, both must see the same filesystem device, inode, and timestamps for the generated records to match.

You can also supply `.zip.md5sum` and `.zip.sha256sum` files from your build pipeline. Keep those files paired with the ZIP they describe. A ZIP appears in a local updater feed once its required checksum is present. Legacy feeds require MD5 and v2 requires SHA-256. Updater requests read the checksum records and small metadata entries directly. They never stream the ZIP to generate a hash.

Name local deltas `<source_incremental>-<target_incremental>.zip` and put them in `builds/delta`. The source and target full builds must both be available for the same device.

For GitHub hosting, copy [github.example.json](github.example.json) to `github.json` and list public repositories as `{"name":"owner/repo"}` entries. The server picks the largest ZIP in each release. It accepts matching `.zip.prop` and `.zip.metadata` assets or generic `build.prop` and `metadata` assets, along with checksum lists and changelogs. A GitHub-provided SHA-256 digest can also supply the v2 checksum. Add the metadata and SHA-256 assets your updater needs if they are missing. An optional `GITHUB_TOKEN` raises the GitHub API rate limit. OTA downloads and companion assets must be publicly accessible.

## Configure the updater

Expose your server over HTTPS and set `LINEAGEOTA_BASE_PATH` to its public URL. A path prefix is supported, for example `https://ota.example.org/rom`.

| Route | Response |
| --- | --- |
| `GET /api`, `POST /api` | Legacy CyanogenMod response. A JSON body can supply `params.device` and `params.channels`. |
| `GET /api/v1/{device}[/{type}[/{incr}]]` | LineageOS v1 response filtered by device and optional release channel. The incremental path component is accepted for client compatibility. |
| `POST /api/v1/build/get_delta` | Local delta lookup. Send JSON with `source_incremental` and `target_incremental`. |
| `GET /api/v2` | LineageOS v2 build list. |
| `GET /api/v2/devices/{device}/builds` | LineageOS v2 build list for a device. |
| `GET /healthz` | Server liveness. |

For LineageOS 15 through 23.1, set `lineage.updater.uri=https://ota.example.org/api/v1/{device}/{type}/{incr}`. For LineageOS 23.2 and later, use `lineage.updater.uri=https://ota.example.org/api/v2/devices/{device}/builds`. Older CyanogenMod builds use the `cm.updater.uri` property.

## Configuration

| Environment variable | Default |
| --- | --- |
| `HOST` | `0.0.0.0` |
| `PORT` | `3000` |
| `LINEAGEOTA_BASE_PATH` | The request origin |
| `LINEAGEOTA_BUILDS_DIR` | `./builds` |
| `LINEAGEOTA_CONFIG` | `./lineageota.json` |
| `LINEAGEOTA_GITHUB_CONFIG` | `./github.json` |
| `GITHUB_TOKEN` | Unauthenticated GitHub API access |
| `MONGODB_URI` | Unset. Store generated checksums beside ZIPs |
| `MONGODB_DATABASE` | `lineageota` |
| `LINEAGEOTA_HASH_NAMESPACE` | The resolved builds directory path |
| `LINEAGEOTA_HASH_INTERVAL` | `30` seconds between background passes. Use `0` to disable |

Copy [lineageota.example.json](lineageota.example.json) to enable source toggles, cache settings, GitHub release limits, or branding. Existing settings can use either a single JSON object or the upstream one-element array. `OldestGithubRelease` accepts an ISO date or a value like `60 days ago`. Caches live in memory and clear on restart. The built-in device index replaces the upstream Twig templates and uses `BrandName`, `DeviceNames`, `DeviceVendors`, `LocalHomeURL`, and `GithubHomeURL`.

## Docker

The GitHub Actions workflow checks types, runs integration tests, and smoke-tests the Linux amd64 image. Successful pushes to `main` publish `latest` and `sha-<commit>` to `ghcr.io/<owner>/<repository>`. Use a `v*` release tag such as `v0.1.0` to publish a versioned tag. The package may require GitHub Container Registry authentication before pulling.

```sh
docker run -d --name lineageota --restart unless-stopped \
  -p 3000:3000 \
  -e LINEAGEOTA_BASE_PATH=https://ota.example.org \
  -v "$PWD/builds:/app/builds:ro" \
  ghcr.io/<owner>/<repository>:latest
```

Replace the registry placeholders with your repository path. To use configuration files in Docker, mount them read-only at `/app/lineageota.json` and `/app/github.json`. Ensure the container's non-root user can read the mounted files. To enable MongoDB in Docker, pass `MONGODB_URI` using an environment file and attach the container to the MongoDB network. To prepare checksums as a separate job, use the same Docker environment and mounts and override the image command with `node dist/prehash.js`. To build from a checkout, run `docker build -t lineageota-ts .` and use `lineageota-ts` as the image name.

## Code layout

- [Build model](src/build.ts) defines normalized OTA metadata and the versioned response formats.
- [Checksums](src/checksums) handles archive preparation, filesystem fingerprints, and persistent storage.
- [Build sources](src/sources) read packages and companion metadata from disk and GitHub.
- [Catalog](src/catalog.ts) handles refresh coalescing, caching, filtering, and ordering.
- [HTTP service](src/http) serves the OTA routes, downloads, and build index.

MIT licensed. Based on [julianxhokaxhiu/LineageOTA](https://github.com/julianxhokaxhiu/LineageOTA/tree/8a30646cce45340764f8145fa250cf14cad6ada3). See [LICENSE](LICENSE) for attribution.
