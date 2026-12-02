#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

manifest=${1:-manifest.json}
: "${MODDABLE:?Set MODDABLE to the Moddable SDK directory}"
: "${IDF_PATH:?Activate the ESP-IDF 6.0 build environment first}"
export PATH="$MODDABLE/build/bin/lin/release:$PATH"

out="$PWD/out"
build="$out/tmp/esp32/m5stack_core2/release/zazen-stackchan"
project="$build/xsProj-esp32"
mkdir -p "$out"
mcconfig "$manifest" -p esp32/m5stack_core2 -o "$out"
cp partitions.csv "$project/partitions.csv"

make_options=(-f "$build/makefile")
includes=$(mktemp)
trap 'rm -f "$includes"' EXIT

if grep -Fq '/heartbeat/ota.c' "$build/makefile"; then
  if [[ ! -f heartbeat/ota_credentials.h ]]; then
    echo "Configure heartbeat/ota_credentials.h before building an OTA-enabled image." >&2
    exit 1
  fi
  cat > "$includes" <<'MAKEFILE'
C_INCLUDES += $(addprefix -I$(IDF_PATH)/components/,app_update/include esp_partition/include esp_timer/include bootloader_support/include esp_https_server/include esp_http_server/include http_parser esp-tls mbedtls/mbedtls/include mbedtls/mbedtls/tf-psa-crypto/include mbedtls/mbedtls/tf-psa-crypto/drivers/builtin/include)
$(TMP_DIR)/ota.c.o: $(MAIN_DIR)/heartbeat/ota_credentials.h
MAKEFILE
  # Keep ota.c as the first prerequisite, as the generated recipe uses $<.
  make_options+=(-f "$includes")
  ota=true
else
  ota=false
fi

python3 - "$project" "$ota" <<'PY'
from pathlib import Path
import sys

project = Path(sys.argv[1])
path = project / "sdkconfig.mc"
lines = path.read_text().splitlines()
# ESP-IDF 6.0's Kconfig loader can fail on disabled options in unset choices.
options = [line for line in lines if not (line.startswith("CONFIG_") and line.endswith(("=n", "=")))]
if sys.argv[2] == "true":
    options += ["CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y", "CONFIG_ESP_HTTPS_SERVER_ENABLE=y"]
    # HTTPS uses three internal sockets in addition to its two client sockets.
    # Leave room for the settings server and heartbeat connection as well.
    socket_option = "CONFIG_LWIP_MAX_SOCKETS="
    for config_path, config_options in [(path, options), (project / "sdkconfig", None)]:
        if config_options is None:
            if not config_path.exists():
                continue
            config_options = config_path.read_text().splitlines()
        sockets = max([8] + [int(line.removeprefix(socket_option))
                             for line in config_options if line.startswith(socket_option)])
        config_options[:] = [line for line in config_options if not line.startswith(socket_option)]
        config_options.append(f"{socket_option}{sockets}")
        if config_path != path:
            config_path.write_text("\n".join(config_options) + "\n")
path.write_text("\n".join(options) + "\n")
PY

make "${make_options[@]}" FONTBM="$MODDABLE/build/bin/lin/release/fontbm" precursor
idf.py -C "$project" -D ESP32_SUBCLASS=esp32 -D ESP32=1 -D "TMP_DIR=$build" \
  -D "SDKCONFIG_DEFAULTS=$project/sdkconfig.mc" -D "SDKCONFIG_HEADER=$project/build/config/sdkconfig.h" build
echo "Application image: $project/build/xs_esp32.bin"
