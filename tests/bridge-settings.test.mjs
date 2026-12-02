import assert from 'node:assert/strict'
import test from 'node:test'
import { loadFirmware } from './load-firmware.mjs'

const LOCAL_IP = '10.144.122.215'
const SENSOR_IP = '10.144.122.106'
const AUTHORITY = `${LOCAL_IP}:8080`
const CODE = '00594420'

async function fixture() {
  let listener
  let now = 0
  const timers = new Map()
  class Server {
    static connection = 1
    static status = 2
    static header = 3
    static headersComplete = 4
    static requestComplete = 6
    static prepareResponse = 8
    static responseComplete = 10
    static error = -1
    constructor({ port }) {
      assert.equal(port, 8080)
      listener = this
    }
    detach(req) { return { close() { req.closed = true } } }
    close() { listener = undefined }
  }
  const timer = {
    set(callback) {
      const key = Symbol()
      timers.set(key, callback)
      return key
    },
    clear(key) { timers.delete(key) },
  }
  const [web, policy] = await loadFirmware(['heartbeat/bridge-settings', 'heartbeat/bridge-target'],
    { http: { Server }, timer: { default: timer } },
    'ArrayBuffer.fromString = (body) => body')
  const gate = web.settingsGate()
  let persisted
  let failure = false
  let receiving = false
  const storage = {
    read: () => persisted,
    write(value) {
      if (failure) throw new Error('NVS unavailable')
      persisted = value
    },
  }
  let applied
  let target = policy.bridgeTarget('10.144.122.70', storage)
  const allowPeer = (ip) => policy.isBridgePeer(ip, LOCAL_IP, '255.255.255.0')
  const close = web.startBridgeSettings({
    ip: LOCAL_IP, gate, allowPeer, now: () => now,
    current: () => ({ host: target.host, ready: true, receiving }),
    save(host) {
      const result = target.save(host)
      if (result === 'saved') applied = host
      return result
    },
  })
  function request({ method = 'GET', path = '/', host = AUTHORITY, remote = SENSOR_IP,
    body, additional = [], sendBody = true } = {}) {
    const req = { socket: { get: () => remote } }
    const event = (...args) => listener.callback.call(req, ...args)
    event(Server.connection)
    if (req.closed) return { closed: true }
    event(Server.status, path, method)
    event(Server.header, 'host', host)
    if (body !== undefined) {
      event(Server.header, 'content-length', String(body.length))
      event(Server.header, 'content-type', 'application/x-www-form-urlencoded')
    }
    for (const [key, value] of additional) event(Server.header, key, value)
    const expectBody = event(Server.headersComplete)
    if (expectBody && sendBody) event(Server.requestComplete, body)
    const response = event(Server.prepareResponse)
    event(Server.responseComplete)
    assert.equal(timers.size, 0)
    return response
  }
  return {
    policy, request, close, gate, allowPeer,
    open: () => gate.open(CODE, now),
    get host() { return target.host },
    get applied() { return applied },
    set time(value) { now = value },
    set failed(value) { failure = value },
    set receiving(value) { receiving = value },
    reboot: () => { target = policy.bridgeTarget('10.144.122.70', storage) },
    save(host, args = {}) {
      const { code = CODE, action = 'save', ...requestArgs } = args
      const body = `host=${encodeURIComponent(host)}&code=${code}&action=${action}`
      return request({ method: 'POST', body, ...requestArgs })
    },
  }
}

test('settings page is available with the sender offline and displays only the selected host and status', async () => {
  const f = await fixture()
  const response = f.request()
  assert.equal(response.status, 200)
  assert.match(response.body, /10\.144\.122\.70/)
  assert.match(response.body, /接続を待機中/)
  f.open()
  assert.doesNotMatch(f.request().body, new RegExp(CODE))
  f.receiving = true
  assert.match(f.request().body, /受信中/)
  f.close()
})

test('successful save changes the active target, survives reboot, and can reset to automatic', async () => {
  const f = await fixture()
  f.open()
  assert.equal(f.save(' Pulse-Room.LOCAL ').status, 200)
  assert.equal(f.applied, 'pulse-room.local')
  assert.equal(f.host, 'pulse-room.local')
  f.reboot()
  assert.equal(f.host, 'pulse-room.local')
  assert.equal(f.save(SENSOR_IP).status, 403)
  f.open()
  assert.equal(f.save(SENSOR_IP).status, 200)
  assert.equal(f.host, SENSOR_IP)
  f.open()
  assert.equal(f.save(SENSOR_IP, { action: 'reset' }).status, 200)
  f.reboot()
  assert.equal(f.host, 'zazen-heart.local')
  f.close()
})

test('invalid, public, off-link and failed writes retain the previous target', async () => {
  const f = await fixture()
  f.open()
  for (const host of ['https://example.com/', 'host.local/pulse', 'sensor.example', '8.8.8.8',
    '10.116.122.106', LOCAL_IP, '10.144.122.0', '10.144.122.255', '<script>.local']) {
    assert.equal(f.save(host).status, 400, host)
  }
  f.failed = true
  assert.equal(f.save(SENSOR_IP).status, 503)
  f.reboot()
  assert.equal(f.host, '10.144.122.70')
  assert.equal(f.applied, undefined)
  f.close()
})

test('unauthorized, expired, cross-origin and rebinding requests cannot change the target', async () => {
  const f = await fixture()
  assert.equal(f.save(SENSOR_IP).status, 403)
  f.open()
  for (let i = 0; i < 5; i++) assert.equal(f.save(SENSOR_IP, { code: '11111111' }).status, 403)
  assert.equal(f.save(SENSOR_IP).status, 403)
  f.open()
  f.time = 120000
  assert.equal(f.save(SENSOR_IP).status, 403)
  f.open()
  assert.equal(f.save(SENSOR_IP, { host: 'rebind.example:8080' }).status, 403)
  assert.equal(f.save(SENSOR_IP, { additional: [['origin', 'http://other.example']] }).status, 403)
  assert.equal(f.save(SENSOR_IP, { additional: [['sec-fetch-site', 'cross-site']] }).status, 403)
  assert.equal(f.request({ remote: '10.116.122.106' }).closed, true)
  assert.equal(f.request({ path: '/status' }).status, 404)
  assert.equal(f.request({ path: '/update', method: 'POST', body: 'anything' }).status, 404)
  assert.equal(f.request({ method: 'POST', body: 'x'.repeat(321) }).status, 400)
  assert.equal(f.host, '10.144.122.70')
  f.close()
})
