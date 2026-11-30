# 座禅ロボット

座禅中の心拍を表示し、140 BPM以上になると音と首の動きで「カツ！」と知らせるスタックちゃんです。

![座禅中、カウントダウン、カツ！の画面イメージ](docs/screen-demo.png)

## 始め方

[Moddable・ESP-IDFをインストール](docs/install.md)してから実行します。

```sh
git clone https://github.com/tyukei/zazen-robot.git
```

```sh
cd zazen-robot
```

```sh
./scripts/build-core2.sh
```

USBポート名を接続先に合わせて、Core2に書き込みます。

```sh
idf.py -C out/tmp/esp32/m5stack_core2/release/zazen-stackchan/xsProj-esp32 -p /dev/ttyUSB0 flash
```

デモ心拍で起動します。**Bで開始、Cで停止**。[実測・OTAの設定](docs/setup.md)

## 必要なもの

- M5Stack Core2 for AWS、SG90サーボ2個、USBデータケーブル、サーボ配線。[Core2（秋月電子）](https://akizukidenshi.com/catalog/g/g117205/)・[SG90（秋月電子）](https://akizukidenshi.com/catalog/g/g108761)
- 実測用に、送信用ESP32開発ボード、3.3 V対応のアナログ脈波センサー、Wi-Fi。センサーは購入候補です。[ESP32-DevKitC-32E（秋月電子）](https://akizukidenshi.com/catalog/g/g115673/)・[Pulse Sensor Amped（マルツ）](https://www.marutsu.co.jp/pc/i/26628080/)

実測には、Core2の受信仕様に合う送信ファームウェアも必要です。[接続と受信仕様](docs/setup.md#実測のセットアップ)

## コードエージェント用

[初回セットアップ用プロンプト](docs/agent-prompts.md#初回セットアップ)・[2回目以降の起動用プロンプト](docs/agent-prompts.md#2回目以降の起動)
