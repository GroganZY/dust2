"""Extract player-solid triangles from a VRF -b PHYS dump of world_physics.vmdl_c."""
import argparse
import gzip
import re
import struct
from pathlib import Path


def blob(block, name):
    match = re.search(rb'\b' + name + rb'\s*=\s*#\[([^\]]*)\]', block)
    if not match:
        raise ValueError(f'Missing physics field {name!r}')
    return bytes.fromhex(match[1].decode('ascii'))


def hull_triangles(block):
    edges = list(struct.iter_unpack('4B', blob(block, b'm_Edges')))
    for face_id, first in enumerate(blob(block, b'm_Faces')):
        edge = first
        ring = []
        while True:
            following, _, origin, face = edges[edge]
            if face != face_id or len(ring) >= len(edges):
                raise ValueError('Invalid hull half-edge cycle')
            ring.append(origin)
            edge = following
            if edge == first:
                break
        for i in range(1, len(ring) - 1):
            yield ring[0], ring[i], ring[i + 1]


def export(dump, output):
    geometry, attributes = dump.split(b'm_collisionAttributes =', 1)
    groups = re.findall(rb'\{([^{}]+m_CollisionGroupString[^{}]+)\}', attributes)
    solids = set()
    for idx, group in enumerate(groups):
        name = re.search(rb'm_CollisionGroupString\s*=\s*"([^"]+)"', group)[1].lower()
        excluded = re.search(rb'm_InteractExcludeStrings\s*=\s*\[([^\]]*)\]', group)[1]
        tags = re.search(rb'm_InteractAsStrings\s*=\s*\[([^\]]*)\]', group)[1]
        if b'"player"' not in excluded and (name == b'default' or any(
                t in tags for t in (b'"playerclip"', b'"passbullets"'))):
            solids.add(idx)
    if not solids:
        raise ValueError('No player-solid collision groups')
    vertices = {}
    triangles = bytearray()
    parts = re.split(rb'(?m)^\t{6}m_nCollisionAttributeIndex\s*=\s*', geometry)
    for part in parts[1:]:
        if int(part.split(None, 1)[0]) not in solids:
            continue
        hull = b'm_Hull =' in part
        coords = blob(part, b'm_VertexPositions' if hull else b'm_Vertices')
        local = [vertices.setdefault(p, len(vertices)) for p in struct.iter_unpack('<3f', coords)]
        faces = hull_triangles(part) if hull else struct.iter_unpack('<3I', blob(part, b'm_Triangles'))
        for a, b, c in faces:
            triangles.extend(struct.pack('<3I', local[a], local[b], local[c]))
    if not triangles:
        raise ValueError('Empty world collision mesh')
    packed = bytearray(struct.pack('<4sII', b'DPC1', len(vertices), len(triangles) // 12))
    for p in vertices:
        packed.extend(struct.pack('<3f', *p))
    packed.extend(triangles)
    output.write_bytes(gzip.compress(packed, compresslevel=9, mtime=0))
    print(f'{len(vertices)} vertices, {len(triangles)//12} triangles, solid groups {sorted(solids)}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('dump', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    export(args.dump.read_bytes(), args.output)
