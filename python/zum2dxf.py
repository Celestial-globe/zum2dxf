#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ZUM (ZUMV2) drawing file -> DXF / PDF converter
ZUM (ZUMV2) 図面ファイル → DXF / PDF 変換スクリプト

Usage / 使い方:
    pip install ezdxf matplotlib
    python zum2dxf.py drawing.ZUM [--r12] [--pdf] [-o out_dir] [--lang en|ja]

1ファイルの解析結果から作った非公式のコンバーターです。
対応している図形: 線分・円・円弧・楕円(弧)・文字

使い方:
    pip install ezdxf matplotlib
    python zum2dxf.py 図面.ZUM                 # 図面.dxf を出力
    python zum2dxf.py 図面フォルダ -o 出力先     # フォルダ内の .ZUM を一括変換
    python zum2dxf.py 図面.ZUM --r12 --pdf      # R12(Shift-JIS)版とPDFも出力

ファイル構造(解析結果):
    ヘッダ ... "ZUMV2" ... 図形レコードの並び(ファイル末尾まで)
    ヘッダ sig+0x14 の double が縮尺 (1:S)。座標は実寸 mm (用紙上の位置 × S)
    各レコード先頭の u16 コード(リトルエンディアン)の下位4bitが図形種別
        0x0 点   : code(4) + x,y,x,y(double) + 8byte                           = 44byte
        0x4 線分 : code(4) + x1,y1,x2,y2(double) + 線種ピッチ(double)      = 44byte
        0x8 円弧 : code(4) + cx,cy,rx,ry,開始角,振り角(double) + 16byte     = 68byte
        0xC 文字 : code(4) + x,y,文字幅,文字高(double) + 間隔,角度(double)
                   + 10byte + 文字数(u32) + Shift-JIS文字列(NUL含む)
    レコードの直後に 2byte目が 0x04 のタグ(1byte目の下位4bitが0)が続く場合は
    44byte の属性ブロック(内容は未解析)として読み飛ばす
    コードの 0x10 / 0x20 ビットは破線 / 一点鎖線と推定
"""
import argparse
import locale
import math
import os
import struct
import sys
from pathlib import Path

POINT, LINE, ARC, TEXT = 0x0, 0x4, 0x8, 0xC
PAPERS = [("A4", 297, 210), ("A3", 420, 297), ("A2", 594, 420),
          ("A1", 841, 594), ("A0", 1189, 841)]


class Drawing(list):
    """図形リスト + 縮尺 / list of entities plus drawing scale (1:scale)"""
    scale = 1.0


class ZumError(Exception):
    pass


def _detect_lang():
    v = (os.environ.get("LANG") or os.environ.get("LC_ALL") or "")
    if not v:
        try:
            v = locale.getlocale()[0] or ""
        except Exception:
            v = ""
    return "ja" if v.lower().startswith("ja") else "en"


LANG = _detect_lang()
MSG = {
    "ja": {
        "no_sig": "ZUMV2 の署名が見つかりません(未対応の形式の可能性)",
        "parse": "図形データを末尾まで解釈できませんでした",
        "ok": "OK  {name}: {paper} 1/{scale}  線{L} 円弧{A} 文字{T} 点{P} -> {out}",
        "done": "完了: {ok}/{n} 件",
        "desc": "ZUM図面を DXF/PDF に変換",
        "inputs": ".ZUMファイルまたはフォルダ",
        "outdir": "出力先(省略時は入力と同じ場所)",
        "r12": "R12(Shift-JIS)版DXFも出力",
        "pdf": "A3原寸PDFも出力",
        "font": "DXFに指定するフォント",
        "pdf_font": "PDF描画用フォント(例: NotoSansCJK-Regular.ttc)",
        "lang": "表示言語 (ja / en)",
    },
    "en": {
        "no_sig": "ZUMV2 signature not found (unsupported format?)",
        "parse": "Could not parse the drawing data to the end of the file",
        "ok": "OK  {name}: {paper} 1:{scale}, {L} lines, {A} arcs, {T} texts, {P} points -> {out}",
        "done": "Done: {ok}/{n} file(s)",
        "desc": "Convert ZUM drawings to DXF/PDF",
        "inputs": ".ZUM files or folders",
        "outdir": "output folder (default: next to the input)",
        "r12": "also write an R12 (Shift-JIS) DXF",
        "pdf": "also write an A3 1:1 PDF",
        "font": "font name stored in the DXF text style",
        "pdf_font": "font used to render the PDF (e.g. NotoSansCJK-Regular.ttc)",
        "lang": "message language (ja / en)",
    },
}


def _(key, **kw):
    return MSG[LANG][key].format(**kw)


# ---------------------------------------------------------------- 解析
def _parse_from(d: bytes, p: int):
    """位置 p から図形レコードを末尾まで読む。途中で破綻したら None。"""
    ents = Drawing()
    n = len(d)
    dbl = lambda o, k: struct.unpack_from("<%dd" % k, d, o)
    while p < n:
        if p + 4 > n:
            return None
        code = struct.unpack_from("<H", d, p)[0]
        t = code & 0x0F
        if code & 0xFFF0 == 0:  # 実在のコードは必ず属性ビットを持つ / real codes always carry flag bits
            return None
        if t == POINT:
            if p + 44 > n:
                return None
            v = dbl(p + 4, 4)
            if v[0] != v[2] or v[1] != v[3]:
                return None
            ents.append({"k": "P", "c": code, "v": v})
            p += 44
        elif t == LINE:
            if p + 44 > n:
                return None
            ents.append({"k": "L", "c": code, "v": dbl(p + 4, 4)})
            p += 44
        elif t == ARC:
            if p + 68 > n:
                return None
            ents.append({"k": "A", "c": code, "v": dbl(p + 4, 6)})
            p += 68
        elif t == TEXT:
            if p + 66 > n:
                return None
            ln = struct.unpack_from("<I", d, p + 62)[0]
            if ln > 4096 or p + 66 + ln > n:
                return None
            spacing, angle = dbl(p + 36, 2)
            s = d[p + 66:p + 66 + ln].split(b"\0", 1)[0].decode("cp932", "replace")
            ents.append({"k": "T", "c": code, "v": dbl(p + 4, 4),
                         "angle": angle, "spacing": spacing, "s": s})
            p += 66 + ln
        else:
            return None
        # 属性ブロック
        if p + 2 <= n and d[p + 1] == 0x04 and (d[p] & 0x0F) == 0:
            p += 44
        # 座標が異常なら位置ずれとみなす
        v = ents[-1]["v"]
        if any(math.isnan(x) or abs(x) > 1e7 for x in v):
            return None
    return ents if p == n else None


def parse_zum(path: Path):
    d = path.read_bytes()
    sig = d.find(b"ZUMV2")
    if sig < 0:
        raise ZumError(_("no_sig"))
    # 縮尺 1:S はヘッダ sig+0x14 の double / drawing scale 1:S is the double at sig+0x14
    scale = struct.unpack_from("<d", d, sig + 0x14)[0] if sig + 0x1C <= len(d) else 1.0
    if not (0 < scale < 1e5):
        scale = 1.0
    # 図形は通常 sig+0x4c から。違う場合は探索 / entities normally start at sig+0x4c; otherwise search
    starts = [sig + 0x4C] + [s for s in range(sig + 5, min(sig + 0x2000, len(d)))
                             if s != sig + 0x4C]
    for start in starts:
        if start + 2 > len(d) or d[start] & 0x0F not in (POINT, LINE, ARC, TEXT):
            continue
        ents = _parse_from(d, start)
        if ents:
            ents.scale = scale
            return ents
    raise ZumError(_("parse"))


def paper_of(ents):
    """用紙 (横, mm) を縮尺と図形範囲から推定 / guess landscape paper from scale and extents"""
    S = getattr(ents, "scale", 1.0)
    xs, ys = [], []
    for e in ents:
        v = e["v"]
        if e["k"] in "LP":
            xs += [v[0], v[2]]; ys += [v[1], v[3]]
        elif e["k"] == "A":
            xs += [v[0] - v[2], v[0] + v[2]]; ys += [v[1] - v[3], v[1] + v[3]]
        else:
            xs.append(v[0]); ys.append(v[1])
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    for name, w, h in PAPERS:
        if x1 / S <= w + 0.5 and y1 / S <= h + 0.5 and x0 >= -0.5 and y0 >= -0.5:
            return name, w, h, S
    return "custom", math.ceil(x1 / S + 5), math.ceil(y1 / S + 5), S


# ---------------------------------------------------------------- DXF出力
def build_dxf(ents, version="R2010", font="msgothic.ttc"):
    import ezdxf

    doc = ezdxf.new(version, setup=True)
    if version != "R12":
        doc.header["$INSUNITS"] = 4  # mm
    _pn, pw, ph, S = paper_of(ents)
    doc.header["$LTSCALE"] = S
    doc.header["$LIMMAX"] = (pw * S, ph * S)
    doc.styles.new("JP", dxfattribs={"font": font})
    msp = doc.modelspace()

    def layer(code):
        name = "ZUM_%04X" % code
        if name not in doc.layers:
            lt = "CONTINUOUS"
            if code & 0x10:
                lt = "DASHED"
            if code & 0x20:
                lt = "CENTER"
            doc.layers.add(name, linetype=lt)
        return name

    for e in ents:
        a = {"layer": layer(e["c"])}
        v = e["v"]
        if e["k"] == "P":
            msp.add_point(v[0:2], dxfattribs=a)
        elif e["k"] == "L":
            msp.add_line(v[0:2], v[2:4], dxfattribs=a)

        elif e["k"] == "A":
            cx, cy, rx, ry, start, sweep = v
            if sweep < 0:
                start, sweep = start + sweep, -sweep
            full = sweep >= 359.999
            if full:
                start, sweep = 0.0, 360.0
            if abs(rx - ry) < 1e-9:
                if full:
                    msp.add_circle((cx, cy), rx, dxfattribs=a)
                else:
                    msp.add_arc((cx, cy), rx, start, start + sweep, dxfattribs=a)
            elif version == "R12":  # R12 には ELLIPSE が無いので折れ線で近似
                pts = [(cx + rx * math.cos(math.radians(start + sweep * i / 64)),
                        cy + ry * math.sin(math.radians(start + sweep * i / 64)))
                       for i in range(65)]
                msp.add_polyline2d(pts, dxfattribs=a)
            else:
                if rx >= ry:
                    major, ratio, off = (rx, 0, 0), ry / rx, 0.0
                else:
                    major, ratio, off = (0, ry, 0), rx / ry, -90.0
                msp.add_ellipse((cx, cy), major, ratio,
                                math.radians(start + off),
                                math.radians(start + sweep + off), dxfattribs=a)

        else:  # 文字 (x, y は左下基準)
            x, y, w, h = v
            a.update(style="JP", height=h, rotation=e["angle"],
                     width=(w / h if h else 1.0))
            msp.add_text(e["s"], dxfattribs=a).set_placement((x, y))
    return doc


def save_dxf(doc, out: Path, sjis=False):
    if sjis:
        doc.encoding = "cp932"
        doc.saveas(out, encoding="cp932")
    else:
        doc.saveas(out)


# ---------------------------------------------------------------- PDF出力
def save_pdf(doc, out: Path, paper=(420, 297), scale=1.0, pdf_font=None):
    """paper: 用紙 (mm) / paper size in mm, scale: 縮尺 1:scale"""
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from ezdxf.addons.drawing import Frontend, RenderContext
    from ezdxf.addons.drawing.matplotlib import MatplotlibBackend
    from ezdxf.addons.drawing.config import (BackgroundPolicy, ColorPolicy,
                                             Configuration)

    if pdf_font:  # PDF描画用に手元の日本語フォントへ差し替え
        doc.styles.get("JP").dxf.font = pdf_font
    mm = 1 / 25.4
    fig = plt.figure(figsize=(paper[0] * mm, paper[1] * mm))
    ax = fig.add_axes([0, 0, 1, 1])
    cfg = Configuration(background_policy=BackgroundPolicy.WHITE,
                        color_policy=ColorPolicy.BLACK, min_lineweight=0.18)
    Frontend(RenderContext(doc), MatplotlibBackend(ax, adjust_figure=False),
             config=cfg).draw_layout(doc.modelspace(), finalize=False)
    ax.set_xlim(0, paper[0] * scale)
    ax.set_ylim(0, paper[1] * scale)
    ax.set_aspect("equal")
    ax.axis("off")
    fig.savefig(out)
    plt.close(fig)


# ---------------------------------------------------------------- メイン
def convert(src: Path, outdir: Path, args):
    ents = parse_zum(src)
    stem = outdir / src.stem
    doc = build_dxf(ents, "R2010", args.font)
    save_dxf(doc, stem.with_suffix(".dxf"))
    made = [stem.with_suffix(".dxf")]
    if args.r12:
        p = stem.with_name(stem.name + "_R12_ShiftJIS.dxf")
        save_dxf(build_dxf(ents, "R12", args.font), p, sjis=True)
        made.append(p)
    if args.pdf:
        p = stem.with_suffix(".pdf")
        _pn, pw, ph, S = paper_of(ents)
        save_pdf(doc, p, paper=(pw, ph), scale=S, pdf_font=args.pdf_font)
        made.append(p)
    kinds = {k: sum(e["k"] == k for e in ents) for k in "PLAT"}
    pname, _w, _h, S = paper_of(ents)
    print(_("ok", name=src.name, P=kinds["P"], L=kinds["L"], A=kinds["A"], T=kinds["T"],
            paper=pname, scale="%g" % S, out=", ".join(m.name for m in made)))


def main():
    global LANG
    # --lang は help 表示より先に反映する / apply --lang before building help
    for i, a in enumerate(sys.argv):
        if a.startswith("--lang="):
            LANG = a.split("=", 1)[1] if a.split("=", 1)[1] in MSG else LANG
        elif a == "--lang" and i + 1 < len(sys.argv) and sys.argv[i + 1] in MSG:
            LANG = sys.argv[i + 1]
    ap = argparse.ArgumentParser(description=_("desc"))
    ap.add_argument("inputs", nargs="+", type=Path, help=_("inputs"))
    ap.add_argument("-o", "--outdir", type=Path, help=_("outdir"))
    ap.add_argument("--r12", action="store_true", help=_("r12"))
    ap.add_argument("--pdf", action="store_true", help=_("pdf"))
    ap.add_argument("--font", default="msgothic.ttc", help=_("font"))
    ap.add_argument("--pdf-font", default=None, help=_("pdf_font"))
    ap.add_argument("--lang", choices=list(MSG), default=LANG, help=_("lang"))
    args = ap.parse_args()

    files = []
    for p in args.inputs:
        if p.is_dir():
            files += sorted(f for f in p.iterdir() if f.suffix.lower() == ".zum")
        else:
            files.append(p)
    ng = 0
    for f in files:
        outdir = args.outdir or f.parent
        outdir.mkdir(parents=True, exist_ok=True)
        try:
            convert(f, outdir, args)
        except Exception as ex:  # 1ファイル失敗しても続行
            ng += 1
            print(f"NG  {f.name}: {ex}", file=sys.stderr)
    print(_("done", ok=len(files) - ng, n=len(files)))
    sys.exit(1 if ng else 0)


if __name__ == "__main__":
    main()
