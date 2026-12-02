import TCP from 'embedded:io/socket/tcp'
import HTTPClient from 'embedded:network/http/client'
import { BridgeReadings, elapsed } from 'heartbeat/pulse'
import { resolveBridge } from 'heartbeat/resolve-bridge'
import Modules from 'modules'
import Time from 'time'
import Timer from 'timer'

const POLL_MS = 100
const RETRY_MS = 1000
const REQUEST_TIMEOUT_MS = 1200
const RESOLVE_INTERVAL_MS = 15000
const MAX_BODY_BYTES = 128

class FixedAddress {
  resolve({ host, onResolved }: { host: string; onResolved: (host: string, address: string) => void }) {
    onResolved(host, host)
  }
}

export function startBridge(
  host: string,
  port: number,
  token: string,
  onReading: (bpm: number | null, now: number, ageMs?: number) => void,
  onResponse?: (responding: boolean, now: number) => void,
  onRaw?: (body: string, now: number) => void,
  allowPeer?: (ip: string) => boolean,
) {
  let rawNext = true
  let rawFailedAt: number | undefined
  const readings = new BridgeReadings()
  const usbDiagnostic = Modules.importNow('heartbeat/usb-diagnostic') as (state: string) => void
  let lastStatus: string | undefined
  const report = (state: string) => {
    if (lastStatus === state) return
    lastStatus = state
    usbDiagnostic(state)
  }
  let active: HTTPClient | undefined
  let timeout: ReturnType<typeof Timer.set> | undefined
  const discover = host.endsWith('.local')
  let address = discover ? undefined : host
  let lookup: (() => void) | undefined
  let lastLookup: number | undefined
  let stopped = false

  const close = () => {
    const client = active
    active = undefined
    if (timeout !== undefined) Timer.clear(timeout)
    timeout = undefined
    client?.close()
  }

  let failedAt: number | undefined
  const poll = () => {
    if (active) return
    const started = Time.ticks
    if (discover && !lookup && (lastLookup === undefined ||
        elapsed(started, lastLookup) >= (address ? RESOLVE_INTERVAL_MS : RETRY_MS))) {
      lastLookup = started
      lookup = resolveBridge(host, (resolved) => {
        lookup = undefined
        if (stopped) return
        if (resolved && allowPeer && !allowPeer(resolved)) {
          report('bridge-peer-outside-lan')
        } else if (resolved && resolved !== address) {
          close()
          address = resolved
          failedAt = rawFailedAt = undefined
          rawNext = true
          report('mdns-resolved')
        } else if (!resolved && !address) {
          report('mdns-unavailable')
        }
      })
    }
    if (!address) return
    if (allowPeer && !allowPeer(address)) {
      report('bridge-peer-outside-lan')
      if (discover) address = undefined
      return
    }
    const rawAvailable = onRaw && (rawFailedAt === undefined || elapsed(started, rawFailedAt) >= 5000)
    const bpmAvailable = failedAt === undefined || elapsed(started, failedAt) >= RETRY_MS
    const raw = !!rawAvailable && (rawNext || !bpmAvailable)
    if (!raw && !bpmAvailable) return
    rawNext = !raw
    let client: HTTPClient | undefined
    const failed = (transport = false) => {
      if (stopped || (client && active !== client)) return
      close()
      if (transport && discover) {
        address = undefined
        onResponse?.(false, Time.ticks)
        onReading(null, Time.ticks)
        return
      }
      if (raw) { rawFailedAt = Time.ticks; return }
      failedAt = Time.ticks
      onResponse?.(false, Time.ticks)
      onReading(null, Time.ticks)
    }

    try {
      client = new HTTPClient({
        host: address,
        port,
        socket: { io: TCP },
        dns: { io: FixedAddress },
        onError: () => {
          if (client && active !== client) return
          report('http-socket-error')
          failed(true)
        },
      })
      active = client
      let body = ''
      let bytes = 0
      timeout = Timer.set(() => { report('http-timeout'); failed(true) }, REQUEST_TIMEOUT_MS)
      let httpOK = false
      client.request({
        path: raw ? '/data' : '/bpm',
        headers: raw ? new Map([['cache-control', 'no-cache']]) : new Map([
          ['authorization', `Bearer ${token}`],
          ['cache-control', 'no-cache'],
        ]),
        onHeaders(status) {
          httpOK = status === 200
          if (status !== 200) {
            report(status === 401 ? 'http-auth-rejected' : 'http-unexpected-status')
            failed()
          }
        },
        onReadable(count) {
          bytes += count
          if (bytes > (raw ? 600 : MAX_BODY_BYTES)) {
            failed()
            return
          }
          try {
            const chunk = this.read(count)
            if (chunk) body += String.fromArrayBuffer(chunk)
          } catch {
            failed()
          }
        },
        onDone(error) {
          if (client !== active) return
          if (error) {
            failed(true)
            return
          }
          close()

          const now = Time.ticks
          const requestMs = elapsed(now, started)
          if (raw) {
            if (httpOK && requestMs < REQUEST_TIMEOUT_MS) {
              rawFailedAt = undefined
              onRaw?.(body, now)
            } else rawFailedAt = now
            return
          }
          if (onResponse && (!httpOK || requestMs >= REQUEST_TIMEOUT_MS)) {
            onResponse(false, now)
            onReading(null, now)
            return
          }
          failedAt = undefined
          const sample = readings.accept(body, requestMs, onResponse && ((response) => onResponse(response, now)))
          if (sample === null) {
            report('http-no-fresh-sample')
            onReading(null, now)
          } else if (sample) {
            report('http-fresh-sample')
            onReading(sample.bpm, now, sample.ageMs)
          }
        },
      })
    } catch {
      report('http-exception')
      failed(true)
    }
  }

  poll()
  const timer = Timer.repeat(poll, POLL_MS)
  return () => {
    stopped = true
    Timer.clear(timer)
    lookup?.()
    close()
  }
}
