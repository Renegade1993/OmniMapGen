"""stamp.py PNG "RULE one|RULE two": a red strip above a picture with the names of the map rules its map breaks, and a red line round it (S781, Kaylan: "a universal flagging
algorithm that triggers whenever a map building rule is broken"). Nothing of the picture is covered; it grows by the strip and three pixels at each side."""
import sys, textwrap
from PIL import Image, ImageDraw, ImageFont

png, rules = sys.argv[1], [r for r in sys.argv[2].split("|") if r]
img = Image.open(png).convert("RGB")
try:
    font = ImageFont.truetype("arialbd.ttf", 13)
except OSError:
    font = ImageFont.load_default()
wide = max(24, (img.width - 10) // 7)
lines = ["NOT FOR KAYLAN: %d map rule%s broken or not judged" % (len(rules), "" if len(rules) == 1 else "s")] + [t for r in rules for t in textwrap.wrap(r, wide, subsequent_indent="    ")[:2]]
top = 10 + 16 * len(lines)
out = Image.new("RGB", (img.width + 6, img.height + top + 3), (230, 0, 0))
out.paste(img, (3, top))
g = ImageDraw.Draw(out)
for i, s in enumerate(lines):
    g.text((8, 5 + 16 * i), s, fill=(255, 255, 255), font=font)
out.save(png)
