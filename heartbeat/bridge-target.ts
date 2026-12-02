export const BRIDGE_HOST = 'zazen-heart.local'

function ipv4(host: string) {
  if (!/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host)) return
  const parts = host.split('.').map(Number)
  if (parts.some((part) => part > 255)) return
  return parts.reduce((address, part) => address * 256 + part, 0)
}

export function isIPv4(host: string) {
  return ipv4(host) !== undefined
}

function privateIPv4(address: number) {
  return (address >>> 24) === 10 || (address >>> 20) === 0xac1 ||
    (address >>> 16) === 0xc0a8 || (address >>> 16) === 0xa9fe
}

export function normalizeBridgeHost(input: unknown) {
  if (typeof input !== 'string') return
  const host = input.trim().toLowerCase()
  if (host.length > 253) return
  const address = ipv4(host)
  if (address !== undefined) return privateIPv4(address) ? host : undefined
  if (!host.endsWith('.local')) return
  return host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? host : undefined
}

export function isBridgePeer(host: string, ownIP: string, netmask: string) {
  const peer = ipv4(host)
  const own = ipv4(ownIP)
  const mask = ipv4(netmask)
  if (peer === undefined || own === undefined || !mask || !privateIPv4(peer) || peer === own) return false
  const network = own & mask
  return (peer & mask) === network && (peer | mask) !== -1 && (peer & ~mask) !== 0
}

export function bridgeTarget(
  configured: unknown,
  storage: { read(): unknown; write(host: string): void },
) {
  let host = normalizeBridgeHost(configured) ?? BRIDGE_HOST
  try {
    host = normalizeBridgeHost(storage.read()) ?? host
  } catch {
    // The build-time setting remains usable if preferences are unavailable.
  }
  return {
    get host() { return host },
    save(input: unknown) {
      const next = normalizeBridgeHost(input)
      if (!next) return 'invalid'
      try {
        // Persist the default explicitly so reset also overrides older fixed-IP manifests.
        storage.write(next)
      } catch {
        return 'storage-error'
      }
      host = next
      return 'saved'
    },
  }
}
