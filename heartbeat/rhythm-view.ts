import { elapsed } from 'heartbeat/pulse'

// The sender batches one smoothed ADC sample per 20 ms at /data.
export class LiveSignal {
  readonly points = new Uint16Array(100)
  count = 0
  cursor = 0
  received?: number
  private index = 0
  private lastPeak?: number
  private below = false
  estimate?: number
  reset() {
    this.count = this.cursor = this.index = 0
    this.received = this.lastPeak = this.estimate = undefined
    this.below = false
  }
  accept(body: string, now: number) {
    let samples: unknown
    try { samples = JSON.parse(body).signals } catch { return false }
    if (!Array.isArray(samples) || !samples.length || samples.length > 64 ||
        !samples.every(n => Number.isInteger(n) && n >= 0 && n <= 4095)) return false
    if (this.received === undefined || elapsed(now, this.received) > 1000) this.reset()
    for (const sample of samples) {
      this.points[this.cursor] = sample
      this.cursor = (this.cursor + 1) % this.points.length
      this.count = Math.min(this.count + 1, this.points.length)
      this.index++
      const {low, high} = this.range()
      if (high - low >= 16) {
        if (sample <= low + (high - low) * .4) this.below = true
        else if (this.below && sample >= low + (high - low) * .7) {
          this.below = false
          const interval = this.lastPeak === undefined ? 0 : this.index - this.lastPeak
          if (!interval || interval >= 14) {
            this.lastPeak = this.index
            this.estimate = interval >= 14 && interval <= 100 ? Math.round(3000 / interval) : undefined
          }
        }
      }
      if (this.lastPeak !== undefined && this.index - this.lastPeak > 100) this.estimate = undefined
    }
    this.received = now
    return true
  }
  range() {
    let low = 4095, high = 0
    for (let i = 0; i < this.count; i++) {
      low = Math.min(low, this.points[i])
      high = Math.max(high, this.points[i])
    }
    return {low, high}
  }
}
