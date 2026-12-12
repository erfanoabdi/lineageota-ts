import type { FastifyRequest } from 'fastify'
import type { IncomingHttpHeaders } from 'node:http'

function lastHeader(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value.at(-1) : value)?.split(',').at(-1)?.trim()
}

export function forwardedPrefix(headers: IncomingHttpHeaders) {
  const prefix = lastHeader(headers['x-forwarded-prefix'])?.replace(/\/+$/, '') ?? ''
  return /^(\/[A-Za-z0-9._~-]+)+$/.test(prefix) && !prefix.split('/').some(part => part === '.' || part === '..')
    ? prefix : ''
}

function authority(value: string | undefined) {
  if (!value || !/^(?:[\w.-]+|\[[a-fA-F0-9:.]+\])(?::\d+)?$/.test(value)) return
  if (URL.canParse(`http://${value}`)) return value
}

export function publicBase(request: FastifyRequest) {
  const headers = request.headers
  const forwarded = lastHeader(headers.forwarded) ?? ''
  const fields = Object.fromEntries([...forwarded.matchAll(/(?:^|;)\s*(host|proto)\s*=\s*(?:"([^"]*)"|([^;\s]+))/gi)]
    .map(([, name, quoted, value]) => [name!.toLowerCase(), quoted ?? value]))
  const scheme = (lastHeader(headers['x-forwarded-proto']) ?? fields.proto)?.toLowerCase()
  const protocol = scheme === 'http' || scheme === 'https' ? scheme : request.protocol
  const host = authority(lastHeader(headers['x-forwarded-host'])) ?? authority(fields.host) ?? authority(request.host)
  if (!host) throw Object.assign(new Error('Invalid request host'), { statusCode: 400 })
  return `${protocol}://${host}${forwardedPrefix(headers)}`
}
