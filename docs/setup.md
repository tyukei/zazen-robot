# セットアップと操作

| 操作 | 動作 |
| --- | --- |
| A | 縦サーボを1往復。ブリッジモードでは設定URLと保存用コードを10秒間表示 |
| B | 全画面で「3 → 2 → 1」を表示して横揺れを開始。押すたびにやり直す |
| C | カツモードを停止。Bを押してから「カツ！」が一度でも出た場合は「精神が乱れておる。」、出なければ「こころ穏やか」を5秒間表示 |
| カツモードで100 BPM以上 | 短い打音、縦サーボ3往復、約3秒間の「カツ！」と発動時のBPM |

ブリッジモードでは、Bを押すと心拍の数字が表示されます。AまたはCを押すと、次にBを押すまで心拍の数字を隠します。

Core2 for AWSのPort AでSG90を使用します。横サーボがGPIO33、縦サーボがGPIO32です。

## 実測のセットアップ

送信側は `esp32dev` 構成のESP32です。アナログ脈波センサーを3.3 Vで給電し、GNDを共有してアナログ出力を送信側のGPIO34に接続します。Pulse Sensor Ampedはこの構成で使える仕様の購入候補で、今回使った実機のセンサー型番は未確認です。[PulseSensor仕様](https://pulsesensor.com/products/pulse-sensor-amped)

Core2と送信側ESP32を、端末間通信とmDNS（UDP 5353）が使える同じWi-Fiにつなぎます。HeartRateAppの `zazen-heart.local` 対応版を送信側で使い、送信側の `HEARTBEAT_TOKEN` とCore2のブリッジトークンをそろえます。同じWi-Fiに置く `zazen-heart.local` の送信機は1台です。[送信側の実装](https://github.com/tyukei/HeartRateApp)

Core2側は [ツールを導入](install.md)したあと、リポジトリのルートで設定テンプレートをコピーします。

```sh
cp manifest.bridge.example.json manifest.local.json
```

`manifest.local.json` でブリッジの `host` を `zazen-heart.local` に設定し、ポート・トークンとCore2のWi-Fi設定を入力します。固定IPv4を使う既存設定も使えます。送信側がDHCPでアドレスを変える環境ではホスト名を使います。

```sh
./scripts/build-core2.sh manifest.local.json
```

ブリッジは `GET /bpm` のBearerトークンを検証し、`{"version":2,"bpm":72,"beat":1,"ageMs":0}` 形式のJSONを返します。`beat` は拍ごとの連番、`ageMs` は測定値の経過時間（ミリ秒）です。生波形を使う場合、`GET /data` は `{"signals":[123,456]}` 形式でADCサンプルを返します。

アプリイメージは `out/tmp/esp32/m5stack_core2/release/zazen-stackchan/xsProj-esp32/build/xs_esp32.bin` に生成されます。初回のUSB書き込みには、同じプロジェクトディレクトリを指定して `idf.py -C <プロジェクトディレクトリ> -p <シリアルポート> flash` を使います。

## スマホで接続先を変更する

Core2がWi-Fiにつながった状態でAボタンを押すと、画面上部に `http://<Core2のIP>:8080` と8桁の保存用コードが10秒間表示されます。同じWi-FiのスマホからそのURLを開くと、センサーが停止中でも現在の接続先と受信状態を確認できます。接続先を保存する際に使うコードは、発行から2分間有効です。

接続先には `.local` 名またはCore2と同じサブネットのプライベートIPv4を指定できます。保存するとすぐ切り替わり、電源を入れ直しても保持されます。「自動設定に戻す」を選ぶと `zazen-heart.local` に戻ります。受信状態は「状態を更新」で読み直せます。

設定画面は信頼できる同じWi-Fi内で使うHTTPページです。OTAは引き続きHTTPSポート8443を使います。設定画面への入力は接続先と本体に表示されたコードのみです。

## Wi-Fi OTAを使う場合

ブリッジ用の `manifest.local.json` の `include` を `./manifest.ota.json` に切り替え、ビルド前に `heartbeat/ota_credentials.h` をローカルで用意します。TLS証明書と秘密鍵をそれぞれ `static const uint8_t ota_certificate[]` と `static const uint8_t ota_private_key[]` に格納し、`OTA_AUTH_HEADER` に `"Bearer <専用トークン>"`、`OTA_BUILD_ID` にビルドIDを定義します。設定と資格情報はGitの管理対象外です。

OTAのHTTPSポートは8443です。書き込み先のCore2を識別できる証明書を使い、更新前後に認証付きの `GET /status` でビルドID、スロット、`confirmed` を確認します。更新する場合は認証付きの `POST /update` にCore2用アプリイメージを送ります。

## フォント

`assets/fonts/k8x12.ttf` © 2015–2021 Num Kadoma。[k8x12](https://littlelimit.net/k8x12.htm)・[利用条件](https://littlelimit.net/font.htm#license)。BPMのOpen SansはModdable SDKに含まれるフォントを使用します。
