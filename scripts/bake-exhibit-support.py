"""Bake display-only earth and cutaway wall backs from the exported Dust II world.

Requires numpy, scipy, scikit-image, shapely, embreex, and fast-simplification.
Usage: python scripts/bake-exhibit-support.py [--survey /path/to/cached.npz]
"""
import argparse
import base64
import json
from pathlib import Path

import fast_simplification
import numpy as np
from scipy import ndimage
from shapely import contains_xy
from shapely.geometry import MultiPoint
from skimage.measure import marching_cubes

ROOT = Path(__file__).resolve().parents[1]
UNIT = 44 * .0254
ORIGIN_X, ORIGIN_Z = 5.072727, 22.413636
BOARD_Y = -4.93
STEP = .25
EXCLUDE = ('antenna', 'antenne', 'wire', 'cable', 'dish', 'tarp', 'pipe', 'traffic',
           'foliage', 'canopy', 'awning', 'tree', 'plants', 'palm', 'dirtpile', 'fence',
           'ladder', 'metal_railing', 'window_inset', 'decal')


def sample_source(root):
    from embreex.rtcore_scene import EmbreeScene
    from embreex.mesh_construction import TriangleMesh

    scene = EmbreeScene()
    directory = root / '.cache/valve/converted/world'
    world = json.loads((directory / 'world.gltf').read_text())
    binary = (directory / world['buffers'][0]['uri']).read_bytes()
    types = {5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}
    groups = [([], [], [0]) for _ in range(4)]

    def accessor(index):
        a = world['accessors'][index]
        view = world['bufferViews'][a['bufferView']]
        typ = np.dtype(types[a['componentType']])
        width = {'SCALAR': 1, 'VEC3': 3}[a['type']]
        return np.ndarray((a['count'], width), typ, binary,
                          offset=view.get('byteOffset', 0) + a.get('byteOffset', 0),
                          strides=(view.get('byteStride', typ.itemsize * width), typ.itemsize))

    for node in world['nodes']:
        if 'mesh' not in node:
            continue
        transform = np.array(node.get('matrix', np.eye(4).ravel()), dtype='f').reshape(4, 4).T
        for primitive in world['meshes'][node['mesh']]['primitives']:
            material = world['materials'][primitive['material']]
            name = material['name'].lower()
            if material.get('alphaMode', 'OPAQUE') != 'OPAQUE' or any(k in name for k in EXCLUDE):
                continue
            faces = accessor(primitive['indices']).reshape(-1, 3)
            used, indices = np.unique(faces, return_inverse=True)
            xyz = accessor(primitive['attributes']['POSITION'])[used] @ transform[:3, :3].T + transform[:3, 3]
            coords = xyz[:, [2, 1, 0]] / UNIT
            coords[:, 0] += ORIGIN_X
            coords[:, 2] = ORIGIN_Z - coords[:, 2]
            if any(s in name for s in ('kasbah', 'mudbrick', 'sandstone')):
                category = 2
            elif any(s in name for s in ('plaster', 'apartment', 'wall')):
                category = 1
            elif any(s in name for s in ('ground', 'pavement', 'asphalt', 'street', 'concrete', 'road')):
                category = 0
            else:
                category = 3
            vertices, triangles, size = groups[category]
            vertices.append(coords)
            triangles.append(indices.reshape(-1, 3).astype('i') + size[0])
            size[0] += len(coords)
    meshes = [TriangleMesh(scene, np.concatenate(v), np.concatenate(f)) for v, f, _ in groups]
    x = np.arange(-100.25, 79, STEP, dtype='f')
    z = np.arange(-90.25, 90, STEP, dtype='f')
    xx, zz = np.meshgrid(x, z)
    origins = np.column_stack([xx.ravel(), np.full(xx.size, BOARD_Y - .004, 'f'), zz.ravel()])
    def cast(direction):
        return scene.run(origins, np.array([direction], 'f'), query='INTERSECT', output=1)
    low = cast([0, 1, 0])
    origins[:, 1] = 58
    high = cast([0, -1, 0])
    return dict(x=x, z=z, bot=(low['tfar'] + np.float32(BOARD_Y-.004)).reshape(xx.shape),
                top=(58-high['tfar']).reshape(xx.shape), cat=low['geomID'].reshape(xx.shape))


def navigation_ceiling(x, z):
    nav = json.loads((ROOT / 'assets/nav-data.json').read_text())
    verts = np.array(nav['vertices']) / 44.
    verts[:, 0] += ORIGIN_X
    verts[:, 1] = ORIGIN_Z - verts[:, 1]
    limit = np.full((len(z), len(x)), 100., dtype='f')
    for _, _, ids, _ in nav['areas']:
        for j in range(1, len(ids)-1):
            a, b, c = verts[[ids[0], ids[j], ids[j+1]]]
            vertices = np.array([a, b, c])
            lo = vertices.min(axis=0)
            hi = vertices.max(axis=0)
            xs = slice(np.searchsorted(x, lo[0]), np.searchsorted(x, hi[0], 'right'))
            zs = slice(np.searchsorted(z, lo[1]), np.searchsorted(z, hi[1], 'right'))
            xx, zz = np.meshgrid(x[xs]-a[0], z[zs]-a[1])
            dx, dz = b[:2] - a[:2]
            ex, ez = c[:2] - a[:2]
            determinant = dx*ez-dz*ex
            if abs(determinant) < 1e-8:
                continue
            u, v = (xx*ez-zz*ex)/determinant, (zz*dx-xx*dz)/determinant
            inside = (u >= -1e-6) & (v >= -1e-6) & (u+v <= 1.000001)
            levels = a[2] + u*(b[2]-a[2]) + v*(c[2]-a[2])
            target = limit[zs, xs]
            target[inside] = np.minimum(target[inside], levels[inside])
    return ndimage.minimum_filter(limit, size=5) - .22


def bake(data):
    x, z, bottom, top, cat = (data[k] for k in ('x', 'z', 'bot', 'top', 'cat'))
    xx, zz = np.meshgrid(x, z)
    original = (bottom < 40) & (top > BOARD_Y)
    nearest = ndimage.distance_transform_edt(~original, return_distances=False, return_indices=True)
    filled = bottom[tuple(nearest)]
    labels, count = ndimage.label(ndimage.binary_closing(original, iterations=2))
    sizes = np.bincount(labels.ravel())
    mask = (labels > 0) & (sizes[labels] > 65)
    # Small recess on all boundaries keeps the original faces in front of the display insert.
    base = ndimage.minimum_filter(ndimage.median_filter(filled, size=3), size=3) - .13
    mask = ndimage.binary_erosion(mask)
    towers = []
    for cx, cz in [(-92, -34.5), (-72.5, -43.5), (-46, -67), (-8, -71)]:
        region = (abs(xx-cx) < 5.1) & (abs(zz-cz) < 5.1)
        stone = region & (cat == 2) & (top > 10)
        outline = MultiPoint(np.column_stack([xx[stone], zz[stone]])).minimum_rotated_rectangle
        shell = outline.buffer(-.65, join_style=2)
        # Avoid sawtooth edges on the four oblique, almost vertical historical towers.
        mask[contains_xy(outline.buffer(.45, join_style=2), xx, zz)] = False
        # The flat inset is below the parapet, measured from actual stone crest samples.
        cornice = np.percentile(top[stone], 72) - 2.6
        towers.append((np.asarray(shell.exterior.coords[:-1]), cornice))
    base = np.minimum(base, navigation_ceiling(x, z))
    base[~mask] = BOARD_Y - .7
    # Voxel centres align to the board surface; bottom cuts into the display plate.
    stride = 2
    spacing = STEP * stride
    levels = np.arange(BOARD_Y-.45, np.ceil(base.max())+1, .35, dtype='f')
    height = base[::stride, ::stride]
    solid = ((levels[:, None, None] <= height) & (levels[:, None, None] >= BOARD_Y-.2))
    v, f, _, _ = marching_cubes(solid.astype('f'), .5, spacing=(.35, spacing, spacing),
                                 allow_degenerate=False)
    v = np.column_stack([x[0]+v[:, 2], levels[0]+v[:, 0], z[0]+v[:, 1]])
    # Preserve crisp planar silhouette changes; a very small fraction of triangles suffices.
    v, f = fast_simplification.simplify(v.astype('d'), f, target_count=min(24000, len(f)), agg=4)
    # Digital contour smoothing is constrained to original world-space sampling precision.
    iz = np.clip(np.rint((v[:,2]-z[0])/STEP).astype('i'), 0, len(z)-1)
    ix = np.clip(np.rint((v[:,0]-x[0])/STEP).astype('i'), 0, len(x)-1)
    original_category = cat[tuple(nearest)][iz, ix]
    high_cut = ndimage.maximum_filter(np.where(mask, base, BOARD_Y), size=7)[iz, ix] > 4.5
    category = np.where(high_cut & (original_category != 2), 1, 0)
    category[high_cut & (original_category == 2)] = 2
    f = f[:, ::-1]
    for ring, roof in towers:
        size = len(ring)
        tower = np.array([[rx, ry, rz] for ry in [BOARD_Y-.19, roof] for rx, rz in ring])
        sides = []
        for i in range(size):
            j = (i+1) % size
            sides.extend([(i, j, i+size), (j, j+size, i+size)])
        for i in range(1, size-1):
            sides.extend([(0, i+1, i), (size, size+i, size+i+1)])
        sides = np.array(sides, dtype='i')
        a,b,c = tower[sides].transpose(1,0,2)
        if np.einsum('ij,ij->', a, np.cross(b,c)) < 0:
            sides = sides[:, ::-1]
        f = np.vstack([f, sides+len(v)])
        v = np.vstack([v, tower])
        category = np.r_[category, np.full(len(tower), 2)]
    def pack(a):
        return base64.b64encode(a.tobytes()).decode()
    result = {'scale': .01, 'positions': pack(np.rint(v*100).astype('<i2')),
              'indices': pack(f.astype('<u2')), 'material': pack(category.astype('u1'))}
    assert len(v) < 65536 and np.isfinite(v).all()
    (ROOT/'src/exhibit-section.json').write_text(json.dumps(result, separators=(',', ':'))+'\n')
    print(f'{len(v):,} vertices, {len(f):,} triangles, {mask.sum()*STEP**2:.1f} square units')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--survey', type=Path, help='Use or create the native ray sample cache')
    args = parser.parse_args()
    if args.survey and args.survey.exists():
        measurements = np.load(args.survey)
    else:
        measurements = sample_source(ROOT)
        if args.survey:
            np.savez(args.survey, **measurements)
    bake(measurements)
