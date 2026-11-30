import PWM from 'embedded:io/pwm'
import { SG90_MAX_US, SG90_MIN_US, SG90_PWM_HZ, SG90_PWM_PERIOD_MS, sg90PanAngle, sg90TiltAngle } from 'sg90-calibration'

function openServoPwm(pin: number, servoAngle: (degrees: number) => number) {
  const pwm = new PWM({ pin, hz: SG90_PWM_HZ }) as PWM & { close(): void }
  const range = 2 ** pwm.resolution - 1
  const periodUs = SG90_PWM_PERIOD_MS * 1000
  const min = Math.ceil((SG90_MIN_US / periodUs) * range)
  const max = Math.floor((SG90_MAX_US / periodUs) * range)
  return {
    writeAngle(degrees: number) {
      pwm.write(Math.round(min + (servoAngle(degrees) / 180) * (max - min)))
    },
    close() {
      try {
        pwm.write(0)
      } finally {
        pwm.close()
      }
    },
  }
}

// Port A on the old Core2 for AWS.
export function openTiltPwm() {
  return openServoPwm(32, sg90TiltAngle)
}

export function openPanPwm() {
  return openServoPwm(33, sg90PanAngle)
}
