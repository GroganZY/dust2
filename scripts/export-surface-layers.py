# /// script
# requires-python = ">=3.10"
# dependencies = ["pillow>=10,<14"]
# ///
"""Preserve the original secondary colour and modulation maps of CS2 two-layer materials."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from importlib.util import module_from_spec, spec_from_file_location
from io import BytesIO
import json
from pathlib import Path
import struct
import subprocess
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".cache/valve"
spec = spec_from_file_location("vpk_deps", ROOT / "scripts/valve-archive-deps.py")
vpk = module_from_spec(spec)
spec.loader.exec_module(vpk)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--converted", type=Path, default=CACHE / "converted")
    parser.add_argument("--csgo", type=Path, default=CACHE / "render-game/game/csgo")
    parser.add_argument("--cli", type=Path, default=CACHE / "vrf-21.2/Source2Viewer-CLI")
    args = parser.parse_args()
    archive = vpk.index_vpk(args.csgo / "pak01_dir.vpk")
    work = CACHE / "layer-export"
    work.mkdir(exist_ok=True)
    index, images = {}, {}
    for area in ("world", "sky"):
        data = json.loads((args.converted / area / (area + ".gltf")).read_text())
        for mat in data["materials"]:
            vm = mat.get("extras", {}).get("vmat", {})
            tex = vm.get("TextureParams", {})
            if not {"g_tLayer2Color", "g_tBlendModulation"} <= tex.keys():
                continue
            prop = vm.get("FloatParams", {})
            vec = vm.get("VectorParams", {})
            index[mat["name"]] = {
                "color": tex["g_tLayer2Color"], "mask": tex["g_tBlendModulation"],
                "mode": vm["IntParams"].get("F_FANCY_BLENDING", 0),
                "softness": prop.get("g_flBlendSoftness", .5),
                "border": [prop.get("g_flLayerBorderOffset", 0), prop.get("g_flLayerBorderSoftness", .5),
                           prop.get("g_flLayerBorderStrength", 0)],
                "borderTint": vec.get("g_vLayerBorderTint", [1, 1, 1])[:3],
                "tint": vec.get("g_vLayer2Tint", [1, 1, 1])[:3],
                "uvScale": vec.get("g_vLayer2TexCoordScale", [1, 1])[:2],
                "maskScale": vec.get("g_vBlendModulateTexCoordScale", [1, 1])[:2]
            }
            images[tex["g_tLayer2Color"]] = "color"
            images[tex["g_tBlendModulation"]] = "mask"

    def encode(item):
        name, role = item
        path, offset, size, preload = archive[name + "_c"]
        file = work / Path(name + "_c").name
        png = file.with_suffix(".png")
        if not png.exists():
            with path.open("rb") as stream:
                stream.seek(offset)
                file.write_bytes(preload + stream.read(size))
            subprocess.run([str(args.cli), "-i", str(file), "-o", str(png), "-d", "--texture_decode_flags", "none"],
                           check=True, stdout=subprocess.DEVNULL, cwd=work)
        with Image.open(png) as im:
            im.thumbnail((1024, 1024) if role == "color" else (512, 512), Image.Resampling.LANCZOS)
            out = BytesIO()
            im.save(out, "WEBP", quality=94 if role=="color" else 98, method=3)
        return name, out.getvalue()

    metadata, parts = {}, []
    total = 0
    with ThreadPoolExecutor(max_workers=4) as pool:
        for name, data in pool.map(encode, sorted(images.items())):
            metadata[name] = [total, len(data), images[name]]
            parts.append(data)
            total += len(data)
    header = json.dumps({"materials": index, "images": metadata}, separators=(",", ":")).encode()
    out = args.converted / "surface-layers.bin"
    with out.open("wb") as stream:
        stream.write(struct.pack("<I",len(header)))
        stream.write(header)
        for part in parts:
            stream.write(part)
    print(f"{len(index)} materials use {len(metadata)} original layer maps, {out.stat().st_size:,} bytes")

if __name__ == "__main__":
    main()
