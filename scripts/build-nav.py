# /// script
# requires-python = ">=3.12"
# dependencies = ["awpy==3.3.1"]
# ///
"""Rebuild assets/nav-data.json with: uv run scripts/build-nav.py"""
import csv
import hashlib
import io
import json
import math
import tarfile
import urllib.request
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

from awpy import NavMesh

ROOT = Path(__file__).resolve().parents[1]
RELEASE = 'https://github.com/pnxenopoulos/awpy-data/releases/download/2000950'
LEGACY = 'https://files.pythonhosted.org/packages/d5/da/16edfa78ecb7f535abaf85950c13c2198eeca475d1285909ca38ae13799a/awpy-1.3.1.tar.gz'
NAV_SHA = '64bbc202edae8a92d432368e86948bbee3af9c56555e190dda251d28c64e1ea7'
LEGACY_SHA = '9474546f94347e39fa82f305212bc98c9d08ba2dc053aa0e1ab7677f1114366c'
REGION_NAMES = {
    'ARamp': 'A 区斜坡', 'BDoors': 'B 门', 'BombsiteA': 'A 区', 'BombsiteB': 'B 区',
    'CTSpawn': 'CT 出生区', 'Catwalk': '小道', 'ExtendedA': 'A 平台', 'Hole': 'B 窗',
    'LongA': 'A 大道', 'LongDoors': 'A 门', 'LowerTunnel': '下层隧道', 'MidDoors': '中门',
    'Middle': '中路', 'OutsideLong': 'A 门外', 'OutsideTunnel': '隧道外广场',
    'Pit': '大坑', 'Ramp': '平台坡沿', 'Short': 'A 小道', 'ShortStairs': 'A 小道楼梯',
    'Side': '大坑侧台', 'TRamp': 'T 区坡道', 'TSpawn': 'T 出生区',
    'TopofMid': '中路上方', 'TunnelStairs': '隧道楼梯', 'UnderA': 'A 平台下',
    'UpperTunnel': '上层隧道',
}
# A position near the centre of the street and a horizontal viewing direction.
# Positions are snapped to actual CS2 areas. Labels are geographic references.
VIEWS = [
    ('t-spawn', 'T 出生区', (-1150, -830, 120), (1, .32)),
    ('ct-spawn', 'CT 出生区', (100, 2250, -128), (1, .12)),
    ('a-site', 'A 区平台', (1120, 2700, 128), (-.60, -.8)),
    ('b-site', 'B 区庭院', (-1760, 2420, 6), (.12, -1)),
    ('long-a', 'A 大道', (1460, 1160, -6), (.01, 1)),
    ('long-doors', 'A 门', (640, 360, 4), (.85, .55)),
    ('pit', '大坑', (1400, 470, -140), (.14, 1)),
    ('top-mid', '中路上方', (-390, 495, 5), (.12, 1)),
    ('mid-doors', '中门', (-486, 1690, -123), (.04, 1)),
    ('catwalk', '小道', (-170, 1270, 4), (.04, 1)),
    ('short-stairs', 'A 小道楼梯', (385, 1570, 3), (0, 1)),
    ('upper-tunnel', '上层隧道', (-1730, 1100, 40), (.03, 1)),
    ('lower-tunnel', '下层隧道', (-980, 1450, -108), (1, 0)),
    ('tunnel-stairs', '隧道楼梯', (-1110, 1140, -45), (.12, 1)),
    ('b-doors', 'B 门', (-1170, 2365, 5), (-1, .1)),
]


def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'Dust-II-scene-builder'})
    with urllib.request.urlopen(req, timeout=120) as response:
        return response.read()


def named_boxes(legacy):
    with tarfile.open(fileobj=io.BytesIO(legacy)) as archive:
        with archive.extractfile('awpy-1.3.1/awpy/data/nav/nav_info.csv') as file:
            rows = csv.DictReader(io.TextIOWrapper(file, encoding='utf8'))
            return [
                (row['areaName'], [
                    sorted((float(row['northWest' + axis]), float(row['southEast' + axis])))
                    for axis in 'XYZ'
                ])
                for row in rows if row['mapName'] == 'de_dust2' and row['areaName']
            ]


def named_region(point, boxes):
    # Labels alone come from the pre-CS2 area names. Use height as well as XY
    # so tunnels and streets above them are classified separately.
    def distance(box):
        return sum(max(lo - p, p - hi, 0) ** 2 for p, (lo, hi) in zip(point, box[1]))
    return min(boxes, key=distance)[0]


def make_data(raw, legacy, temp):
    assert hashlib.sha256(raw).hexdigest() == NAV_SHA
    assert hashlib.sha256(legacy).hexdigest() == LEGACY_SHA
    temp.write_bytes(raw)
    nav = NavMesh(temp)
    boxes = named_boxes(legacy)
    keys = list(REGION_NAMES)
    vertices, vertex_ids, areas, centers = [], {}, [], {}
    bounds = {k: [[math.inf] * 3, [-math.inf] * 3] for k in keys}
    for aid in nav.areas.get_column('area_id'):
        area = nav.area(aid)
        center = area['centroid']
        centers[aid] = center
        key = named_region(center, boxes)
        indices = []
        for original in area['corners']:
            p = tuple(round(coord, 2) for coord in original)
            if p not in vertex_ids:
                vertex_ids[p] = len(vertices)
                vertices.append([int(x) if x.is_integer() else x for x in p])
            indices.append(vertex_ids[p])
            for axis, coord in enumerate(p):
                bounds[key][0][axis] = min(bounds[key][0][axis], coord)
                bounds[key][1][axis] = max(bounds[key][1][axis], coord)
        areas.append([aid, keys.index(key), indices, list(dict.fromkeys(area['connections']))])
    views = []
    for key, name, target, (dx, dy) in VIEWS:
        # Use a true polygon centre to give each entry point a margin at doors,
        # stair edges and discontinuities. Heights are from the current .nav.
        aid = min(centers, key=lambda a: sum((x-y)**2 for x, y in zip(centers[a], target)))
        x, y, z = (round(x, 2) for x in centers[aid])
        length = math.hypot(dx, dy)
        views.append(dict(id=key, name=name, area=aid, position=dict(x=x,y=y,z=z),
                          lookAt=dict(x=round(x+dx/length*160,2), y=round(y+dy/length*160,2), z=round(z+60,2))))
    return {
        'source': {'map': 'de_dust2', 'clientVersion': 2000950, 'steamBuild': 26879581,
                   'date': '2026-11-24', 'release': RELEASE.replace('download','tag'),
                   'navSha256': NAV_SHA, 'parser': 'awpy 3.3.1',
                   'labels': 'https://pypi.org/project/awpy/1.3.1/',
                   'coordinates': 'Source Hammer units, X/Y horizontal, Z up'},
        'regions': [{'id': k, 'name': REGION_NAMES[k], 'bounds': bounds[k]} for k in keys],
        'landmarks': views, 'vertices': vertices, 'areas': areas
    }


if __name__ == '__main__':
    scratch = ROOT / '.cache/tmp'
    scratch.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='navigation-', dir=scratch) as tmp:
        with zipfile.ZipFile(io.BytesIO(fetch(RELEASE + '/navs.zip'))) as bundle:
            nav_bytes = bundle.read('de_dust2.nav')
        data = make_data(nav_bytes, fetch(LEGACY), Path(tmp) / 'de_dust2.nav')
        (ROOT / 'assets/nav-data.json').write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf8')
