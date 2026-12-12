# LineageOTA TS

A TypeScript server for distributing LineageOS and CyanogenMod over-the-air updates. Serve ROM ZIPs from disk, GitHub Releases, or both. The web index groups downloadable builds by device.

## Run unattended with Docker Compose

On your server, copy [compose.yaml](compose.yaml) into your deployment directory. If the container package is private, first authenticate Docker to `ghcr.io` with access to the package. Start the stack once. The server derives download URLs from the incoming request and reverse proxy headers. A `.env` file is optional.

```sh
mkdir -p builds/full builds/delta
docker compose up -d
```

The stack starts the OTA server, a separate checksum worker, and MongoDB. Compose persists checksums and the prepared local catalog in named volumes. At startup, the server verifies that each saved entry still matches the ZIP and its sidecars. MongoDB has no host port. The OTA server listens on `127.0.0.1:3000` by default. If you use a different builds directory, set `OTA_BUILDS_DIR` to the host path. The containers need read access to the uploaded files.

Upload a full ZIP from your workstation directly to the final filename:

```sh
scp lineage-24.0-20261204-nightly-device-signed.zip user@server:/path/to/deployment/builds/full/
```

An incomplete upload stays out of both the updater feed and the ZIP download route. The worker checks for complete archives every two seconds after each scan, prepares both checksums in one pass, and saves them to MongoDB. The server refreshes its in-memory catalog every second between scans. It adds prepared builds and drops deleted builds on the next refresh while continuing to serve the current catalog. Download requests for deleted ZIPs return 404 immediately. No Compose restart or manual pre-hash command is needed for uploads or removals.

Use a new filename for each release to keep the previous release available throughout the upload. If you must replace a file at the same URL, upload to a staging name such as `.zip.part` and rename it into place after the transfer completes. Keep the MongoDB volume across deployments so unchanged files can reuse their checksums.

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

An optional staging name and atomic rename on the same filesystem let you control exactly when a completed ZIP enters the catalog.

## Prepare checksums

```sh
npm run build
npm run prehash
```

The pre-hash command scans both build directories, computes MD5 and SHA-256 together in a single streaming pass, and skips packages whose checksums are already prepared. The server also prepares new packages in the background at startup and checks again 30 seconds after each pass by default in standalone mode. The Compose worker defaults to two seconds between passes. Set `LINEAGEOTA_HASH_INTERVAL=0` to manage preparation exclusively through the command or externally supplied checksum files.

With `MONGODB_URI` set, the worker and command store checksums in MongoDB, and later runs reuse them. Use the same MongoDB database, namespace, and underlying build files for both. Configure a separate namespace for each independent archive directory sharing a database. Without MongoDB, the command and worker store an atomic `.zip.ota-hashes.json` file next to each ZIP. For a read-only Docker mount, run pre-hash against the writable host directory or use MongoDB. If pre-hashing on the host for a container, both must see the same filesystem device, inode, and timestamps for the generated records to match.

You can also supply `.zip.md5sum` and `.zip.sha256sum` files from your build pipeline. Keep those files paired with the ZIP they describe. A ZIP appears in a local updater feed once its required checksum is present. Legacy feeds require MD5 and v2 requires SHA-256. Updater requests read the checksum records and small metadata entries directly. They never stream the ZIP to generate a hash.

Name local deltas `<source_incremental>-<target_incremental>.zip` and put them in `builds/delta`. The source and target full builds must both be available for the same device.

For GitHub hosting, copy [github.example.json](github.example.json) to `github.json` and list public repositories as `{"name":"owner/repo"}` entries. The server picks the largest ZIP in each release. It accepts matching `.zip.prop` and `.zip.metadata` assets or generic `build.prop` and `metadata` assets, along with checksum lists and changelogs. A GitHub-provided SHA-256 digest can also supply the v2 checksum. Add the metadata and SHA-256 assets your updater needs if they are missing. An optional `GITHUB_TOKEN` raises the GitHub API rate limit. OTA downloads and companion assets must be publicly accessible.

## Configure the updater

Expose the server over HTTPS through a reverse proxy. Keep the backend private and have the proxy set the public host and scheme. For Nginx, put this in your HTTPS server block.

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Forwarded "";
    proxy_set_header X-Forwarded-Prefix "";
}
```

For a deployment under `/rom`, have the proxy set `X-Forwarded-Prefix: /rom`. The app accepts paths with or without the prefix and includes it in generated URLs. The proxy should overwrite or clear the forwarding headers supplied by clients.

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
| `LINEAGEOTA_BUILDS_DIR` | `./builds` |
| `LINEAGEOTA_CONFIG` | `./lineageota.json` |
| `LINEAGEOTA_GITHUB_CONFIG` | `./github.json` |
| `GITHUB_TOKEN` | Unauthenticated GitHub API access |
| `MONGODB_URI` | Unset. Store generated checksums beside ZIPs |
| `MONGODB_DATABASE` | `lineageota` |
| `LINEAGEOTA_HASH_NAMESPACE` | The resolved builds directory path |
| `LINEAGEOTA_HASH_INTERVAL` | `30` seconds between standalone passes. Use `0` to disable |
| `LINEAGEOTA_CATALOG_CACHE_FILE` | `/app/state/local-catalog.json` in Docker. Unset for native runs |
| `LINEAGEOTA_CATALOG_REFRESH_INTERVAL` | `1` second between local catalog refreshes. Use `0` to scan on request when legacy local caching is disabled |

Local ZIP hosting works with the built-in defaults. For optional overrides, put `lineageota.json` next to `compose.yaml`. With a native install, put the file in the working directory. To rename the web index, use:

```json
{
  "BrandName": "My OTA builds"
}
```

With Compose, relative configuration paths start beside `compose.yaml`. Absolute paths refer to files inside the container. Run `docker compose restart ota` after editing a file or `docker compose up -d ota` after changing its path in the environment.

Other optional settings include `DeviceNames`, `DeviceVendors`, `LocalHomeURL`, and `GithubHomeURL` for the index, plus `MaxGithubReleasesPerRepo` and `OldestGithubRelease` for GitHub-hosted builds. `OldestGithubRelease` accepts an ISO date or a value like `60 days ago`. Existing upstream settings can still use a one-element array. Compose persists checksums and the prepared local catalog across restarts.


## Docker

The GitHub Actions workflow checks types, runs integration tests, and smoke-tests the Linux amd64 image. Successful pushes to `main` publish `latest` and `sha-<commit>` to `ghcr.io/<owner>/<repository>`. Use a `v*` release tag such as `v0.1.0` to publish a versioned tag. The package may require GitHub Container Registry authentication before pulling.

```sh
docker run -d --name lineageota --restart unless-stopped \
  -p 3000:3000 \
  -v "$PWD/builds:/app/builds:ro" \
  ghcr.io/<owner>/<repository>:latest
```

Replace the registry placeholders with your repository path. With standalone `docker run`, mount optional configuration files read-only at `/app/lineageota.json` and `/app/github.json`. Ensure the container's non-root user can read the mounted files. To enable MongoDB in Docker, pass `MONGODB_URI` using an environment file and attach the container to the MongoDB network. To prepare checksums as a separate job, use the same Docker environment and mounts and override the image command with `node dist/prehash.js`. To build from a checkout, run `docker build -t lineageota-ts .` and use `lineageota-ts` as the image name.

## Code layout

- [Build model](src/build.ts) defines normalized OTA metadata and the versioned response formats.
- [Checksums](src/checksums) handles archive preparation, filesystem fingerprints, and persistent storage.
- [Build sources](src/sources) read packages and companion metadata from disk and GitHub.
- [Catalog](src/catalog.ts) handles refresh coalescing, caching, filtering, and ordering.
- [HTTP service](src/http) serves the OTA routes, downloads, and build index.

MIT licensed. Based on [julianxhokaxhiu/LineageOTA](https://github.com/julianxhokaxhiu/LineageOTA/tree/8a30646cce45340764f8145fa250cf14cad6ada3). See [LICENSE](LICENSE) for attribution.
