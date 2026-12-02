import { Server, type Request } from 'http'
import Timer from 'timer'
import { BRIDGE_HOST, isIPv4, normalizeBridgeHost } from 'heartbeat/bridge-target'
import { elapsed } from 'heartbeat/pulse'

export const SETTINGS_PORT = 8080
const WINDOW_MS = 120000
const MAX_ATTEMPTS = 5

export function settingsGate() {
  let code: string | undefined
  let opened = 0
  let attempts = 0
  const close = () => { code = undefined }
  const active = (now: number) => {
    if (code && elapsed(now, opened) >= WINDOW_MS) close()
    return code
  }
  return {
    open(next: string, now: number) {
      code = next
      opened = now
      attempts = 0
    },
    active,
    close,
    check(input: string | undefined, now: number) {
      const expected = active(now)
      if (!expected) return false
      if (input === expected) return true
      if (++attempts >= MAX_ATTEMPTS) close()
      return false
    },
  }
}

function formFields(body: string) {
  const fields = new Map<string, string>()
  for (const field of body.split('&')) {
    const parts = field.split('=')
    const key = parts[0]
    if (parts.length !== 2 || fields.has(key) || !['host', 'code', 'action'].includes(key)) return
    try {
      fields.set(key, decodeURIComponent(parts[1].replace(/\+/g, ' ')))
    } catch {
      return
    }
  }
  return fields
}

type Settings = {
  ip: string
  allowPeer(ip: string): boolean
  gate: ReturnType<typeof settingsGate>
  now(): number
  current(): { host: string; ready: boolean; receiving: boolean }
  save(host: string): 'saved' | 'invalid' | 'storage-error'
}

function page(settings: Settings, status = 200, message = '') {
  const { host, ready, receiving } = settings.current()
  const connection = receiving ? '受信中' : ready ? '接続を待機中' : '受信停止中'
  return {
    status,
    headers: [
      'Content-Type', 'text/html; charset=utf-8', 'Cache-Control', 'no-store',
      'Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      'X-Content-Type-Options', 'nosniff', 'Referrer-Policy', 'no-referrer',
    ],
    body: ArrayBuffer.fromString(`<!doctype html><html lang="ja"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>心拍センサーの接続先</title>
<style>body{font:1rem system-ui;margin:1.25rem;max-width:30rem}label,input{display:block}input,button{box-sizing:border-box;padding:.65rem;margin:.35rem 0 1rem;font:inherit}input{width:100%}p{overflow-wrap:anywhere}</style>
<h1>心拍センサーの接続先</h1><p>現在の接続先 <strong>${host}</strong><br>状態 <strong>${connection}</strong></p>
${message ? `<p role="status">${message}</p>` : ''}
<form method="post" action="/">
<label for="host">.local 名または同じ Wi-Fi 上の IPv4</label>
<input id="host" name="host" value="${host}" maxlength="253" autocomplete="off" autocapitalize="none" spellcheck="false">
<label for="code">Core2 の URL 欄をタップして表示されるコード</label>
<input id="code" name="code" type="password" inputmode="numeric" maxlength="8" autocomplete="off" required>
<button name="action" value="save">保存</button>
<button name="action" value="reset">自動設定に戻す</button>
</form><p><a href="/">状態を更新</a></p></html>`),
  }
}

function submit(settings: Settings, body: string) {
  const form = formFields(body)
  if (!form || !['save', 'reset'].includes(form.get('action') ?? ''))
    return page(settings, 400, '入力を確認してください。')
  if (!settings.gate.check(form.get('code'), settings.now()))
    return page(settings, 403, 'Core2 でコードを表示し直してください。')
  const host = form.get('action') === 'reset' ? BRIDGE_HOST : normalizeBridgeHost(form.get('host'))
  if (!host || (isIPv4(host) && !settings.allowPeer(host)))
    return page(settings, 400, '同じ Wi-Fi 上の IPv4 または有効な .local 名を入力してください。')
  if (settings.save(host) !== 'saved')
    return page(settings, 503, '保存できませんでした。現在の接続先を保持しています。')
  settings.gate.close()
  return page(settings, 200, '保存しました。')
}

type SettingsRequest = Request & { socket?: { get(name: string): unknown } }

export function startBridgeSettings(settings: Settings) {
  const authority = `${settings.ip}:${SETTINGS_PORT}`
  const server = new Server({ port: SETTINGS_PORT }) as Server & { detach(request: Request): { close(): void } }
  type State = {
    method?: string; path?: string; headers: Map<string, string>; duplicate?: boolean
    response?: ReturnType<typeof page>; timeout: ReturnType<typeof Timer.set>
  }
  const requests = new Map<Request, State>()
  server.callback = function (message, value, extra) {
    if (message === Server.connection) {
      const remote = (this as SettingsRequest).socket?.get('REMOTE_IP')
      if (typeof remote !== 'string' || !settings.allowPeer(remote) || requests.size >= 4) {
        server.detach(this).close()
        return
      }
      const timeout = Timer.set(() => {
        requests.delete(this)
        server.detach(this).close()
      }, 4000)
      requests.set(this, { headers: new Map(), timeout })
      return
    }
    const state = requests.get(this)
    if (!state) return
    const headers = state.headers
    switch (message) {
      case Server.status:
        state.path = value
        state.method = extra
        break
      case Server.header:
        if (!['host', 'origin', 'content-length', 'content-type', 'transfer-encoding', 'sec-fetch-site'].includes(value)) break
        if (headers.has(value)) state.duplicate = true
        headers.set(value, extra)
        break
      case Server.headersComplete: {
        const origin = headers.get('origin')
        if (state.duplicate || headers.get('host') !== authority ||
            (origin && origin !== `http://${authority}`) || headers.get('sec-fetch-site') === 'cross-site') {
          state.response = { status: 403, headers: ['Cache-Control', 'no-store'], body: new ArrayBuffer(0) }
        } else if (state.path !== '/') {
          state.response = { status: 404, headers: [], body: new ArrayBuffer(0) }
        } else if (state.method === 'GET' && !headers.has('content-length') && !headers.has('transfer-encoding')) {
          state.response = page(settings)
        } else if (state.method === 'POST' && !headers.has('transfer-encoding') &&
            headers.get('content-type') === 'application/x-www-form-urlencoded' &&
            /^[1-9]\d{0,2}$/.test(headers.get('content-length') ?? '') && Number(headers.get('content-length')) <= 320) {
          // The SDK accepts the String constructor here, which its declaration omits.
          return String as unknown as string
        } else {
          state.response = page(settings, 400, '入力を確認してください。')
        }
        return false
      }
      case Server.requestComplete:
        if (!state.response && typeof value === 'string') state.response = submit(settings, value)
        break
      case Server.prepareResponse:
        return state.response ?? page(settings, 400, '入力を確認してください。')
      case Server.responseComplete:
      case Server.error:
        Timer.clear(state.timeout)
        requests.delete(this)
        break
    }
  }
  return () => {
    for (const { timeout } of requests.values()) Timer.clear(timeout)
    requests.clear()
    server.close()
  }
}
