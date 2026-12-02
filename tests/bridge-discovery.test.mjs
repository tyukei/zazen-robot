import assert from 'node:assert/strict'
import test from 'node:test'
import { loadFirmware } from './load-firmware.mjs'

const OLD = '10.116.122.106'
const CURRENT = '10.144.122.106'
const HOST = 'zazen-heart.local'
const TOKEN = 'test-fixture-token-for-bpm'

async function fixture(expectedHost = HOST) {
  let now = 0
  const timers = new Map()
  const addresses = new Map()
  const requests = []
  const sockets = new Set()
  let advertised
  let reply = (id, address) => ({ id, flags: 0x8400, answers: [
    { qtype: 1, qclass: 1, ttl: 10, qname: expectedHost.split('.'), rdata: address },
  ] })
  let queries = 0
  const time = { get ticks() { return now } }
  const timer = {
    set(callback, delay, repeat) {
      const id = Symbol()
      timers.set(id, { callback, due: now + delay, repeat })
      return id
    },
    repeat(callback, delay) { return this.set(callback, delay, delay) },
    clear(id) { timers.delete(id) },
  }
  function advance(duration) {
    const end = now + duration
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].due - b[1].due)[0]
      if (!next || next[1].due > end) break
      const [id, entry] = next
      now = entry.due
      if (entry.repeat) entry.due += entry.repeat
      else timers.delete(id)
      entry.callback()
    }
    now = end
  }

  class UDP {
    constructor(options) { this.options = options; sockets.add(this) }
    write(query, address, port) {
      assert.equal(address, '224.0.0.251')
      assert.equal(port, 5353)
      assert.deepEqual(query.question, [0, expectedHost, 1, 1])
      queries++
      if (!advertised) return
      const packet = reply(query.id, advertised)
      timer.set(() => {
        if (!sockets.has(this)) return
        this.packet = { byteLength: 64, port: 5353, packet }
        this.options.onReadable.call(this, 1)
      }, 10)
    }
    read() { return this.packet }
    close() { sockets.delete(this) }
  }
  class Serializer {
    constructor({ id }) { this.id = id }
    add(...question) { this.question = question }
    build() { return { id: this.id, question: this.question } }
  }
  class Parser {
    constructor({ packet }) { Object.assign(this, packet) }
    get answers() { return this.records.length }
    set answers(records) { this.records = records }
    answer(i) { return this.records[i] }
  }
  class Client {
    constructor(options) {
      this.options = options
      new options.dns.io().resolve({ host: options.host, onResolved: (host, ip) => {
        assert.equal(host, ip)
        this.ip = ip
      } })
    }
    request(options) {
      const { path, headers } = options
      requests.push({ ip: this.ip, path, authorization: headers.get('authorization') })
      this.timeout = timer.set(() => {
        const stage = addresses.get(this.ip)
        if (!stage) {
          this.options.onError()
          return
        }
        options.onHeaders(stage.status ?? 200)
        if (!this.timeout) return
        const body = JSON.stringify(path === '/data'
          ? { signals: [stage.raw] }
          : { version: 2, bpm: stage.bpm, beat: Math.floor(now / 200), ageMs: 1 })
        options.read = () => body
        options.onReadable(body.length)
        options.onDone()
      }, 10)
    }
    close() {
      timer.clear(this.timeout)
      this.timeout = undefined
    }
  }

  const mocks = {
    'embedded:io/socket/udp': UDP,
    'embedded:io/socket/tcp': class {},
    'embedded:network/http/client': Client,
    'dns': { SECTION: { QUESTION: 0 }, OPCODE: { QUERY: 0 }, RR: { A: 1 }, CLASS: { IN: 1 } },
    'dns/parser': Parser,
    'dns/serializer': Serializer,
    'modules': { importNow() { return () => {} } },
    'time': time,
    'timer': timer,
  }
  const [bridge, target] = await loadFirmware(['heartbeat/bridge', 'heartbeat/bridge-target'],
    Object.fromEntries(Object.entries(mocks).map(([name, value]) => [name, { default: value }])),
    'String.fromArrayBuffer = (buffer) => buffer')
  const bpms = []
  const raw = []
  const status = []
  return {
    advance, addresses, requests, bpms, raw, status, sockets,
    get queries() { return queries },
    set advertised(address) { advertised = address },
    corruptReplies() {
      const correct = reply
      reply = (id, ip) => ({ ...correct(id, ip), answers: [
        { qtype: 1, qclass: 1, ttl: 10, qname: ['other', 'local'], rdata: ip },
        { qtype: 1, qclass: 1, ttl: 0, qname: HOST.split('.'), rdata: ip },
      ] })
      return () => { reply = correct }
    },
    start(host = expectedHost, allowPeer) {
      return bridge.startBridge(host, 80, TOKEN, (bpm) => bpms.push(bpm),
        (responding) => status.push(responding), (body) => raw.push(...JSON.parse(body).signals), allowPeer)
    },
    sameLAN(ip) { return target.isBridgePeer(ip, '10.144.122.215', '255.255.255.0') },
  }
}

test('boot waits for the sender, then recovers waveform and authenticated BPM after DHCP change', async () => {
  const f = await fixture()
  const stop = f.start()
  f.advance(2300)
  assert.equal(f.requests.length, 0)
  f.advertised = OLD
  f.addresses.set(OLD, { bpm: 72, raw: 2001 })
  f.advance(1600)
  assert.equal(f.bpms.at(-1), 72)
  assert.equal(f.raw.at(-1), 2001)

  f.addresses.delete(OLD)
  f.advance(2300)
  assert.equal(f.status.at(-1), false)
  assert.equal(f.bpms.at(-1), null)
  f.advertised = CURRENT
  f.addresses.set(CURRENT, { bpm: 91, raw: 2101 })
  f.advance(1500)
  assert.equal(f.bpms.at(-1), 91)
  assert.equal(f.raw.at(-1), 2101)
  assert.ok(f.requests.filter(({ ip }) => ip === CURRENT).length > 1)
  for (const { path, authorization } of f.requests) {
    assert.equal(authorization, path === '/bpm' ? `Bearer ${TOKEN}` : undefined)
  }
  stop()
  assert.equal(f.sockets.size, 0)
})

test('refresh switches IP even while the old endpoint still responds', async () => {
  const f = await fixture()
  f.advertised = OLD
  f.addresses.set(OLD, { bpm: 72, raw: 2001 })
  const stop = f.start()
  f.advance(500)
  f.advertised = CURRENT
  f.addresses.set(CURRENT, { bpm: 91, raw: 2101 })
  f.advance(15200)
  assert.equal(f.requests.at(-1).ip, CURRENT)
  assert.equal(f.bpms.at(-1), 91)
  assert.equal(f.raw.at(-1), 2101)
  stop()
})

test('Wi-Fi restart cancels pending discovery and rejects unrelated and expired records', async () => {
  const f = await fixture()
  f.addresses.set(CURRENT, { bpm: 91, raw: 2101 })
  f.advertised = OLD
  const disconnected = f.start()
  disconnected()
  f.advance(100)
  assert.equal(f.sockets.size, 0)
  assert.equal(f.requests.length, 0)

  f.advertised = CURRENT
  const validReplies = f.corruptReplies()
  const reconnected = f.start()
  f.advance(1200)
  assert.equal(f.requests.length, 0)
  validReplies()
  f.advance(1200)
  assert.equal(f.bpms.at(-1), 91)
  assert.equal(f.raw.at(-1), 2101)
  reconnected()
})

test('fixed IPv4 and bearer rejection keep their existing behavior', async () => {
  const f = await fixture()
  f.addresses.set(CURRENT, { status: 401 })
  const stop = f.start(CURRENT)
  f.advance(1200)
  assert.equal(f.queries, 0)
  assert.equal(f.status.at(-1), false)
  assert.equal(f.bpms.at(-1), null)
  assert.equal(f.raw.length, 0)
  stop()
})

test('custom mDNS name never opens HTTP to public or off-link answers', async () => {
  const f = await fixture('pulse-room.local')
  f.advertised = '8.8.8.8'
  const stop = f.start(undefined, f.sameLAN)
  f.advance(1000)
  f.advertised = OLD
  f.advance(1500)
  assert.equal(f.requests.length, 0)
  f.advertised = CURRENT
  f.addresses.set(CURRENT, { bpm: 90, raw: 2048 })
  f.advance(1500)
  assert.ok(f.requests.every(({ ip }) => ip === CURRENT))
  assert.equal(f.bpms.at(-1), 90)
  stop()
})

test('fixed off-link address never opens an HTTP connection', async () => {
  const f = await fixture()
  const stop = f.start(OLD, f.sameLAN)
  f.advance(1800)
  assert.equal(f.requests.length, 0)
  assert.equal(f.queries, 0)
  stop()
})
