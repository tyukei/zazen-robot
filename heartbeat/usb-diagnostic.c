#include <string.h>
#include "driver/uart.h"
#include "xsmc.h"

static bool ready = false;
void xs_chu23_usb_diagnostic(xsMachine *the) {
  if (!ready) {
    const uart_config_t config = {
      .baud_rate = 115200,
      .data_bits = UART_DATA_8_BITS,
      .parity = UART_PARITY_DISABLE,
      .stop_bits = UART_STOP_BITS_1,
      .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
      .source_clk = UART_SCLK_DEFAULT,
    };
    if (uart_param_config(UART_NUM_0, &config) != ESP_OK)
      return;
    if (uart_set_pin(UART_NUM_0, 1, 3, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE) != ESP_OK)
      return;
    if (!uart_is_driver_installed(UART_NUM_0) &&
        uart_driver_install(UART_NUM_0, 256, 0, 0, NULL, 0) != ESP_OK)
      return;
    ready = true;
  }
  const char *message = xsmcToString(xsArg(0));
  uart_write_bytes(UART_NUM_0, "CHU23_RX ", 9);
  uart_write_bytes(UART_NUM_0, message, strlen(message));
  uart_write_bytes(UART_NUM_0, "\n", 1);
}
