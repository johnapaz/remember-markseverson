"""Generate synthetic test images (no real photos). Usage: python3 scripts/make-fixtures.py <outdir>"""
import sys, os
from PIL import Image, ImageDraw
from PIL.PngImagePlugin import PngInfo

out = sys.argv[1] if len(sys.argv) > 1 else "test-fixtures"
os.makedirs(out, exist_ok=True)

def img(w, h, color, label):
    im = Image.new("RGB", (w, h), color)
    d = ImageDraw.Draw(im)
    d.rectangle([w // 8, h // 8, w * 7 // 8, h * 7 // 8], outline=(255, 255, 255), width=4)
    d.text((w // 4, h // 2), label, fill=(255, 255, 255))
    return im

# JPEG with GPS + camera EXIF and orientation 6 (rotate 90 CW)
exif = Image.Exif()
exif[0x0112] = 6                 # Orientation
exif[0x010F] = "SyntheticCam"    # Make
exif[0x0110] = "Model-X"         # Model
gps = {1: "N", 2: (37.0, 46.0, 30.0), 3: "W", 4: (122.0, 25.0, 9.0)}
exif[0x8825] = gps
for i in range(1, 7):
    img(640, 480, (40 * i % 255, 90, 140), f"fixture {i}").save(f"{out}/photo{i}.jpg", "JPEG", quality=80, exif=exif.tobytes())

meta = PngInfo()
meta.add_text("Comment", "GPS 37.7749,-122.4194")
img(300, 200, (120, 60, 60), "png").save(f"{out}/photo.png", "PNG", pnginfo=meta)
img(320, 240, (60, 120, 60), "webp").save(f"{out}/photo.webp", "WEBP", exif=exif.tobytes())
os.makedirs(f"{out}/bulk", exist_ok=True)
for i in range(60):
    Image.new("RGB", (48, 36), (i * 4 % 255, (i * 37) % 255, (i * 91) % 255)).save(f"{out}/bulk/b{i:02d}.jpg", "JPEG", quality=70)
big = Image.frombytes("RGB", (2400, 1800), os.urandom(2400 * 1800 * 3))
big.save(f"{out}/big.jpg", "JPEG", quality=95)
with open(f"{out}/not-an-image.jpg", "wb") as f:
    f.write(b"MZ\x90\x00" + b"\x00" * 200)  # PE header disguised as .jpg
print("ok", out)
