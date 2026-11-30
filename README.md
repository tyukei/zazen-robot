# 座禅ロボット

M5Stack Core2で動くスタックちゃんの座禅ロボットです。心拍データをWi-Fi経由で受け取り、心拍波形とBPMを表示します。

![座禅中の目と心拍波形、全画面のカウントダウン、発動時のBPM付き「カツ！」](docs/screen-demo.png)

画面イメージ。左から座禅中、Bボタンを押した直後、140 BPM以上で「カツ！」が発動したとき。

| 操作 | 動作 |
| --- | --- |
| A | 縦サーボを1往復 |
| B | 全画面で「3 → 2 → 1」を表示して横揺れを開始。押すたびにやり直す |
| C | カツモードを停止して座禅画面に戻る |
| カツモードで140 BPM以上 | 短い打音、縦サーボ3往復、約3秒間の「カツ！」と発動時のBPM |

Core2 for AWSのPort AでSG90を使用します。横サーボがGPIO33、縦サーボがGPIO32です。

## Core2用にビルド

Moddable SDK 8.3.0（Linux用ツールと `fontbm` を含む）、ESP-IDF 6.0、Node.js、TypeScript 6の `tsc`、Python 3を使います。ESP-IDFの環境を有効にし、`MODDABLE` にSDKディレクトリを指定してから実行します。

```sh
./scripts/build-core2.sh
```

引数なしではデモ心拍で動きます。実測に切り替えるには `manifest.bridge.example.json` を `manifest.local.json` にコピーし、ブリッジのIPv4アドレス・ポート・トークンとCore2のWi-Fi設定を入力します。

```sh
./scripts/build-core2.sh manifest.local.json
```

ブリッジは `GET /bpm` にBearerトークン付きで応答し、`{"version":2,"bpm":72,"beat":1,"ageMs":0}` 形式のJSONを返します。生波形を使う場合、`GET /data` は `{"signals":[123,456]}` 形式を返します。

アプリイメージは `out/tmp/esp32/m5stack_core2/release/zazen-stackchan/xsProj-esp32/build/xs_esp32.bin` に生成されます。初回のUSB書き込みには、同じプロジェクトディレクトリを指定して `idf.py -C <プロジェクトディレクトリ> -p <シリアルポート> flash` を使います。

## Wi-Fi OTAを使う場合

ブリッジ用の `manifest.local.json` の `include` を `./manifest.ota.json` に切り替え、ビルド前に `heartbeat/ota_credentials.h` をローカルで用意します。TLS証明書と秘密鍵をそれぞれ `static const uint8_t ota_certificate[]` と `static const uint8_t ota_private_key[]` に格納し、`OTA_AUTH_HEADER` に `"Bearer <専用トークン>"`、`OTA_BUILD_ID` にビルドIDを定義します。設定と資格情報はGitの管理対象外です。

OTAのHTTPSポートは8443です。書き込み先のCore2を識別できる証明書を使い、更新前後に認証付きの `GET /status` でビルドID、スロット、`confirmed` を確認します。更新する場合は認証付きの `POST /update` にCore2用アプリイメージを送ります。

## フォント

`assets/fonts/k8x12.ttf` © 2015–2021 Num Kadoma。[k8x12](https://littlelimit.net/k8x12.htm)・[利用条件](https://littlelimit.net/font.htm#license)。BPMのOpen SansはModdable SDKに含まれるフォントを使用します。
