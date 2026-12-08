import { publicUrl } from '../build.ts'
import type { Build } from '../build.ts'
import type { Config } from '../config.ts'

function escape(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function link(url: string, label: string) {
  return url ? `<a href="${escape(url)}">${escape(label)}</a>` : ''
}

function deviceLabel(config: Config, device: string) {
  const names = config.deviceNames as Record<string, string>
  const vendors = config.deviceVendors as Record<string, string>
  return [Object.hasOwn(vendors, device) ? vendors[device] : '', Object.hasOwn(names, device) ? names[device] : device]
    .filter(Boolean).join(' ')
}

export function buildPage(builds: Build[], config: Config, base: string) {
  const devices = Map.groupBy(builds, build => build.device)
  const sections = [...devices].sort(([a], [b]) => a.localeCompare(b)).map(([device, entries]) => `
    <section id="${escape(device)}">
      <h2>${escape(deviceLabel(config, device))}</h2>
      <p class="muted">${escape(device)} · ${link(`${base}/api/v2/devices/${encodeURIComponent(device)}/builds`, 'Updater feed')}</p>
      <ul>${entries.map(build => `
        <li><div>${link(publicUrl(build.url, base), build.filename)}
          <p class="muted">${escape(build.channel)} · ${new Date(build.timestamp * 1000).toISOString().slice(0, 10)}
          · ${(build.size / 1048576).toLocaleString('en', { maximumFractionDigits: 1 })} MiB</p></div>
          ${link(publicUrl(build.changes, base), 'Changelog')}</li>`).join('')}
      </ul>
    </section>`).join('')
  const jump = [...devices.keys()].sort().map(device => link('#' + encodeURIComponent(device), deviceLabel(config, device))).join('')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(config.brand)} · OTA builds</title>
<style>
  :root{color-scheme:light dark;font:16px/1.55 system-ui,sans-serif;--accent:light-dark(#076954,#76ddc3);
    --surface:light-dark(#fff,#152020);--ground:light-dark(#eef4f1,#0d1515);
    --text:light-dark(#172824,#ecf8f3);--muted:light-dark(#49615a,#aac4ba);--line:light-dark(#cfdfd8,#31443d)}
  body{margin:0;background:var(--ground);color:var(--text)} main{max-width:64rem;margin:auto;padding:clamp(1rem,5vw,4rem)}
  header{border-bottom:1px solid var(--line);padding-bottom:1.5rem;margin-bottom:1.5rem}
  h1{font-size:clamp(2rem,6vw,4rem);letter-spacing:-.045em;margin:0} h2,p{margin:0}
  a{color:var(--accent);text-underline-offset:.22em} nav{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1rem}
  section{background:var(--surface);border:1px solid var(--line);border-radius:1rem;padding:1.25rem;margin:1rem 0}
  ul{padding:0;margin:1rem 0 0;list-style:none} li{border-top:1px solid var(--line);padding:.8rem 0;display:flex;
    justify-content:space-between;gap:.75rem;flex-wrap:wrap;overflow-wrap:anywhere}
  .muted{color:var(--muted);font-size:.9rem}
</style></head>
<body><main><header><h1>${escape(config.brand)}</h1><p>OTA builds</p>
<nav aria-label="Build sources">${link(config.localHome, 'Local builds')}${link(config.githubHome, 'GitHub releases')}</nav>
</header>${jump ? `<nav aria-label="Devices">${jump}</nav>` : ''}
${sections || '<section><h2>No builds available</h2><p class="muted">Add a local OTA archive or configure a GitHub release source.</p></section>'}
</main></body></html>`
}
