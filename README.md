# 座禅ロボット

座禅中の心拍を表示し、100 BPM以上になると音と首の動きで「カツ！」と知らせるスタックちゃんです。

https://github.com/user-attachments/assets/c59fe0d2-15c1-49a8-96bb-294ed573f1a5

https://github.com/user-attachments/assets/c6f116c9-f61e-4aff-abb0-37ae08667635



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

| 画像 | 部品 | 購入先 |
| --- | --- | --- |
| <img src="https://akizukidenshi.com/img/goods/M/117205.jpg" alt="M5Stack Core2 for AWS" width="96"> | M5Stack Core2 for AWS（本体） | [秋月電子](https://akizukidenshi.com/catalog/g/g117205/) |
| <img src="https://akizukidenshi.com/img/goods/M/108761.jpg" alt="SG90マイクロサーボ" width="96"> | SG90サーボ 2個（横・縦） | [秋月電子](https://akizukidenshi.com/catalog/g/g108761/) |
| <img src="https://akizukidenshi.com/img/goods/M/115673.jpg" alt="ESP32-DevKitC-32E開発ボード" width="96"> | ESP32-DevKitC-32E（実測の送信用） | [秋月電子](https://akizukidenshi.com/catalog/g/g115673/) |
| <img src="https://cdn-shop.adafruit.com/145x109/1093-11.jpg" alt="Pulse Sensor Amped アナログ脈波センサー" width="96"> | Pulse Sensor Amped（実測用の購入候補） | [マルツ](https://www.marutsu.co.jp/pc/i/26628080/) |
| <img src="https://akizukidenshi.com/img/goods/M/100315.jpg" alt="ブレッドボード EIC-801" width="96"> | ブレッドボード EIC-801（実測用の試作配線） | [秋月電子](https://akizukidenshi.com/catalog/g/g100315/) |
| <img src="https://akizukidenshi.com/img/goods/M/102315.jpg" alt="オス–オスのジャンパーワイヤーセット" width="96"> | ジャンパーワイヤー オス–オス（ブレッドボード内の配線） | [秋月電子](https://akizukidenshi.com/catalog/g/g102315/) |
| <img src="https://akizukidenshi.com/img/goods/M/108932.jpg" alt="オス–メスのジャンパーワイヤー" width="96"> | ジャンパーワイヤー オス–メス（センサーのオス端子を延長するとき） | [秋月電子](https://akizukidenshi.com/catalog/g/g108932/) |

USBデータケーブルとサーボ配線も用意します。実測には、Wi-FiとCore2の受信仕様に合う送信ファームウェアが必要です。[接続と受信仕様](docs/setup.md#実測のセットアップ)

部品画像は秋月電子通商とAdafruitの商品ページを参照しています。[Pulse Sensor Ampedの画像出典](https://www.adafruit.com/product/1093)

## コードエージェント用

[初回セットアップ用プロンプト](docs/agent-prompts.md#初回セットアップ)・[2回目以降の起動用プロンプト](docs/agent-prompts.md#2回目以降の起動)
