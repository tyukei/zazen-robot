export const PULSE_TIMEOUT_MS = 3000
export const DEMO_BPM = [72, 74, 76, 108, 109, 105, 82, 78] as const
export const DEMO_STEP_MS = 1500
export const PREVIEW_DURATION_MS = 1130
export const PULSE_REACTION_INTERVAL_MS = 2000

export function elapsed(now: number, then: number): number {
  return (now - then) >>> 0
}

function validBpm(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 30 && value <= 200
}

export function validPulseReading(bpm: number | null, ageMs: number): bpm is number {
  return validBpm(bpm) && Number.isInteger(ageMs) && ageMs >= 0 && ageMs < PULSE_TIMEOUT_MS
}

function parseBridgePayload(body: string) {
  try {
    const sample = JSON.parse(body) as { version?: unknown; bpm?: unknown; beat?: unknown; ageMs?: unknown } | null
    if (sample?.version !== 2) return
    const { bpm, beat, ageMs } = sample
    if (bpm === null && beat === null && ageMs === null) return null
    if (!validBpm(bpm)) return
    if (typeof beat !== 'number' || !Number.isInteger(beat) || beat < 0 || beat > 0xffffffff) return
    if (typeof ageMs !== 'number' || !Number.isInteger(ageMs) || ageMs < 0) return
    return { bpm, beat, ageMs }
  } catch {
    return
  }
}

function freshBridgeSample(sample: ReturnType<typeof parseBridgePayload>, requestMs: number) {
  if (!sample || !Number.isInteger(requestMs) || requestMs < 0 || sample.ageMs + requestMs >= PULSE_TIMEOUT_MS) return
  return { ...sample, ageMs: sample.ageMs + requestMs }
}

export function readBridgeSample(body: string, requestMs: number) {
  return freshBridgeSample(parseBridgePayload(body), requestMs)
}

export class BridgeReadings {
  #lastBeat?: number

  // undefined is a duplicate. null requires the receiver to clear its baseline.
  accept(body: string, requestMs: number, onResponse?: (responding: boolean) => void) {
    const payload = parseBridgePayload(body)
    onResponse?.(payload !== undefined)
    const sample = freshBridgeSample(payload, requestMs)
    if (!sample) return null
    const previous = this.#lastBeat
    if (sample.beat === previous) return
    this.#lastBeat = sample.beat
    // Reject backwards IDs while allowing counter wrap. v2 carries no boot identifier.
    if (previous !== undefined && elapsed(sample.beat, previous) > 0x7fffffff) return null
    return sample
  }
}

export class PulseReaction {
  #bpm?: number
  #sampleAt = 0
  #previous?: number
  #ready = false
  #lastReaction?: number

  clear() {
    this.#bpm = undefined
    this.resetBaseline()
  }

  resetBaseline() {
    this.#previous = undefined
    this.#ready = false
  }

  bpm(now: number): number | undefined {
    if (this.#bpm !== undefined && elapsed(now, this.#sampleAt) >= PULSE_TIMEOUT_MS) this.clear()
    return this.#bpm
  }

  observe(
    bpm: number,
    now: number,
    ageMs = 0,
    mode: 'display' | 'baseline' | 'reaction' | 'reserve' | 'cooldown' = 'reaction',
  ): boolean {
    this.bpm(now)
    this.#bpm = bpm
    this.#sampleAt = now - ageMs
    if (mode === 'display') return false
    const rise = this.#previous === undefined ? 0 : bpm - this.#previous
    const elevated = bpm >= 100 || rise >= 20
    // During the output interval, only ordinary readings can update the baseline.
    if (mode === 'cooldown' && (bpm >= 95 || elevated)) return false
    this.#previous = bpm

    if (elevated && (mode === 'reaction' || mode === 'reserve')) {
      if (!this.#ready) return false
      this.#ready = false
      if (mode === 'reserve') return true
      if (this.#lastReaction !== undefined && elapsed(now, this.#lastReaction) < PULSE_REACTION_INTERVAL_MS)
        return false
      this.#lastReaction = now
      return true
    }

    if (bpm < 95) this.#ready = true
    return false
  }
}

export type PreviewEvent = 'start' | 'step' | 'complete' | 'canceled'

export class HeartbeatPreview {
  #reaction = new PulseReaction()
  #armed = false
  #startedAt?: number

  constructor(
    private readonly enabled: boolean,
    private readonly emit: (event: PreviewEvent, elapsedMs?: number) => void,
  ) {}

  get armed() {
    return this.#armed
  }

  get moving() {
    return this.#startedAt !== undefined
  }

  advance(now: number) {
    const bpm = this.#reaction.bpm(now)
    if (bpm === undefined) this.#disarm()
    const startedAt = this.#startedAt
    if (startedAt !== undefined) {
      const ms = elapsed(now, startedAt)
      if (ms >= PREVIEW_DURATION_MS) {
        this.#startedAt = undefined
        this.emit('complete')
      } else {
        this.emit('step', ms)
      }
    }
    return bpm
  }

  toggle(now: number) {
    if (this.#armed) this.#disarm()
    else if (this.enabled && this.advance(now) !== undefined) {
      this.#reaction.resetBaseline()
      this.#armed = true
    }
  }

  clear() {
    this.#reaction.clear()
    this.#disarm()
  }

  read(bpm: number | null, now: number, ageMs = 0) {
    if (!validPulseReading(bpm, ageMs)) {
      this.clear()
      return
    }
    // Check the previous sample before replacing it, including at the exact deadline.
    this.advance(now)
    if (this.#reaction.observe(bpm, now, ageMs, this.#armed && !this.moving ? 'reaction' : 'display')) {
      this.#startedAt = now
      this.emit('start', 0)
    }
  }

  #disarm() {
    this.#armed = false
    this.#reaction.resetBaseline()
    if (this.#startedAt !== undefined) {
      this.#startedAt = undefined
      this.emit('canceled')
    }
  }
}

export class AnalogPulse {
  #lastSample?: number
  #lastRaw = 0
  #windowAt = 0
  #count = 0
  #min = Infinity
  #max = -Infinity
  #smoothed?: number
  #threshold?: { high: number; low: number }
  #below = false
  #edge?: { at: number; low: number }
  #completedAt?: number
  #interval?: number

  constructor(
    private readonly minAmplitude: number,
    private readonly maxAmplitude: number,
  ) {}

  reset() {
    this.#lastSample = undefined
    this.#smoothed = undefined
    this.#threshold = undefined
    this.#clearBeats()
  }

  #clearBeats() {
    this.#below = false
    this.#edge = undefined
    this.#completedAt = undefined
    this.#interval = undefined
  }

  // undefined means no new beat. null means the current reading is unusable.
  update(raw: number, now: number): number | null | undefined {
    const interrupted =
      this.#lastSample !== undefined &&
      (elapsed(now, this.#lastSample) > 150 || Math.abs(raw - this.#lastRaw) > this.maxAmplitude)
    if (this.#lastSample === undefined || interrupted) {
      this.reset()
      this.#startWindow(now)
    }
    this.#lastSample = now
    this.#lastRaw = raw
    const signal = this.#smoothed === undefined ? raw : (this.#smoothed + raw) / 2
    this.#smoothed = signal
    this.#min = Math.min(this.#min, signal)
    this.#max = Math.max(this.#max, signal)
    this.#count++

    if (elapsed(now, this.#windowAt) >= 2000) {
      const amplitude = this.#max - this.#min
      const usable = this.#count >= 50 && amplitude >= this.minAmplitude && amplitude <= this.maxAmplitude
      this.#threshold = usable ? { high: this.#min + amplitude * 0.7, low: this.#min + amplitude * 0.5 } : undefined
      this.#startWindow(now)
      if (!usable) {
        this.#clearBeats()
        return null
      }
    }

    if (interrupted) return null
    if (!this.#threshold) return
    const { high, low } = this.#threshold
    const edge = this.#edge
    if (edge) {
      const width = elapsed(now, edge.at)
      if (width > 1000) {
        this.#clearBeats()
        return null
      }
      if (signal > edge.low) return
      this.#edge = undefined
      this.#below = true
      if (width < 40) {
        this.#clearBeats()
        return null
      }

      const interval = this.#completedAt === undefined ? 0 : elapsed(edge.at, this.#completedAt)
      this.#completedAt = edge.at
      if (interval === 0) return
      if (interval < 300 || interval > 2000) {
        this.#interval = undefined
        return null
      }
      const previous = this.#interval
      this.#interval = interval
      if (previous === undefined || Math.abs(interval - previous) > Math.max(60, interval * 0.15)) return
      return Math.round(60000 / interval)
    }

    if (this.#completedAt !== undefined && elapsed(now, this.#completedAt) > 2000) {
      this.#clearBeats()
      return null
    }
    if (signal <= low) this.#below = true
    if (this.#below && signal >= high) {
      // Evaluate the interval only after this wave returns below its original low threshold.
      this.#edge = { at: now, low }
      this.#below = false
    }
  }

  #startWindow(now: number) {
    this.#windowAt = now
    this.#count = 0
    this.#min = Infinity
    this.#max = -Infinity
  }
}
