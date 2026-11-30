export const SG90_FRAME_MS = 16.5
export const SG90_PWM_PERIOD_MS = 18
export const SG90_PWM_HZ = Math.floor(1000 / SG90_PWM_PERIOD_MS)
export const SG90_MIN_US = 500
export const SG90_MAX_US = 2400

// Pan retains the original driver calibration.
export function sg90PanAngle(pan: number, offset = 0) {
  return Math.max(Math.min(pan + 90, 170), 10) + offset
}

export function sg90TiltAngle(tilt: number, offset = 0) {
  return Math.max(45, Math.min(180, 90 + tilt + offset))
}
