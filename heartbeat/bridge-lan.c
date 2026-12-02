#include <stdio.h>
#include "esp_netif.h"
#include "esp_random.h"
#include "xsmc.h"

void xs_heartbeat_station_network(xsMachine *the) {
  esp_netif_t *sta = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
  esp_netif_ip_info_t info;
  xsResult = xsUndefined;
  if (!sta || !esp_netif_is_netif_up(sta) ||
      esp_netif_get_ip_info(sta, &info) != ESP_OK || !info.ip.addr || !info.netmask.addr)
    return;

  char network[32];
  snprintf(network, sizeof(network), IPSTR "/" IPSTR, IP2STR(&info.ip), IP2STR(&info.netmask));
  xsmcSetString(xsResult, network);
}

void xs_heartbeat_settings_code(xsMachine *the) {
  char code[9];
  snprintf(code, sizeof(code), "%08lu", (unsigned long)(esp_random() % 100000000));
  xsmcSetString(xsResult, code);
}
