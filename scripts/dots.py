"""Makes src/assets/dots.woff2, a font that draws every character as the same dot. For password fields.
Needs: pip install fonttools brotli"""
from math import cos, pi, sin

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib.tables._c_m_a_p import CmapSubtable

pen = TTGlyphPen(None)
radius, x, y = 160, 270, 360
at = lambda eighth, r: (round(x + r * cos(eighth * pi / 8)), round(y - r * sin(eighth * pi / 8)))
pen.moveTo(at(0, radius))
for i in range(0, 16, 2):
    pen.qCurveTo(at(i + 1, radius / cos(pi / 8)), at(i + 2, radius))
pen.closePath()
dot = pen.glyph()

font = FontBuilder(1000, isTTF=True)
font.setupGlyphOrder([".notdef", "dot"])
font.setupCharacterMap({code: "dot" for code in range(0x20, 0x250)})
# Format 13 maps whole ranges to one character shape.
every = CmapSubtable.newSubtable(13)
every.platformID, every.platEncID, every.language = 3, 10, 0
every.cmap = {code: "dot" for code in range(0x20, 0x110000) if not 0xD800 <= code < 0xE000}
font.font["cmap"].tables.append(every)
font.setupGlyf({".notdef": dot, "dot": dot})
font.setupHorizontalMetrics({".notdef": (540, 110), "dot": (540, 110)})
font.setupHorizontalHeader(ascent=970, descent=-240)
font.setupNameTable({"familyName": "Dots", "styleName": "Regular"})
font.setupOS2(sTypoAscender=970, sTypoDescender=-240, usWinAscent=970, usWinDescent=240)
font.setupPost()
font.font.flavor = "woff2"
font.save("src/assets/dots.woff2")
