#!/usr/bin/env python3
"""Collect Dust II effect VMAT parameters and their original linear mask channels."""

import argparse
import base64
from io import BytesIO
import json
from pathlib import Path
import re
from runpy import run_path
import subprocess
import tempfile
from PIL import Image


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--vrf", type=Path, required=True)
    ap.add_argument("--game", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    index = run_path(str(Path(__file__).with_name("valve-archive-deps.py")))[
        "index_vpk"
    ](a.game / "pak01_dir.vpk")
    materials = {}
    layers = {}
    scratch = Path(__file__).resolve().parents[1] / '.cache/tmp'
    scratch.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='effects-', dir=scratch) as work:
        work = Path(work)

        def extract(key):
            source, offset, size, prefix = index[key]
            file = work / Path(key).name
            with source.open("rb") as upstream:
                upstream.seek(offset)
                file.write_bytes(prefix + upstream.read(size))
            return file

        for key in sorted(index):
            if not key.startswith("materials/effects/smoke/") or not key.endswith(
                ".vmat_c"
            ):
                continue
            info = subprocess.check_output(
                [str(a.vrf), "-i", str(extract(key)), "--block", "DATA"], text=True
            )
            if 'm_shaderName = "csgo_effects.vfx"' not in info:
                continue
            scalars = {
                k: float(v)
                for k, v in re.findall(
                    r'm_name = "(g_fl\w+)"\s+m_flValue = ([-.\d]+)', info
                )
            }
            flags = {
                k: int(v)
                for k, v in re.findall(r'm_name = "(F_\w+)"\s+m_nValue = (\d+)', info)
            }
            vectors = {
                k: [float(n) for n in v.split(",")][:2]
                for k, v in re.findall(
                    r'm_name = "(g_vMask\dScale)"\s+m_value = \[ ([^\]]+)', info
                )
            }
            slots = []
            for slot, keyname in sorted(
                re.findall(
                    r'm_name = "(g_tMask\d)"\s+m_pValue = resource:"([^"]+)"', info
                )
            ):
                short = Path(keyname).stem
                if short not in layers:
                    t = extract(keyname + "_c")
                    subprocess.run(
                        [str(a.vrf), "-i", str(t), "-d", "-o", str(work / "png")],
                        check=True,
                        stdout=subprocess.DEVNULL,
                    )
                    bitmap = Image.open(work / "png" / (short + ".png")).getchannel("R")
                    if bitmap.getextrema() == (255, 255):
                        layers[short] = None
                    else:
                        # These masks contain their linear scalar in red, so a single
                        # lossless grayscale plane reproduces all information sampled.
                        buf = BytesIO()
                        bitmap.save(buf, format="PNG", optimize=True)
                        layers[short] = (
                            "data:image/png;base64,"
                            + base64.b64encode(buf.getvalue()).decode()
                        )
                slots.append(
                    [
                        short if layers[short] else None,
                        vectors.get("g_vMask" + slot[-1] + "Scale", [1.0, 1.0]),
                    ]
                )
            materials[Path(key).stem] = {
                "scalars": scalars,
                "flags": flags,
                "slots": slots,
            }
    a.out.write_text(
        json.dumps(
            {"materials": materials, "masks": {k: v for k, v in layers.items() if v}},
            separators=(",", ":"),
        )
        + "\n"
    )
    print(
        len(materials),
        "material definitions,",
        sum(bool(v) for v in layers.values()),
        "original grayscale masks,",
        a.out.stat().st_size,
        "bytes",
    )


if __name__ == "__main__":
    main()
