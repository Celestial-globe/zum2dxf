# zum2dxf

[English](README.md) | **日本語**

`.ZUM`（ZUMV2 形式）の図面ファイルを **DXF / SVG / PDF** に変換するツールです。

- **Web版**: https://celestial-globe.github.io/zum2dxf/ （右上で日本語 / English を切り替え）
  ファイルをドロップするだけで変換します。処理はすべてブラウザ内で行い、図面はどこにも送信されません。
- **Python版**: `python/zum2dxf.py`。フォルダ単位の一括変換と、DXF R2010・PDF の出力に対応しています。

> ZUM形式の仕様は公開されていないため、実ファイルの解析だけを基にした**非公式**の対応です。
> 変換結果は必ず元の図面と見比べて確認してください。

## Web版

| ボタン | 出力 |
|---|---|
| DXF をダウンロード | DXF R12。文字コードは「Shift-JIS」（Jw_cad・国産CAD向け）か「Unicodeエスケープ」（AutoCAD等）から選べます |
| SVG | 原寸（mm）の SVG |
| 印刷 / PDF | A3横・原寸で印刷します。印刷先に「PDFに保存」を選ぶと PDF になります |

ローカルで使う場合は、`index.html` をブラウザで開くだけで動きます（`zum.js` を同じフォルダに置いてください）。

## Python版

```
pip install ezdxf matplotlib
python python/zum2dxf.py 図面.ZUM                  # 図面.dxf (R2010, UTF-8)
python python/zum2dxf.py 図面フォルダ -o 出力先      # 一括変換
python python/zum2dxf.py 図面.ZUM --r12 --pdf       # R12(Shift-JIS)版 と A3 PDF も出力
```

PDF の日本語が □ になる場合は、`--pdf-font msgothic.ttc` のように日本語フォントを指定してください。

## 対応状況

| 項目 | 状況 |
|---|---|
| 線分・円・円弧・楕円(弧) | ○ |
| 文字（Shift-JIS、角度、文字幅・高さ） | ○（文字間隔は未反映） |
| 線種（破線・一点鎖線） | △ 推定 |
| 線の太さ・色 | × 元の属性コードごとに画層 `ZUM_xxxx` へ振り分けて出力 |
| ハッチング・塗りつぶし等 | × 該当ファイル未入手 |

変換できないファイルがあった場合は Issue でお知らせください（図面の内容を公開できない場合は、エラーメッセージだけでも助かります）。

## ファイル構造（解析結果）

```
ヘッダ … "ZUMV2" … 図形レコードの並び（ファイル末尾まで）

各レコードの先頭 u16（リトルエンディアン）の下位4bitが図形種別
  0x4 線分 : code(4) + x1,y1,x2,y2 (double) + 線種ピッチ (double)          = 44 byte
  0x8 円弧 : code(4) + cx,cy,rx,ry,開始角,振り角[deg] (double) + 16 byte    = 68 byte
  0xC 文字 : code(4) + x,y,文字幅,文字高 (double) + 文字間隔,角度 (double)
             + 10 byte + 文字数 (u32) + Shift-JIS 文字列（NUL を含む）
レコード直後に「2byte目 0x04・1byte目の下位4bitが0」のタグがあれば、
44 byte の属性ブロック（内容は未解析）
コードの 0x10 / 0x20 ビット = 破線 / 一点鎖線（推定）
座標の単位は mm（用紙座標）
```

図形データの開始位置はファイルによって違う可能性があるため、決め打ちにしていません。
ファイル末尾まで矛盾なく読める位置を探して決めています。

## ライセンス

MIT
