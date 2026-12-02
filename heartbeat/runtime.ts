import { LiveSignal } from 'heartbeat/rhythm-view'
import { openPanPwm, openTiltPwm } from 'heartbeat/core2-tilt-pwm'
import { SG90_PWM_HZ } from 'sg90-calibration'
import { startBridge } from 'heartbeat/bridge'
import { PULSE_TIMEOUT_MS, AnalogPulse, DEMO_BPM, DEMO_STEP_MS, elapsed, HeartbeatPreview, type PreviewEvent } from 'heartbeat/pulse'
import config from 'mc/config'
import Modules from 'modules'
import { Application, Behavior, Label, Port, Texture, Skin, Style } from 'piu/MC'
import Preference from 'preference'
import Time from 'time'
import Timer from 'timer'
import WiFi from 'wifi'
import { bridgeTarget, isBridgePeer } from 'heartbeat/bridge-target'
import { SETTINGS_PORT, settingsGate, startBridgeSettings } from 'heartbeat/bridge-settings'
import Net from 'net'
import type AudioOut from 'pins/audioout'

type Ota = { prepare(): void; start(): boolean }
const ota = Modules.has('heartbeat/ota') ? Modules.importNow('heartbeat/ota') as Ota : undefined
const lan = Modules.has('heartbeat/bridge-lan') ? Modules.importNow('heartbeat/bridge-lan') as {
  stationNetwork(): string | undefined
  settingsCode(): string
} : undefined

const usbDiagnostic = Modules.importNow('heartbeat/usb-diagnostic') as (state: string) => void
const SETTINGS_DISPLAY_MS = 10_000
const BLINK_INTERVAL_MS = 4_800
const BLINK_DURATION_MS = 200
const SESSION_RESULT_MS = 5_000

type HeartbeatSettings = {
  source?: 'demo' | 'analog' | 'bridge'
  preview?: boolean
  analog?: { pin?: number; attenuation?: number; minAmplitude?: number; maxAmplitude?: number }
  bridge?: { host?: string; port?: number; token?: string; wifi?: { ssid?: string; password?: string } }
}

type AnalogReader = { resolution: number; read(): number; close(): void }
type AnalogConstructor = new (options: {
  pin: number
  esp32: { attenuation: number; calibrated: false }
}) => AnalogReader

type OnReading = (bpm: number | null, now: number, ageMs?: number) => void
type BridgeMotion = {
  readonly state: string
  advance(now: number): number | undefined
  clear(): void
  read: OnReading
  monitor(toggleInput: () => void, refresh: (now: number) => void): void
}
type DeviceButton = { read: () => number; onChanged: () => void }
type SimulatorButtons = Partial<Record<'a' | 'b' | 'c', new (options: { onPush: (pressed: number) => void }) => unknown>>

const platform = globalThis as typeof globalThis & {
  button?: { a?: DeviceButton; b?: DeviceButton; c?: DeviceButton }
  Host?: { Button?: SimulatorButtons }
}

function startAnalog(options: HeartbeatSettings['analog'], onReading: OnReading) {
  const { pin, attenuation, minAmplitude, maxAmplitude } = options ?? {}
  if (pin === undefined || !Number.isInteger(pin) || pin < 0) throw new Error('ADC pin is required')
  if (attenuation === undefined || ![0, 2.5, 6, 12].includes(attenuation))
    throw new Error('ADC attenuation is required')
  if (
    minAmplitude === undefined ||
    maxAmplitude === undefined ||
    !Number.isFinite(minAmplitude) ||
    !Number.isFinite(maxAmplitude) ||
    minAmplitude <= 0 ||
    maxAmplitude <= minAmplitude
  )
    throw new Error('ADC amplitude range is required')
  if (!Modules.has('embedded:io/analog')) throw new Error('ADC unavailable on this target')

  const Analog = Modules.importNow('embedded:io/analog') as AnalogConstructor
  const input = new Analog({ pin, esp32: { attenuation, calibrated: false } })
  const rail = 2 ** input.resolution - 1
  const pulse = new AnalogPulse(minAmplitude, maxAmplitude)
  const timer = Timer.repeat(() => {
    const now = Time.ticks
    let raw: number | undefined
    try {
      raw = input.read()
    } catch {
      raw = undefined
    }
    if (raw === undefined || !Number.isFinite(raw) || raw <= 0 || raw >= rail) {
      pulse.reset()
      onReading(null, now)
      return
    }
    const bpm = pulse.update(raw, now)
    if (bpm !== undefined) onReading(bpm, now)
  }, 20)

  return () => {
    Timer.clear(timer)
    input.close()
  }
}

function startHeartbeat() {
  const settings: HeartbeatSettings = config.heartbeat ?? {}
  const bridgeOnly = config.heartbeatBridgeOnly === true
  const source = bridgeOnly ? 'bridge' : (settings.source ?? 'demo')
  const simulator = platform.Host?.Button
  const preview = !bridgeOnly && simulator != null && settings.preview === true
  const motion =
    bridgeOnly && Modules.has('heartbeat/bridge-motion')
      ? (Modules.importNow('heartbeat/bridge-motion') as () => BridgeMotion)()
      : undefined
  let bridgeReady = !bridgeOnly || simulator != null
  let lastBridgeResponse: number | undefined
  let lastDisplayState: boolean | undefined
  let inputEnabled = true
  const target = bridgeTarget(settings.bridge?.host, {
    read: () => Preference.get('heartbeat', 'bridgeHost'),
    write: (host) => Preference.set('heartbeat', 'bridgeHost', host),
  })
  const gate = settingsGate()
  let stopSettings: (() => void) | undefined
  let settingsShownAt: number | undefined
  let showSessionHeartRate = false
  const allowPeer = (peer: string) => {
    const network = lan?.stationNetwork()
    if (!network) return false
    const [ip, netmask] = network.split('/')
    return isBridgePeer(peer, ip, netmask)
  }
  const showSettings = source === 'bridge' && simulator == null && lan != null
  const panelSkin = new Skin({ fill: '#14202c' })
  const bpmStyle = new Style({ font: 'OpenSans-Regular-24', color: 'white', horizontal: 'center' })
  const alertStyle = new Style({ font: 'k8x12-88', color: '#ffcc00', horizontal: 'center' })
  const messageScreen = new Label(null, {
    left: 0, right: 0, top: 0, bottom: 0, skin: panelSkin, style: alertStyle, string: '', visible: false,
  })
  const triggerBpmLabel = new Label(null, {
    left: 0, right: 0, bottom: 42, height: 30, style: bpmStyle, string: '', visible: false,
  })
  const resultStyle = new Style({ font: 'k8x12-32', color: '#62e2c3', horizontal: 'center' })
  const resultScreen = new Label(null, {
    left: 0, right: 0, top: 0, bottom: 0, skin: panelSkin, style: resultStyle, string: '', visible: false,
  })
  let countdownStarted: number | undefined
  let swayStarted: number | undefined
  let sessionHadAlert = false
  let resultStarted: number | undefined
  const alertMessageDurationMs = 3000
  let alertStarted: number | undefined
  let alertActive = false
  const eyeAnimationStarted = Time.ticks
  let eyesBlinking = false
  const eyes = new Port(null, {
    width: 164, top: 42, height: 50,
    Behavior: class extends Behavior {
      onDraw(port: Port) {
        const height = eyesBlinking ? 2 : 8
        for (const x of [0, 120]) port.fillColor('#62e2c3', x, 25 - height / 2, 44, height)
      }
    },
  }) as Port
  const value = new Label(null, { left: 0, right: 0, bottom: 9, height: 30, style: bpmStyle, string: '' })
  const settingsStyle = showSettings
    ? new Style({ font: 'OpenSans-Regular-16', color: '#a9c9dd', horizontal: 'center' })
    : undefined
  const settingsURL = showSettings ? new Label(null, {
    left: 0, right: 0, top: 0, height: 21, style: settingsStyle, string: 'Wi-Fi offline', visible: false,
  }) : undefined
  const settingsCode = showSettings ? new Label(null, {
    left: 0, right: 0, top: 21, height: 20, style: settingsStyle, string: '', visible: false,
  }) : undefined

  const pwmTrace =
    preview && Modules.has('heartbeat/pwm-preview')
      ? (Modules.importNow('heartbeat/pwm-preview') as (event: PreviewEvent, elapsedMs?: number) => void)
      : undefined
  let demo = source === 'demo'
  let stopInput: (() => void) | undefined
  let sourceEpoch = 0
  let demoStarted = 0
  let demoStep = -1

  const previewControl = new HeartbeatPreview(preview, (event, elapsedMs) => {
    if (event === 'start') trace(`[heartbeat] preview start (${demo ? 'demo' : 'live'})\n`)
    else if (event !== 'step') trace(`[heartbeat] preview ${event}\n`)
    pwmTrace?.(event, elapsedMs)
  })
  const control = motion ?? previewControl

  const live = new LiveSignal()
  let liveVisible = false
  let logRaw = true
  const peakTexture = new Texture('r-peak.png')
  let waveBpm: number | undefined
  let wavePhase = 0
  let waveTick: number | undefined
  let pendingDraw: { received: number; age: number } | undefined
  let lastTiming: number | undefined
  const graph = new Port(null, {
    left: 20, top: 151, width: 280, height: 43,
    Behavior: class extends Behavior {
      onDraw(port: Port) {
        port.fillColor('#14202c', 0, 0, 280, 43)
        const drawingAt = Time.ticks
        if (liveVisible && waveBpm === undefined && live.count > 1) {
          const {low, high} = live.range()
          const span = Math.max(16, high - low)
          let prev = 20
          for (let i = 0; i < live.count; i++) {
            const index = (live.cursor + live.points.length - live.count + i) % live.points.length
            const y = 20 - Math.round((live.points[index] - (high + low) / 2) * 34 / span)
            const x = Math.floor(i * 280 / live.count)
            const right = Math.floor((i + 1) * 280 / live.count)
            port.fillColor('#62e2c3', x, Math.min(y, i ? prev : y), right - x, 1 + (i ? Math.abs(y - prev) : 0))
            prev = y
          }
          if (logRaw) { usbDiagnostic('live-wave-drawn'); logRaw = false }
        } else port.fillColor('#62e2c3', 0, 28, 280, 1)
        if (waveBpm !== undefined) {
          const spacing = 60000 / (16 * waveBpm)
          for (let x = 280 - wavePhase * spacing; x > -22; x -= spacing) {
            const left = Math.round(x)
            port.fillColor('#14202c', left, 0, 22, 40)
            port.drawTexture(peakTexture, '#62e2c3', left, 0, 0, 0, 22, 40)
          }
        }
        if (pendingDraw) {
          usbDiagnostic(`wave-age-upper-ms=${pendingDraw.age} rx-to-draw-ms=${elapsed(drawingAt, pendingDraw.received)}`)
          pendingDraw = undefined
          lastTiming = drawingAt
        }
      }
    },
  }) as Port
  let output: ReturnType<typeof openTiltPwm> | undefined
  let pan: ReturnType<typeof openPanPwm> | undefined
  let alertSpeaker: AudioOut | undefined
  const outwardTilt = 90
  const degreesPerSecond = 160
  const swayAmplitude = 12
  const swayPeriodMs = 3000
  let remainingNods = 0
  let alertNodRunning = false
  let targetTilt = outwardTilt
  let commandedTilt = 0
  let lastTiltTick = 0
  let fault = false
  function stopNod() {
    const active = output
    output = undefined
    remainingNods = 0
    alertNodRunning = false
    try { active?.close() } catch { fault = true }
  }
  function startNods(now: number, count: number) {
    if (fault) return
    try {
      output ??= openTiltPwm()
      remainingNods = count
      alertNodRunning = count > 1
      if (commandedTilt === 0 || alertNodRunning) targetTilt = outwardTilt
      lastTiltTick = now
      output.writeAngle(commandedTilt)
    } catch { fault = true; stopNod() }
  }

  function stopPan() {
    const active = pan
    pan = undefined
    try { active?.close() } catch { usbDiagnostic('pan-pwm-error') }
  }

  function stopAlertSound() {
    const speaker = alertSpeaker
    alertSpeaker = undefined
    if (!speaker) return
    try { speaker.stop() } finally { speaker.close() }
  }

  function playAlertSound() {
    if (!Modules.has('pins/audioout')) return
    try {
      const Speaker = Modules.importNow('pins/audioout') as typeof AudioOut
      const speaker = alertSpeaker = new Speaker({ streams: 1, numChannels: 1, bitsPerSample: 16 })
      const rate = speaker.sampleRate
      const buffer = new SharedArrayBuffer(2 * Math.round(rate * 0.12))
      const pcm = new Int16Array(buffer)
      for (let i = 0; i < pcm.length; i++) {
        const t = i / rate
        pcm[i] = Math.round(10_000 * Math.exp(-42 * t) *
          (0.65 * Math.sin(2 * Math.PI * 810 * t) + 0.35 * Math.sin(2 * Math.PI * 1370 * t)))
      }
      speaker.callback = () => { if (alertSpeaker === speaker) stopAlertSound() }
      // The native mixer accepts shared buffers for raw PCM.
      speaker.enqueue(0, Speaker.RawSamples, buffer as unknown as HostBuffer)
      speaker.enqueue(0, Speaker.Callback, 0)
      speaker.start()
    } catch {
      try { stopAlertSound() } catch {}
      usbDiagnostic('alert-sound-error')
    }
  }

  const refresh = (now: number) => {
    const eyePhase = elapsed(now, eyeAnimationStarted) % BLINK_INTERVAL_MS
    const blinking = eyePhase >= BLINK_INTERVAL_MS - BLINK_DURATION_MS
    if (eyesBlinking !== blinking) {
      eyesBlinking = blinking
      eyes.invalidate()
    }
    if (settingsURL && settingsCode) {
      if (settingsShownAt !== undefined && elapsed(now, settingsShownAt) >= SETTINGS_DISPLAY_MS)
        settingsShownAt = undefined
      const visible = settingsShownAt !== undefined
      const code = visible ? gate.active(now) : undefined
      if (settingsURL.visible !== visible) settingsURL.visible = visible
      if (settingsCode.visible !== Boolean(code)) settingsCode.visible = Boolean(code)
      const text = code ? `Code ${code}` : ''
      if (settingsCode.string !== text) settingsCode.string = text
    }
    const bpm = control.advance(now)
    let countdown = 0
    if (countdownStarted !== undefined) {
      countdown = Math.max(0, 3 - Math.floor(elapsed(now, countdownStarted) / 1000))
      if (countdown === 0) {
        countdownStarted = undefined
        swayStarted = now
        if (simulator == null) {
          try { pan = openPanPwm() } catch { usbDiagnostic('pan-pwm-error') }
        }
      }
    }
    if (pan && swayStarted !== undefined) {
      const phase = (elapsed(now, swayStarted) % swayPeriodMs) / swayPeriodMs
      try { pan.writeAngle(swayAmplitude * Math.sin(2 * Math.PI * phase)) }
      catch { usbDiagnostic('pan-pwm-error'); stopPan() }
    }
    const visible = live.received !== undefined && elapsed(now, live.received) < 1000
    const displayBpm = bpm === undefined ? (visible ? live.estimate : undefined) : Math.round(bpm)
    const bpmText = displayBpm === undefined ? '' : String(displayBpm)
    const highBpm = displayBpm !== undefined && displayBpm >= 100
    const holdingAlert = alertStarted !== undefined && elapsed(now, alertStarted) < alertMessageDurationMs
    const showAlert = swayStarted !== undefined && (highBpm || holdingAlert || alertNodRunning)
    if (showAlert !== alertActive) {
      alertActive = showAlert
      alertStarted = showAlert ? now : undefined
      if (showAlert) {
        sessionHadAlert = true
        triggerBpmLabel.string = bpmText
      }
      if (showAlert && !alertNodRunning && simulator == null) {
        startNods(now, 3)
        playAlertSound()
      }
    }
    const showMessage = alertStarted !== undefined && elapsed(now, alertStarted) < alertMessageDurationMs
    const message = countdown > 0 ? String(countdown) : showMessage ? 'カツ！' : ''
    if (messageScreen.string !== message) messageScreen.string = message
    if (messageScreen.visible !== Boolean(message)) messageScreen.visible = Boolean(message)
    const showResult = resultStarted !== undefined && elapsed(now, resultStarted) < SESSION_RESULT_MS
    const showHeartRate = !showSettings || showSessionHeartRate
    if (value.visible !== showHeartRate) value.visible = showHeartRate
    const showTriggerRate = showMessage && showHeartRate
    if (triggerBpmLabel.visible !== showTriggerRate) triggerBpmLabel.visible = showTriggerRate
    if (resultScreen.visible !== showResult) resultScreen.visible = showResult
    if (!showResult) resultStarted = undefined
    if (visible !== liveVisible) graph.invalidate()
    liveVisible = visible
    if (bpm !== undefined) {
      if (waveTick === undefined) wavePhase = 0.5
      else wavePhase = (wavePhase + elapsed(now, waveTick) * (waveBpm ?? bpm) / 60000) % 1
      waveTick = now
    } else waveTick = undefined
    if (waveBpm !== bpm || bpm !== undefined) graph.invalidate()
    waveBpm = bpm
    if (output && commandedTilt === targetTilt) {
      // Give the servo one PWM period at each endpoint.
      if (elapsed(now, lastTiltTick) >= Math.ceil(1000 / SG90_PWM_HZ)) {
        if (targetTilt === 0 && --remainingNods === 0) stopNod()
        else {
          targetTilt = targetTilt === 0 ? outwardTilt : 0
          lastTiltTick = now
        }
      }
    } else if (output && now !== lastTiltTick) {
      const step = degreesPerSecond * elapsed(now, lastTiltTick) / 1000
      lastTiltTick = now
      try {
        const remaining = targetTilt - commandedTilt
        commandedTilt = Math.abs(remaining) <= step ? targetTilt : commandedTilt + Math.sign(remaining) * step
        output.writeAngle(commandedTilt)
      } catch { fault = true; stopNod() }
    }
    if (value.string !== bpmText) value.string = bpmText
    if (bridgeOnly && lastDisplayState !== (bpm !== undefined)) {
      lastDisplayState = bpm !== undefined
      usbDiagnostic(lastDisplayState ? 'view-received' : 'view-missing')
    }
  }

  const onReading: OnReading = (bpm, now, ageMs) => {
    if (bpm === null) pendingDraw = undefined
    else if (!pendingDraw && (lastTiming === undefined || elapsed(now, lastTiming) >= 5000)) {
      pendingDraw = { received: now, age: ageMs ?? 0 }
      graph.invalidate()
    }
    control.read(bpm, now, ageMs)
    refresh(now)
  }

  const switchSource = (showDemo: boolean) => {
    const epoch = ++sourceEpoch
    lastBridgeResponse = undefined
    pendingDraw = undefined
    live.reset()
    control.clear()
    demo = showDemo
    demoStep = -1
    demoStarted = Time.ticks
    const receive: OnReading = (bpm, now, ageMs) => {
      if (epoch === sourceEpoch) onReading(bpm, now, ageMs)
    }
    try {
      const stop = stopInput
      stopInput = undefined
      stop?.()
      if (!demo && source === 'analog') stopInput = startAnalog(settings.analog, receive)
      if (!demo && source === 'bridge' && bridgeReady && inputEnabled) {
        const { port = 80, token } = settings.bridge ?? {}
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid bridge port')
        if (!token || !/^[A-Za-z0-9_-]{24,128}$/.test(token)) throw new Error('bridge token is required')
        stopInput = startBridge(target.host, port, token, receive, (responding, now) => {
          if (epoch === sourceEpoch) lastBridgeResponse = responding ? now : undefined
        }, (body, now) => {
          if (epoch === sourceEpoch && live.accept(body, now)) {
            refresh(now)
            if (waveBpm === undefined) graph.invalidate()
          }
        }, showSettings ? allowPeer : undefined)
      }
    } catch (error) {
      trace(bridgeOnly ? '[heartbeat] check the local bridge settings\n' : `[heartbeat] input unavailable ${error}\n`)
    }
    refresh(Time.ticks)
  }

  const toggleMotion = () => {
    const now = Time.ticks
    previewControl.toggle(now)
    refresh(now)
  }
  const stopKatsuMode = () => {
    countdownStarted = undefined
    swayStarted = undefined
    stopPan()
    if (alertNodRunning) stopNod()
    try { stopAlertSound() } catch { usbDiagnostic('alert-sound-error') }
  }
  const pressB = () => {
    const now = Time.ticks
    stopKatsuMode()
    sessionHadAlert = false
    resultStarted = undefined
    settingsShownAt = undefined
    showSessionHeartRate = true
    countdownStarted = now
    refresh(now)
  }
  const pressC = () => {
    const now = Time.ticks
    showSessionHeartRate = false
    if (countdownStarted !== undefined || swayStarted !== undefined) {
      resultScreen.string = sessionHadAlert ? '精神が乱れておる。' : 'こころ穏やか'
      resultStarted = now
    }
    stopKatsuMode()
    refresh(now)
  }

  const settingsViews = settingsURL && settingsCode ? [settingsURL, settingsCode] : []
  new Application(null, {
    skin: panelSkin,
    touchCount: 1,
    commandListLength: 4096,
    displayListLength: 4096,
    contents: [eyes, value, graph, ...settingsViews, messageScreen, triggerBpmLabel, resultScreen],
  })

  const a = platform.button?.a
  if (a) a.onChanged = function () {
    if (!this.read()) return
    const now = Time.ticks
    if (showSettings) {
      showSessionHeartRate = false
      settingsShownAt = now
      if (stopSettings && lan && !gate.active(now)) gate.open(lan.settingsCode(), now)
    }
    if (output) stopNod()
    else {
      startNods(now, 1)
      usbDiagnostic('button-a-nod')
    }
    refresh(now)
  }

  if (preview && simulator.a)
    new simulator.a({
      onPush: (pressed) => {
        if (pressed) toggleMotion()
      },
    })
  if (simulator?.b)
    new simulator.b({
      onPush: (pressed) => {
        if (pressed) pressB()
      },
    })
  const b = platform.button?.b
  if (b)
    b.onChanged = function () {
      if (this.read()) pressB()
    }
  if (simulator?.c)
    new simulator.c({
      onPush: (pressed) => {
        if (pressed) pressC()
      },
    })
  const c = platform.button?.c
  if (c)
    c.onChanged = function () {
      if (this.read()) pressC()
    }

  motion?.monitor(() => {
    inputEnabled = !inputEnabled
    switchSource(false)
  }, refresh)
  switchSource(demo)
  ota?.prepare()
  if (source === 'bridge' && (!bridgeOnly || simulator == null)) {
    try {
      const wifi = settings.bridge?.wifi
      const ssid = bridgeOnly || wifi ? wifi?.ssid : Preference.get('wifi', 'ssid')
      const password = bridgeOnly || wifi ? wifi?.password : Preference.get('wifi', 'password')
      if (typeof ssid === 'string' && ssid.length > 0 && typeof password === 'string') {
        WiFi.mode = WiFi.Mode.station
        const options = { ssid, password }
        let retry: ReturnType<typeof Timer.set> | undefined
        let bridgeLocalIP: string | undefined
        const closeSettings = () => {
          const stop = stopSettings
          stopSettings = undefined
          gate.close()
          if (settingsURL) settingsURL.string = 'Wi-Fi offline'
          try { stop?.() } catch { usbDiagnostic('bridge-settings-stop-error') }
        }
        const reconnect = () => {
          if (retry !== undefined) return
          retry = Timer.set(() => {
            retry = undefined
            try {
              WiFi.connect(options)
            } catch {
              trace('[heartbeat] Wi-Fi reconnect failed\n')
              reconnect()
            }
          }, 5000)
        }
        new WiFi(options, (message) => {
          if (message === WiFi.gotIP) {
            usbDiagnostic('wifi-connected')
            const ip = Net.get('IP')
            if (ota) {
              if (typeof ip === 'string' && ota.start()) usbDiagnostic(`ota-ready ${ip}`)
              else usbDiagnostic('ota-start-error')
            }
            if (retry !== undefined) Timer.clear(retry)
            retry = undefined
            if (typeof ip === 'string' && (ip !== bridgeLocalIP || (settingsURL && !stopSettings))) {
              const changed = ip !== bridgeLocalIP
              bridgeLocalIP = ip
              bridgeReady = true
              if (changed) switchSource(demo)
              if (settingsURL) {
                closeSettings()
                try {
                  stopSettings = startBridgeSettings({
                    ip, gate, allowPeer, now: () => Time.ticks,
                    current: () => ({
                      host: target.host,
                      ready: bridgeReady && inputEnabled && !demo,
                      receiving: lastBridgeResponse !== undefined && elapsed(Time.ticks, lastBridgeResponse) < PULSE_TIMEOUT_MS,
                    }),
                    save: (host) => {
                      const result = target.save(host)
                      if (result === 'saved') switchSource(demo)
                      return result
                    },
                  })
                  settingsURL.string = `http://${ip}:${SETTINGS_PORT}`
                } catch {
                  settingsURL.string = 'Settings unavailable'
                  usbDiagnostic('bridge-settings-start-error')
                }
              }
            }
          } else if (message === WiFi.disconnected) {
            usbDiagnostic('wifi-disconnected')
            bridgeLocalIP = undefined
            closeSettings()
            if (bridgeReady) {
              bridgeReady = false
              switchSource(demo)
            }
            reconnect()
          }
        })
      } else if (bridgeOnly) {
        usbDiagnostic('wifi-config-missing')
        trace('[heartbeat] configure the bridge Wi-Fi in the local manifest\n')
      }
    } catch {
      usbDiagnostic('wifi-error')
      trace('[heartbeat] Wi-Fi unavailable\n')
    }
  }

  Timer.repeat(() => {
    const now = Time.ticks
    if (demo) {
      const step = Math.floor(elapsed(now, demoStarted) / DEMO_STEP_MS) % DEMO_BPM.length
      if (step !== demoStep) {
        demoStep = step
        onReading(DEMO_BPM[step], now)
        return
      }
    }
    refresh(now)
  }, 80)
  trace(`[heartbeat] ready source=${source} driver=${motion ? 'core2-tilt' : 'none'} preview=${preview}\n`)
}

usbDiagnostic('boot-simple-v8')
try {
  startHeartbeat()
} catch (error) {
  usbDiagnostic('wave-start-error ' + String(error).slice(0, 96))
  throw error
}
