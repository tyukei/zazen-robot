# 座禅ロボット

座禅中の心拍を表示し、140 BPM以上になると音と首の動きで「カツ！」と知らせるスタックちゃんです。

![座禅中、カウントダウン、カツ！の画面イメージ](docs/screen-demo.png)

## 始め方

ESP-IDFを有効にし、`MODDABLE` にSDKの場所を設定して、`tsc` にパスを通します。

```sh
git clone https://github.com/tyukei/zazen-robot.git
cd zazen-robot
./scripts/build-core2.sh
idf.py -C out/tmp/esp32/m5stack_core2/release/zazen-stackchan/xsProj-esp32 \
  -p /dev/ttyUSB0 flash
```

USBポート名は接続先に合わせてください。起動後は **Bで開始、Cで停止**。[実測・OTAの設定](docs/setup.md)

## 必要なもの

- M5Stack Core2とSG90サーボ2個（横・縦）
- Moddable SDK 8.3.0（`fontbm` を含む）、ESP-IDF 6.0、Node.js、TypeScript 6、Python 3
- 実測する場合は、Wi-Fiと対応する心拍センサー／ブリッジ
