#!/usr/bin/env python3
"""Extract the combined light probe volumes, irradiance and direct shadow atlas from Steam Dust II."""
import argparse
import json
from pathlib import Path
import re
from runpy import run_path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / '.cache/valve'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map', type=Path, default=CACHE / 'render-game/game/csgo/maps/de_dust2.vpk')
    parser.add_argument('--vrf', type=Path, default=CACHE / 'vrf-21.2/Source2Viewer-CLI')
    parser.add_argument('--out', type=Path, default=CACHE / 'converted/probe-volumes.bin')
    args = parser.parse_args()
    work = CACHE / 'probe-study'
    work.mkdir(parents=True, exist_ok=True)
    index = run_path(str(ROOT / 'scripts/valve-archive-deps.py'))['index_vpk'](args.map)

    def extract(path):
        archive, offset, size, preload = index['maps/de_dust2/' + path]
        destination = work / Path(path).name
        with archive.open('rb') as stream:
            stream.seek(offset)
            destination.write_bytes(preload + stream.read(size))
        return destination

    irr = extract('lightmaps/env_light_probe_volume_atlas.vtex_c')
    shadow = extract('lightmaps/env_light_probe_volume_atlas_dlshd.vtex_c')
    ents = extract('entities/default_ents.vents_c')
    text = subprocess.check_output([str(args.vrf), '-i', str(ents), '--block', 'DATA'], text=True)
    volumes = []
    for block in re.findall(r'\bvalues =\s*\{([^}]*)\}', text):
        if 'light_probe_atlas_Z' not in block:
            continue
        def field(key):
            return re.search(r'^\s*' + key + r' = (.*)$', block, re.MULTILINE)[1].strip('" ')
        def vector(key):
            return [float(n) for n in field(key).strip('[] ').split(',')]
        if any(vector('angles')) or vector('scales') != [1, 1, 1]:
            raise ValueError('Expected axis-aligned Dust II probe volume')
        origin = vector('origin')
        volumes.append({
            'min': [a + b for a, b in zip(vector('box_mins'), origin)],
            'max': [a + b for a, b in zip(vector('box_maxs'), origin)],
            'fade': vector('edge_fade_dists'),
            'size': [int(field('light_probe_size_' + s)) for s in 'xyz'],
            'offset': [int(field('light_probe_atlas_' + s)) for s in 'xYZ'],
            'level': int(field('indoor_outdoor_level')),
            'handshake': int(field('handshake')),
        })
    if not volumes:
        raise ValueError('Map contains no valid combined probe volumes')
    by_size = lambda v: (v['max'][0]-v['min'][0]) * (v['max'][1]-v['min'][1]) * (v['max'][2]-v['min'][2])
    volumes.sort(key=lambda v: (-v['level'], by_size(v), v['handshake']))
    meta = work / 'volumes.json'
    meta.write_text(json.dumps(volumes, separators=(',', ':')))
    subprocess.run(['node', str(ROOT / 'scripts/pack-valve-probes.mjs'), str(irr), str(shadow), str(meta), str(args.out)], check=True)


if __name__ == '__main__':
    main()
