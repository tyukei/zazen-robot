#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include "esp_app_format.h"
#include "esp_https_server.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "xsmc.h"
#include "ota_credentials.h"

static httpd_handle_t server;
static esp_timer_handle_t confirmation_timer;

static bool pending_verification(void) {
  esp_ota_img_states_t state;
  const esp_partition_t *app = esp_ota_get_running_partition();
  return app && esp_ota_get_state_partition(app, &state) == ESP_OK &&
      state == ESP_OTA_IMG_PENDING_VERIFY;
}

static void rollback_unconfirmed(void *arg) {
  (void)arg;
  if (pending_verification())
    esp_ota_mark_app_invalid_rollback_and_reboot();
}

static bool authorized(httpd_req_t *req) {
  char header[sizeof(OTA_AUTH_HEADER)];
  const size_t length = sizeof(OTA_AUTH_HEADER) - 1;
  if (httpd_req_get_hdr_value_len(req, "Authorization") != length ||
      httpd_req_get_hdr_value_str(req, "Authorization", header, sizeof(header)) != ESP_OK)
    return false;
  unsigned difference = 0;
  for (size_t i = 0; i < length; i++)
    difference |= (unsigned char)header[i] ^ (unsigned char)OTA_AUTH_HEADER[i];
  return difference == 0;
}

static esp_err_t reject(httpd_req_t *req, const char *status, const char *body) {
  httpd_resp_set_status(req, status);
  httpd_resp_set_hdr(req, "Connection", "close");
  return httpd_resp_sendstr(req, body);
}

static esp_err_t status_request(httpd_req_t *req) {
  if (!authorized(req))
    return reject(req, "401 Unauthorized", "Unauthorized");
  const esp_partition_t *app = esp_ota_get_running_partition();
  char body[144];
  int length = snprintf(body, sizeof(body),
      "{\"build\":\"%s\",\"slot\":\"%s\",\"confirmed\":%s}",
      OTA_BUILD_ID, app ? app->label : "unknown",
      pending_verification() ? "false" : "true");
  if (length <= 0 || (size_t)length >= sizeof(body))
    return reject(req, "500 Internal Server Error", "Status unavailable");
  httpd_resp_set_type(req, "application/json");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  return httpd_resp_send(req, body, length);
}

static esp_err_t update_request(httpd_req_t *req) {
  if (!authorized(req))
    return reject(req, "401 Unauthorized", "Unauthorized");
  const esp_partition_t *slot = esp_ota_get_next_update_partition(NULL);
  if (!slot || req->content_len < sizeof(esp_image_header_t) ||
      req->content_len > slot->size)
    return reject(req, "400 Bad Request", "Invalid application size");

  uint8_t buffer[4096];
  size_t have = 0;
  while (have < sizeof(esp_image_header_t)) {
    int received = httpd_req_recv(req, (char *)buffer + have,
                                 sizeof(esp_image_header_t) - have);
    if (received <= 0)
      return reject(req, "400 Bad Request", "Incomplete application header");
    have += received;
  }
  esp_image_header_t image;
  memcpy(&image, buffer, sizeof(image));
  if (image.magic != ESP_IMAGE_HEADER_MAGIC || image.chip_id != ESP_CHIP_ID_ESP32)
    return reject(req, "400 Bad Request", "Invalid application header");

  esp_ota_handle_t handle;
  if (esp_ota_begin(slot, req->content_len, &handle) != ESP_OK)
    return reject(req, "503 Service Unavailable", "Update unavailable");
  size_t remaining = req->content_len;
  for (;;) {
    if (esp_ota_write(handle, buffer, have) != ESP_OK) {
      esp_ota_abort(handle);
      return reject(req, "400 Bad Request", "Application write failed");
    }
    remaining -= have;
    if (!remaining)
      break;
    const size_t count = remaining < sizeof(buffer) ? remaining : sizeof(buffer);
    const int received = httpd_req_recv(req, (char *)buffer, count);
    if (received <= 0) {
      esp_ota_abort(handle);
      return reject(req, "400 Bad Request", "Incomplete application body");
    }
    have = received;
  }
  if (esp_ota_end(handle) != ESP_OK)
    return reject(req, "400 Bad Request", "Application verification failed");
  esp_app_desc_t descriptor;
  if (esp_ota_get_partition_description(slot, &descriptor) != ESP_OK ||
      strncmp(descriptor.project_name, "xs_esp32", sizeof(descriptor.project_name)))
    return reject(req, "400 Bad Request", "Application project mismatch");
  if (esp_ota_set_boot_partition(slot) != ESP_OK)
    return reject(req, "500 Internal Server Error", "Could not select update");
  httpd_resp_set_type(req, "application/json");
  httpd_resp_set_hdr(req, "Connection", "close");
  httpd_resp_sendstr(req, "{\"accepted\":true}");
  vTaskDelay(pdMS_TO_TICKS(500));
  esp_restart();
  return ESP_OK;
}

void xs_prepare_ota(xsMachine *the) {
  (void)the;
  if (!pending_verification() || confirmation_timer)
    return;
  const esp_timer_create_args_t args = {
    .callback = rollback_unconfirmed, .name = "ota-confirm",
  };
  if (esp_timer_create(&args, &confirmation_timer) != ESP_OK ||
      esp_timer_start_once(confirmation_timer, 90000000) != ESP_OK)
    rollback_unconfirmed(NULL);
}

void xs_start_ota(xsMachine *the) {
  if (server) {
    xsmcSetTrue(xsResult);
    return;
  }
  xsmcSetFalse(xsResult);
  httpd_ssl_config_t settings = HTTPD_SSL_CONFIG_DEFAULT();
  settings.port_secure = 8443;
  settings.servercert = ota_certificate;
  settings.servercert_len = sizeof(ota_certificate);
  settings.prvtkey_pem = ota_private_key;
  settings.prvtkey_len = sizeof(ota_private_key);
  settings.httpd.stack_size = 12288;
  settings.httpd.max_open_sockets = 2;
  settings.httpd.recv_wait_timeout = 12;
  settings.httpd.lru_purge_enable = true;
  if (httpd_ssl_start(&server, &settings) != ESP_OK)
    return;
  const httpd_uri_t status = {.uri = "/status", .method = HTTP_GET, .handler = status_request};
  const httpd_uri_t update = {.uri = "/update", .method = HTTP_POST, .handler = update_request};
  if (httpd_register_uri_handler(server, &status) != ESP_OK ||
      httpd_register_uri_handler(server, &update) != ESP_OK ||
      (pending_verification() && esp_ota_mark_app_valid_cancel_rollback() != ESP_OK)) {
    httpd_ssl_stop(server);
    server = NULL;
    return;
  }
  if (confirmation_timer) {
    esp_timer_stop(confirmation_timer);
    esp_timer_delete(confirmation_timer);
    confirmation_timer = NULL;
  }
  xsmcSetTrue(xsResult);
}
