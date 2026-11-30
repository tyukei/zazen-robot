# ModdableとESP-IDFのインストール

Ubuntuのx86-64向けです。Node.js 22とnpmを用意してください。[Node.js](https://nodejs.org/ja/download)

## 1. ビルドに必要なパッケージ

```sh
sudo apt update
```

```sh
sudo apt install build-essential git curl unzip flex bison gperf cmake ninja-build ccache dfu-util libffi-dev libssl-dev libfreetype-dev libglib2.0-dev python3 python3-venv python3-pip python-is-python3
```

## 2. Moddable SDK 8.3.0

このプロジェクトで確認したリリースを取得します。[Moddable SDK 8.3.0](https://github.com/Moddable-OpenSource/moddable/releases/tag/8.3.0)

```sh
git clone --branch 8.3.0 --depth 1 https://github.com/Moddable-OpenSource/moddable.git "$HOME/moddable"
```

```sh
export MODDABLE="$HOME/moddable"
```

```sh
mkdir -p "$MODDABLE/build/bin/lin/release"
```

```sh
curl -fL https://github.com/Moddable-OpenSource/moddable/releases/download/8.3.0/moddable-tools-lin64.zip -o "$MODDABLE/moddable-tools-lin64.zip"
```

```sh
unzip "$MODDABLE/moddable-tools-lin64.zip" -d "$MODDABLE/build/bin/lin/release"
```

フォント変換に使う `fontbm` をビルドして、SDKのツールフォルダに入れます。[fontbm](https://github.com/vladimirgamalyan/fontbm)

```sh
git clone https://github.com/vladimirgamalyan/fontbm.git "$HOME/fontbm"
```

```sh
cmake -S "$HOME/fontbm" -B "$HOME/fontbm/build" -DCMAKE_BUILD_TYPE=Release
```

```sh
cmake --build "$HOME/fontbm/build" --target fontbm --parallel
```

```sh
install -m 755 "$HOME/fontbm/build/fontbm" "$MODDABLE/build/bin/lin/release/fontbm"
```

## 3. ESP-IDF 6.0とTypeScript 6

ESP32向けのツールチェーンを入れます。[ESP-IDF 6.0の公式手順](https://docs.espressif.com/projects/esp-idf/en/v6.0/esp32/get-started/index.html)

```sh
git clone --branch v6.0 --recursive https://github.com/espressif/esp-idf.git "$HOME/esp-idf-v6.0"
```

```sh
"$HOME/esp-idf-v6.0/install.sh" esp32
```

```sh
npm install --prefix "$HOME/.local/zazen-tools" typescript@6
```

## 4. ビルド前に毎回設定

新しいターミナルでは、以下の3行を実行します。

```sh
export MODDABLE="$HOME/moddable"
```

```sh
source "$HOME/esp-idf-v6.0/export.sh"
```

```sh
export PATH="$HOME/.local/zazen-tools/node_modules/.bin:$MODDABLE/build/bin/lin/release:$PATH"
```

[READMEのビルド・書き込み手順に戻る](../README.md#始め方)
