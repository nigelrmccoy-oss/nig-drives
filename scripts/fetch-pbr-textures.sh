#!/usr/bin/env bash
# Step 299: Fetch the CC0 sidewalk/pavement PBR texture set from Poly Haven,
# resize to 1024x1024, and encode as WebP (albedo q82, OpenGL normal q86, ARM q78).
# Also writes .ktx2 files if toktx or basisu is on PATH.
# Rerunnable; does not fail if the network is unreachable (prints URL + stub note).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/public/textures/sidewalk"
ASSET="concrete_pavement_03"
ASSET_URL="https://polyhaven.com/a/${ASSET}"
API_URL="https://api.polyhaven.com/files/${ASSET}"

mkdir -p "$OUT"

if [ -s "$OUT/albedo.webp" ] && [ -s "$OUT/normal.webp" ] && [ -s "$OUT/arm.webp" ] && [ "${FORCE:-0}" != "1" ]; then
  echo "[fetch-pbr-textures] $OUT already has albedo/normal/arm WebP (set FORCE=1 to re-download)."
else
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT

  echo "[fetch-pbr-textures] Querying Poly Haven API for $ASSET ($ASSET_URL)..."
  if ! curl -fsSL --max-time 20 "$API_URL" -o "$TMP/files.json"; then
    echo "[fetch-pbr-textures] WARN: Network unavailable. Download manually from $ASSET_URL"
    cat > "$OUT/README.txt" <<STUB
Sidewalk PBR textures not downloaded (network unavailable when scripts/fetch-pbr-textures.sh ran).
Asset: Concrete Pavement 03 ($ASSET) by Charlotte Baglioni — CC0 1.0
URL: $ASSET_URL
Re-run: bash scripts/fetch-pbr-textures.sh
STUB
    exit 0
  fi

  # Extract 1k URLs (prefer jpg for fast download, fallback to png)
  python3 - "$TMP/files.json" > "$TMP/urls.txt" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    data = json.load(f)
def pick(sec, fmts):
    b = data.get(sec, {}).get("1k", {})
    for fmt in fmts:
        if fmt in b and "url" in b[fmt]:
            return b[fmt]["url"], fmt
    raise RuntimeError(f"No 1k URL for {sec}")
for sec, stem, q, fmts in [
    ("Diffuse", "albedo", 82, ("jpg", "png")),
    ("nor_gl", "normal", 86, ("png", "jpg")),
    ("arm", "arm", 78, ("jpg", "png")),
]:
    url, ext = pick(sec, fmts)
    print(f"{stem}|{ext}|{q}|{url}")
PY

  while IFS='|' read -r stem ext q url; do
    echo "[fetch-pbr-textures] Downloading $stem.$ext..."
    if ! curl -fsSL --max-time 30 "$url" -o "$TMP/$stem.$ext"; then
      echo "[fetch-pbr-textures] WARN: Failed to download $url (leaving stub note)."
      cat > "$OUT/README.txt" <<STUB
Sidewalk PBR textures incomplete (download failed for $url).
Asset: Concrete Pavement 03 ($ASSET) by Charlotte Baglioni — CC0 1.0
URL: $ASSET_URL
Re-run: bash scripts/fetch-pbr-textures.sh
STUB
      exit 0
    fi
    python3 - "$TMP/$stem.$ext" "$OUT/$stem.webp" "$TMP/$stem.png" "$q" <<'PY'
import os, sys
from PIL import Image
src, dst_webp, dst_png, q = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
im = Image.open(src).convert("RGB")
if im.size != (1024, 1024):
    im = im.resize((1024, 1024), Image.Resampling.LANCZOS)
im.save(dst_webp, "WEBP", quality=q, method=6)
im.save(dst_png, "PNG")
print(f"[fetch-pbr-textures] Wrote {dst_webp} ({os.path.getsize(dst_webp)} bytes)")
PY
  done < "$TMP/urls.txt"

  rm -f "$OUT/README.txt"

  # Optional KTX2 transcoding if toktx or basisu is installed on PATH.
  if command -v toktx >/dev/null 2>&1; then
    echo "[fetch-pbr-textures] toktx found — generating KTX2 textures..."
    toktx --t2 --encode etc1s --genmipmap --assign_oetf srgb "$OUT/albedo.ktx2" "$TMP/albedo.png" || true
    toktx --t2 --encode uastc --genmipmap --assign_oetf linear "$OUT/normal.ktx2" "$TMP/normal.png" || true
    toktx --t2 --encode etc1s --genmipmap --assign_oetf linear "$OUT/arm.ktx2" "$TMP/arm.png" || true
  elif command -v basisu >/dev/null 2>&1; then
    echo "[fetch-pbr-textures] basisu found — generating KTX2 textures..."
    basisu -ktx2 -mipmap -output_file "$OUT/albedo.ktx2" "$TMP/albedo.png" || true
    basisu -ktx2 -mipmap -uastc -linear -output_file "$OUT/normal.ktx2" "$TMP/normal.png" || true
    basisu -ktx2 -mipmap -linear -output_file "$OUT/arm.ktx2" "$TMP/arm.png" || true
  else
    echo "[fetch-pbr-textures] Neither toktx nor basisu on PATH — WebP only."
  fi
fi
