# zum2dxf

**English** | [日本語](README.ja.md)

Convert `.ZUM` (ZUMV2) CAD drawing files — a Japanese 2D CAD format — to **DXF / SVG / PDF**.

- **Web app**: https://celestial-globe.github.io/zum2dxf/?lang=en
  Just drop your files. Everything runs in your browser; your drawings are never uploaded.
- **Python**: `python/zum2dxf.py`. Batch-converts whole folders and can also write DXF R2010 and PDF.

> The ZUM format is not publicly documented. Support is **unofficial** and based only on
> reverse-engineering real files. Always compare the result with the original drawing.

## Web app

| Button | Output |
|---|---|
| Download DXF | DXF R12. Text encoding: "Shift-JIS" (Jw_cad / Japanese CAD) or "Unicode escapes" (AutoCAD etc.) |
| SVG | 1:1 SVG in millimetres |
| Print / PDF | Prints at the drawing's paper size (A4–A0, detected from its scale and extents). Choose "Save as PDF" as the printer to get a PDF |

To use it offline, open `index.html` in a browser (keep `zum.js` in the same folder).

## Python

```
pip install ezdxf matplotlib
python python/zum2dxf.py drawing.ZUM                  # drawing.dxf (R2010, UTF-8)
python python/zum2dxf.py drawings_dir -o out_dir      # batch conversion
python python/zum2dxf.py drawing.ZUM --r12 --pdf      # also R12 (Shift-JIS) DXF and a paper-size PDF
```

If Japanese text shows up as □ in the PDF, pass a Japanese font, e.g. `--pdf-font msgothic.ttc`.

## Support status

| Item | Status |
|---|---|
| Lines, circles, arcs, ellipses / elliptical arcs, points | Yes |
| Drawing scale (e.g. 1:2) | Yes — DXF keeps real-size coordinates; SVG / PDF are scaled to the paper |
| Text (Shift-JIS, angle, character width / height) | Yes (character spacing is ignored) |
| Line types (dashed, center) | Partly (inferred) |
| Line weights, colors | No — entities go to layers `ZUM_xxxx` by their original attribute code |
| Hatching, fills, etc. | No — no sample files yet |

If a file fails to convert, please open an Issue. If you cannot share the drawing, the error message alone still helps.

## File structure (reverse-engineered)

```
header … "ZUMV2" … sequence of entity records (to end of file)
  "ZUMV2" + 0x14 : drawing scale 1:S (double)
  "ZUMV2" + 0x4c : first entity record (searched for if parsing fails there)

Low 4 bits of each record's leading u16 (little-endian) = entity type
  0x0 point: code(4) + x,y,x,y (double) + 8 bytes                                = 44 bytes
  0x4 line : code(4) + x1,y1,x2,y2 (double) + line-type pitch (double)          = 44 bytes
  0x8 arc  : code(4) + cx,cy,rx,ry,start,sweep[deg] (double) + 16 bytes         = 68 bytes
  0xC text : code(4) + x,y,char width,char height (double) + spacing,angle (double)
             + 10 bytes + length (u32) + Shift-JIS string (including NUL)
If a record is followed by a tag whose 2nd byte is 0x04 and whose 1st byte has low nibble 0,
a 44-byte attribute block follows (contents not decoded).
Bits 0x10 / 0x20 of the code = dashed / center line (inferred)
Coordinates are real-size millimetres (= position on paper × S).
A code with no bits set above the low nibble never occurs and is treated as a parse error.
```

The start of the entity data may differ between files, so it is not hard-coded:
the parser picks the offset from which the whole file parses consistently to the end.

## License

MIT
