/*!
 * zum.js — Convert ZUM (ZUMV2) drawing files to DXF / SVG.
 *           ZUM (ZUMV2) 図面ファイルを DXF / SVG に変換するライブラリ
 * Works in browsers (window.Zum) and Node.js (require). No dependencies.
 * The format support is unofficial (reverse-engineered). See README.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Zum = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const POINT = 0x0, LINE = 0x4, ARC = 0x8, TEXT = 0xc;
  const sjisDecoder = new TextDecoder("shift_jis");

  // ------------------------------------------------------------ 解析 / parsing
  // エラーには code を付ける (UI 側で翻訳) / errors carry a code for UI translation
  function zumError(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
  }

  function parseFrom(dv, u8, p) {
    const n = u8.length, ents = [];
    const d = (o) => dv.getFloat64(o, true);
    while (p < n) {
      if (p + 4 > n) return null;
      const code = dv.getUint16(p, true), t = code & 0x0f;
      let e;
      if ((code & 0xfff0) === 0) return null; // 属性ビットの無いコードは存在しない / real codes always carry flag bits
      if (t === POINT) {
        if (p + 44 > n) return null;
        e = { k: "P", c: code, v: [d(p + 4), d(p + 12), d(p + 20), d(p + 28)] };
        if (e.v[0] !== e.v[2] || e.v[1] !== e.v[3]) return null;
        p += 44;
      } else if (t === LINE) {
        if (p + 44 > n) return null;
        e = { k: "L", c: code, v: [d(p + 4), d(p + 12), d(p + 20), d(p + 28)] };
        p += 44;
      } else if (t === ARC) {
        if (p + 68 > n) return null;
        e = { k: "A", c: code, v: [0, 1, 2, 3, 4, 5].map((i) => d(p + 4 + 8 * i)) };
        p += 68;
      } else if (t === TEXT) {
        if (p + 66 > n) return null;
        const len = dv.getUint32(p + 62, true);
        if (len > 4096 || p + 66 + len > n) return null;
        let bytes = u8.subarray(p + 66, p + 66 + len);
        const z = bytes.indexOf(0);
        if (z >= 0) bytes = bytes.subarray(0, z);
        e = {
          k: "T", c: code,
          v: [d(p + 4), d(p + 12), d(p + 20), d(p + 28)],
          spacing: d(p + 36), angle: d(p + 44),
          s: sjisDecoder.decode(bytes),
        };
        p += 66 + len;
      } else return null;
      if (e.v.some((x) => !Number.isFinite(x) || Math.abs(x) > 1e7)) return null;
      ents.push(e);
      // 属性ブロック (2byte目 0x04, 1byte目の下位4bitが0) は読み飛ばす
      if (p + 2 <= n && u8[p + 1] === 0x04 && (u8[p] & 0x0f) === 0) p += 44;
    }
    return p === n ? ents : null;
  }

  function parse(buffer) {
    const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const sigBytes = [0x5a, 0x55, 0x4d, 0x56, 0x32]; // "ZUMV2"
    let sig = -1;
    outer: for (let i = 0; i + 5 <= u8.length; i++) {
      for (let j = 0; j < 5; j++) if (u8[i + j] !== sigBytes[j]) continue outer;
      sig = i; break;
    }
    if (sig < 0) throw zumError("NO_SIGNATURE", "ZUMV2 signature not found (unsupported format?)");
    // 縮尺 (1:S) はヘッダの sig+0x14 の double / drawing scale 1:S is the double at sig+0x14
    let scale = sig + 0x1c <= u8.length ? dv.getFloat64(sig + 0x14, true) : 1;
    if (!(scale > 0 && scale < 1e5)) scale = 1;
    // 図形は通常 sig+0x4c から。違う場合は探索 / entities normally start at sig+0x4c; otherwise search
    const end = Math.min(sig + 0x2000, u8.length);
    const starts = [sig + 0x4c];
    for (let s = sig + 5; s < end; s++) if (s !== sig + 0x4c) starts.push(s);
    for (const s of starts) {
      if (s + 2 > u8.length) continue;
      const t = u8[s] & 0x0f;
      if (t !== POINT && t !== LINE && t !== ARC && t !== TEXT) continue;
      const ents = parseFrom(dv, u8, s);
      if (ents && ents.length) {
        ents.scale = scale;
        return ents;
      }
    }
    throw zumError("PARSE_FAILED", "Could not parse the drawing data to the end of the file");
  }

  // ------------------------------------------------------------ 共通
  const layerName = (code) => "ZUM_" + code.toString(16).toUpperCase().padStart(4, "0");
  const linetypeOf = (code) => (code & 0x20 ? "CENTER" : code & 0x10 ? "DASHED" : "CONTINUOUS");
  const rad = (a) => (a * Math.PI) / 180;

  // 円弧: 振り角が負なら正に直す。full=true は全周
  function normArc(v) {
    let [cx, cy, rx, ry, s, sw] = v;
    if (sw < 0) { s += sw; sw = -sw; }
    const full = sw >= 359.999;
    if (full) { s = 0; sw = 360; }
    return { cx, cy, rx, ry, s, sw, full, circle: Math.abs(rx - ry) < 1e-9 };
  }

  // 用紙 (横置き, mm) を図形範囲から推定 / guess paper size (landscape, mm) from extents and scale
  const PAPERS = [["A4", 297, 210], ["A3", 420, 297], ["A2", 594, 420], ["A1", 841, 594], ["A0", 1189, 841]];
  function paperOf(ents) {
    const S = ents.scale || 1, b = bounds(ents);
    for (const [name, w, h] of PAPERS) {
      if (b.x1 / S <= w + 0.5 && b.y1 / S <= h + 0.5 && b.x0 >= -0.5 && b.y0 >= -0.5) return { name, w, h, scale: S };
    }
    return { name: "custom", w: Math.ceil(b.x1 / S + 5), h: Math.ceil(b.y1 / S + 5), scale: S };
  }

  function bounds(ents) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
    for (const e of ents) {
      if (e.k === "L" || e.k === "P") { add(e.v[0], e.v[1]); add(e.v[2], e.v[3]); }
      else if (e.k === "A") { add(e.v[0] - e.v[2], e.v[1] - e.v[3]); add(e.v[0] + e.v[2], e.v[1] + e.v[3]); }
      else add(e.v[0], e.v[1]);
    }
    return { x0, y0, x1, y1 };
  }

  // ------------------------------------------------------------ Shift-JIS エンコード
  let sjisMap = null;
  function buildSjisMap() {
    sjisMap = new Map();
    const pair = new Uint8Array(2);
    for (let b = 0xa1; b <= 0xdf; b++) {
      sjisMap.set(sjisDecoder.decode(new Uint8Array([b])), [b]);
    }
    for (let a = 0x81; a <= 0xfc; a++) {
      if (a > 0x9f && a < 0xe0) continue;
      for (let b = 0x40; b <= 0xfc; b++) {
        if (b === 0x7f) continue;
        pair[0] = a; pair[1] = b;
        const ch = sjisDecoder.decode(pair);
        if (ch.length === 1 && ch !== "�" && !sjisMap.has(ch)) sjisMap.set(ch, [a, b]);
      }
    }
  }
  function encodeSjis(str) {
    if (!sjisMap) buildSjisMap();
    const out = [];
    for (const ch of str) {
      const c = ch.codePointAt(0);
      if (c < 0x80) out.push(c);
      else {
        const m = sjisMap.get(ch);
        if (m) out.push(...m);
        else for (const b of new TextEncoder().encode("\\U+" + c.toString(16).toUpperCase().padStart(4, "0"))) out.push(b);
      }
    }
    return out;
  }
  // ASCII のみで表す (\U+XXXX 形式)
  const escapeUnicode = (str) =>
    Array.from(str, (ch) => {
      const c = ch.codePointAt(0);
      return c < 0x80 ? ch : "\\U+" + c.toString(16).toUpperCase().padStart(4, "0");
    }).join("");

  // ------------------------------------------------------------ DXF (R12)
  /**
   * @param ents parse() の結果
   * @param opt.encoding "sjis"(既定: Shift-JIS/ANSI_932) | "ascii"(\U+XXXX エスケープ)
   * @param opt.font 文字スタイルのフォント (既定 msgothic.ttc)
   * @returns Uint8Array
   */
  function toDxf(ents, opt = {}) {
    const enc = opt.encoding || "sjis";
    const font = opt.font || "msgothic.ttc";
    const L = [];
    const g = (code, val) => { L.push(String(code).padStart(3, " "), String(val)); };
    const f = (x) => (Math.abs(x) < 1e-12 ? "0.0" : String(+x.toPrecision(15)));
    const b = bounds(ents);

    g(0, "SECTION"); g(2, "HEADER");
    g(9, "$ACADVER"); g(1, "AC1009");
    g(9, "$DWGCODEPAGE"); g(3, enc === "sjis" ? "ANSI_932" : "ANSI_1252");
    g(9, "$EXTMIN"); g(10, f(b.x0)); g(20, f(b.y0)); g(30, "0.0");
    g(9, "$EXTMAX"); g(10, f(b.x1)); g(20, f(b.y1)); g(30, "0.0");
    g(9, "$LIMMIN"); g(10, "0.0"); g(20, "0.0");
    const pp = paperOf(ents);
    g(9, "$LIMMAX"); g(10, f(pp.w * pp.scale)); g(20, f(pp.h * pp.scale));
    g(9, "$LTSCALE"); g(40, f(pp.scale));
    g(9, "$MEASUREMENT"); g(70, 1);
    g(0, "ENDSEC");

    g(0, "SECTION"); g(2, "TABLES");
    // 線種
    const ltypes = [
      ["CONTINUOUS", "Solid line", []],
      ["DASHED", "Dashed __ __ __", [3.0, -1.5]],
      ["CENTER", "Center ____ _ ____", [15.0, -2.0, 2.0, -2.0]],
    ];
    g(0, "TABLE"); g(2, "LTYPE"); g(70, ltypes.length);
    for (const [name, desc, pat] of ltypes) {
      g(0, "LTYPE"); g(2, name); g(70, 0); g(3, desc); g(72, 65); g(73, pat.length);
      g(40, f(pat.reduce((a, x) => a + Math.abs(x), 0)));
      for (const x of pat) g(49, f(x));
    }
    g(0, "ENDTAB");
    // 画層
    const layers = [...new Set(ents.map((e) => e.c))].sort((a, c) => a - c);
    g(0, "TABLE"); g(2, "LAYER"); g(70, layers.length + 1);
    g(0, "LAYER"); g(2, "0"); g(70, 0); g(62, 7); g(6, "CONTINUOUS");
    for (const c of layers) { g(0, "LAYER"); g(2, layerName(c)); g(70, 0); g(62, 7); g(6, linetypeOf(c)); }
    g(0, "ENDTAB");
    // 文字スタイル
    g(0, "TABLE"); g(2, "STYLE"); g(70, 2);
    g(0, "STYLE"); g(2, "STANDARD"); g(70, 0); g(40, "0.0"); g(41, "1.0"); g(50, "0.0"); g(71, 0); g(42, "2.5"); g(3, "txt"); g(4, "");
    g(0, "STYLE"); g(2, "JP"); g(70, 0); g(40, "0.0"); g(41, "1.0"); g(50, "0.0"); g(71, 0); g(42, "2.5"); g(3, font); g(4, "");
    g(0, "ENDTAB");
    g(0, "ENDSEC");

    g(0, "SECTION"); g(2, "ENTITIES");
    for (const e of ents) {
      const lay = layerName(e.c), v = e.v;
      if (e.k === "P") {
        g(0, "POINT"); g(8, lay); g(10, f(v[0])); g(20, f(v[1])); g(30, "0.0");
      } else if (e.k === "L") {
        g(0, "LINE"); g(8, lay);
        g(10, f(v[0])); g(20, f(v[1])); g(30, "0.0");
        g(11, f(v[2])); g(21, f(v[3])); g(31, "0.0");
      } else if (e.k === "A") {
        const a = normArc(v);
        if (a.circle && a.full) {
          g(0, "CIRCLE"); g(8, lay); g(10, f(a.cx)); g(20, f(a.cy)); g(30, "0.0"); g(40, f(a.rx));
        } else if (a.circle) {
          g(0, "ARC"); g(8, lay); g(10, f(a.cx)); g(20, f(a.cy)); g(30, "0.0"); g(40, f(a.rx));
          g(50, f(a.s)); g(51, f(a.s + a.sw));
        } else {
          // R12 に ELLIPSE は無いので折れ線で近似
          g(0, "POLYLINE"); g(8, lay); g(66, 1); g(10, "0.0"); g(20, "0.0"); g(30, "0.0"); g(70, a.full ? 1 : 0);
          const N = 64, cnt = a.full ? N : N + 1;
          for (let i = 0; i < cnt; i++) {
            const t = rad(a.s + (a.sw * i) / N);
            g(0, "VERTEX"); g(8, lay);
            g(10, f(a.cx + a.rx * Math.cos(t))); g(20, f(a.cy + a.ry * Math.sin(t))); g(30, "0.0");
          }
          g(0, "SEQEND"); g(8, lay);
        }
      } else {
        const [x, y, w, h] = v;
        g(0, "TEXT"); g(8, lay);
        g(10, f(x)); g(20, f(y)); g(30, "0.0");
        g(40, f(h)); g(1, enc === "sjis" ? e.s : escapeUnicode(e.s));
        if (e.angle) g(50, f(e.angle));
        g(41, f(h ? w / h : 1)); g(7, "JP");
      }
    }
    g(0, "ENDSEC");
    g(0, "EOF");

    const text = L.join("\r\n") + "\r\n";
    if (enc === "sjis") return new Uint8Array(encodeSjis(text));
    return new TextEncoder().encode(text);
  }

  // ------------------------------------------------------------ SVG
  /**
   * 用紙原寸 (mm) の SVG を返す。用紙は縮尺と図形範囲から自動判定 (opt.paper = [幅, 高さ] で指定可)
   * Returns an SVG at paper size (mm). Paper is detected from scale and extents (override with opt.paper).
   */
  function toSvg(ents, opt = {}) {
    // 用紙は mm、座標は実寸 (=用紙×縮尺) / paper in mm, coordinates in model units (= paper × scale)
    const pp = paperOf(ents);
    const [PW, PH] = opt.paper || [pp.w, pp.h];
    const S = pp.scale, W = PW * S, H = PH * S;
    const sw = (opt.strokeWidth || 0.18) * S;
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const r = (x) => +x.toFixed(4);
    const Y = (y) => r(H - y);
    const dash = (c) => (c & 0x20 ? ` stroke-dasharray="${15 * S} ${2 * S} ${2 * S} ${2 * S}"` : c & 0x10 ? ` stroke-dasharray="${3 * S} ${1.5 * S}"` : "");
    const out = [];
    out.push(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${PW}mm" height="${PH}mm" viewBox="0 0 ${r(W)} ${r(H)}">`,
      `<rect width="${r(W)}" height="${r(H)}" fill="#fff"/>`,
      `<g fill="none" stroke="#000" stroke-width="${sw}" stroke-linecap="round">`
    );
    const texts = [];
    for (const e of ents) {
      const v = e.v;
      if (e.k === "P") {
        out.push(`<circle cx="${r(v[0])}" cy="${Y(v[1])}" r="${r(0.25 * S)}" fill="#000" stroke="none"/>`);
      } else if (e.k === "L") {
        out.push(`<line x1="${r(v[0])}" y1="${Y(v[1])}" x2="${r(v[2])}" y2="${Y(v[3])}"${dash(e.c)}/>`);
      } else if (e.k === "A") {
        const a = normArc(v);
        if (a.full) {
          out.push(a.circle
            ? `<circle cx="${r(a.cx)}" cy="${Y(a.cy)}" r="${r(a.rx)}"${dash(e.c)}/>`
            : `<ellipse cx="${r(a.cx)}" cy="${Y(a.cy)}" rx="${r(a.rx)}" ry="${r(a.ry)}"${dash(e.c)}/>`);
        } else {
          const p = (t) => [r(a.cx + a.rx * Math.cos(rad(t))), Y(a.cy + a.ry * Math.sin(rad(t)))];
          const [x1, y1] = p(a.s), [x2, y2] = p(a.s + a.sw);
          // DXF の反時計回り = SVG(上下反転) では sweep-flag 0
          out.push(`<path d="M${x1} ${y1}A${r(a.rx)} ${r(a.ry)} 0 ${a.sw > 180 ? 1 : 0} 0 ${x2} ${y2}"${dash(e.c)}/>`);
        }
      } else {
        const [x, y, w, h] = v;
        const sx = h ? w / h : 1;
        texts.push(
          `<text transform="translate(${r(x)} ${Y(y)}) rotate(${r(-e.angle || 0)}) scale(${r(sx)} 1)" font-size="${r(h)}">${esc(e.s)}</text>`
        );
      }
    }
    out.push("</g>");
    out.push(`<g fill="#000" stroke="none" font-family="'MS Gothic','Noto Sans CJK JP','Noto Sans JP',sans-serif">`, ...texts, "</g>");
    out.push("</svg>");
    return out.join("\n");
  }

  function stats(ents) {
    const s = { P: 0, L: 0, A: 0, T: 0 };
    for (const e of ents) s[e.k]++;
    const pp = paperOf(ents);
    return { points: s.P, lines: s.L, arcs: s.A, texts: s.T, total: ents.length,
             paper: pp.name, paperSize: [pp.w, pp.h], scale: pp.scale };
  }

  return { parse, toDxf, toSvg, stats, bounds, paperOf };
});
