#!/usr/bin/env python3
"""Export the native Dust II panorama and vpost LUT without baking display gamma.

Requires Source2Viewer-CLI 21.2 and ffmpeg with OpenEXR and Radiance encoders.
Pass the compact game/csgo mount and, if absent there, a Steam-verified loose
lighting/postprocessing/de_dust2_prefab/de_dust2_prefab.vpost_c with --vpost.
"""

import argparse
import json
import re
from pathlib import Path
from runpy import run_path
import subprocess
import tempfile

index_vpk = run_path(str(Path(__file__).with_name("valve-archive-deps.py")))[
    "index_vpk"
]
SKY = "materials/skybox/sky_de_dust2"
POST = "lighting/postprocessing/de_dust2_prefab/de_dust2_prefab.vpost_c"


def extract(index, name, work):
    archive, offset, size, prefix = index[name]
    with archive.open("rb") as stream:
        stream.seek(offset)
        result = work / Path(name).name
        result.write_bytes(prefix + stream.read(size))
        return result


def resource_data(vrf, path):
    return subprocess.check_output(
        [str(vrf), "-i", str(path), "--block", "DATA"], text=True
    )


def number(dump, name):
    return float(re.search(r"\b" + name + r"\s*=\s*([\d.+-]+)", dump).group(1))


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--vrf", required=True, type=Path)
    ap.add_argument("--csgo", required=True, type=Path)
    ap.add_argument("--vpost", type=Path)
    ap.add_argument("--out", required=True, type=Path)
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    index = index_vpk(args.csgo / "pak01_dir.vpk")
    scratch = Path(__file__).resolve().parents[1] / '.cache/tmp'
    scratch.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='sky-', dir=scratch) as temp:
        temp = Path(temp)
        mat = resource_data(args.vrf, extract(index, SKY + ".vmat_c", temp))
        tex = re.search(
            r'm_name = "g_tSkyTexture"\s+m_pValue = resource:"([^"]+)"', mat
        ).group(1)
        bias = float(
            re.search(
                r'g_flBrightnessExposureBias"\s+m_flValue = ([+\d.-]+)', mat
            ).group(1)
        )
        source_texture = extract(index, tex + "_c", temp)
        subprocess.run(
            [str(args.vrf), "-i", str(source_texture), "-d", "-o", str(temp / "exr")],
            check=True,
        )
        exr = next((temp / "exr").glob("*.exr"))
        size = subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height",
                "-of",
                "csv=p=0",
                str(exr),
            ],
            text=True,
        )
        width, height = map(int, size.strip().split(","))
        quarter = width // 4
        # VRF lat/long u=0 points along Source +X; Three u=.75 points there
        # in VRF's (Y,Z,X) glTF coordinates. Preserve the texels with an exact
        # cyclic shift. No resampling, photometric exposure or tone mapping.
        projection = f"[0:v]split[a][b];[a]crop={width - quarter}:{height}:{quarter}:0[l];[b]crop={quarter}:{height}:0:0[r];[l][r]hstack=2[out]"
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-loglevel",
                "error",
                "-i",
                str(exr),
                "-filter_complex",
                projection,
                "-map",
                "[out]",
                "-frames:v",
                "1",
                "-c:v",
                "hdr",
                str(args.out / "sky.hdr"),
            ],
            check=True,
        )
        post = resource_data(args.vrf, args.vpost or extract(index, POST, temp))
        lut = bytes.fromhex(
            re.search(r"m_colorCorrectionVolumeData\s*=\s*#\[([\s\S]+?)\]", post).group(
                1
            )
        )
        dim = int(number(post, "m_nColorCorrectionVolumeDim"))
        if len(lut) != 4 * dim**3:
            raise ValueError("Unexpected Valve RGBA8 LUT length")
        (args.out / "sky-lut.bin").write_bytes(lut)

        sky_path = args.csgo / "maps/prefabs/de_dust2/de_dust2_skybox.vpk"
        sky_entries = index_vpk(sky_path)
        native = resource_data(
            args.vrf,
            extract(
                sky_entries,
                next(k for k in sky_entries if k.endswith("default_ents.vents_c")),
                temp,
            ),
        )
        entity = re.search(
            r'scale\s*=\s*(\d+)\s+classname\s*=\s*"sky_camera"\s+origin\s*=\s*"([^"]+)"',
            native,
        )
        scale = int(entity.group(1))
        origin = list(map(float, entity.group(2).split()))
        translation = [round(-0.0254 * scale * origin[i], 6) for i in (1, 2, 0)]
        map_entries = index_vpk(args.csgo / "maps/de_dust2.vpk")
        world = resource_data(
            args.vrf,
            extract(
                map_entries,
                next(k for k in map_entries if k.endswith("default_ents.vents_c")),
                temp,
            ),
        )
        if not re.search(
            r'classname\s*=\s*"skybox_reference"[^}]+origin\s*=\s*\[ 0.0, 0.0, 0.0 \]',
            world,
        ):
            raise ValueError(
                "This Dust II reference has moved; inspect its transform before export"
            )
        white = number(post, "m_flWhitePoint")
        metadata = {
            "sourceMaterial": SKY + ".vmat",
            "texture": tex,
            "originalEncoding": "BC6H",
            "sourceFaceSize": width // 4,
            "panorama": [width, height],
            "layout": "VRF panorama horizontally shifted left by one quarter turn for Three equirectangular directions in VRF world space (Y,Z,X).",
            "brightnessEV": bias,
            "brightnessScale": 1,
            "skyCameraInSource": origin,
            "referenceOriginInSource": [0, 0, 0],
            "skyScale": scale,
            "scaleSourceToVRF": 0.0254,
            "skyTranslationVRF": translation,
            "postSource": POST[:-2],
            "colorLUTDimension": dim,
            "exposureMin": number(world, "minexposure"),
            "exposureMax": number(world, "maxexposure"),
            "exposureSpeedDown": number(world, "exposurespeeddown"),
            "exposureSpeedUp": number(world, "exposurespeedup"),
            "whitePointEV": white,
            "whitePointLinear": 2**white,
            "screenBloomStrength": number(post, "m_flScreenBloomStrength"),
            "bloomThreshold": number(post, "m_flBloomThreshold"),
            "bloomThresholdWidth": number(post, "m_flBloomThresholdWidth"),
        }
        (args.out / "sky-info.json").write_text(json.dumps(metadata, indent=2) + "\n")


if __name__ == "__main__":
    main()
