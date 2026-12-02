#!/usr/bin/env python3
"""Compile a complete VRF map export and publish content-addressed offline scripts.

python3 scripts/pack-official.py --map path/to/world.gltf --light-uv path/to/world-light-uv.json
"""
import argparse
import base64
import hashlib
import json
import mmap
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
from urllib.parse import quote, unquote

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / '.cache/packing'
CONVERTED = ROOT / '.cache/valve/converted'
JSON_CHUNK = 0x4E4F534A
CHUNK_SIZE = 6 * 1024 * 1024
GLTF_MIME = 'model/gltf-binary'
LIGHT_ATTRIBUTE = '_DUST_LIGHT_UV'
SIDE_FILES = {
    'playerCollision': ('player-collision.bin.gz', 'application/gzip'),
    'irradiance': ('irradiance.hdr', 'image/vnd.radiance'),
    'directShadow': ('direct_light_shadows.png', 'image/png'),
    'sunMask': ('sun-mask.bin', 'application/octet-stream'),
    'probes': ('probe-volumes.bin', 'application/octet-stream'),
    'directionalIrradiance': ('directional_irradiance.png', 'image/png'),
    'lighting': ('lighting.json', 'application/json'),
    'layers': ('surface-layers.bin', 'application/octet-stream'),
    'skyHDR': ('sky.hdr', 'image/vnd.radiance'),
    'skyLUT': ('sky-lut.bin', 'application/octet-stream'),
    'skyInfo': ('sky-info.json', 'application/json'),
    'skyIrradiance': ('sky-lighting/irradiance.hdr', 'image/vnd.radiance'),
    'skyDirectShadow': ('sky-lighting/direct_light_shadows.png', 'image/png'),
    'skyDirectionalIrradiance': ('sky-lighting/directional_irradiance.png', 'image/png'),
    'skyLighting': ('sky-lighting/lighting.json', 'application/json'),
}
BASIS = ROOT / 'node_modules/three/examples/jsm/libs/basis'


def compact(value):
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False)


def read_gltf(path):
    if path.suffix.lower() == '.gltf':
        return json.loads(path.read_text(encoding='utf-8-sig')), 0
    with path.open('rb') as src:
        header = src.read(20)
        magic, version, total, n, kind = struct.unpack('<4s4I', header)
        if magic != b'glTF' or version != 2 or kind != JSON_CHUNK or total != path.stat().st_size:
            raise ValueError('Invalid GLB header: ' + str(path))
        return json.loads(src.read(n)), 20 + n


def primitives(doc):
    for m, mesh in enumerate(doc.get('meshes', [])):
        for i, primitive in enumerate(mesh.get('primitives', [])):
            yield m, i, primitive


def next_channel(doc, prefix):
    keys = [int(key[len(prefix):]) for _, _, p in primitives(doc)
            for key in p['attributes'] if key.startswith(prefix) and key[len(prefix):].isdigit()]
    return max(keys, default=-1) + 1


def source_location(path, uri):
    if uri.startswith('data:') or '://' in uri:
        raise ValueError('Expected a local VRF file URI: ' + uri[:120])
    return path.parent / unquote(uri)


class UvBuffer:
    def __init__(self, doc, path, target, bin_offset):
        self.doc = doc
        self.path = path
        self.target = target
        self.bin_offset = bin_offset
        self.file = None
        self.buffer_index = len(doc['buffers'])
        self.maps = {}
        self.indices = {}

    def data(self, index):
        if index not in self.maps:
            uri = self.doc['buffers'][index].get('uri')
            if uri and uri.startswith('data:'):
                self.maps[index] = (base64.b64decode(uri.split(',', 1)[1]), 0)
            else:
                src = source_location(self.path, uri) if uri else self.path
                with src.open('rb') as f:
                    self.maps[index] = (mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ),
                                        0 if uri else self.bin_offset + 8)
        return self.maps[index]

    def scaled(self, accessor_index, scale):
        key = (accessor_index, scale[0], scale[1])
        if key in self.indices:
            return self.indices[key]
        a = self.doc['accessors'][accessor_index]
        if a['type'] != 'VEC2' or 'sparse' in a:
            raise ValueError('Expected a dense VEC2 lightmap accessor: ' + str(accessor_index))
        if scale == [1, 1]:
            return accessor_index
        if self.file is None:
            self.file = self.target.open('wb')
        view = self.doc['bufferViews'][a['bufferView']]
        lookup = {5126: ('f', 1), 5123: ('H', 65535), 5122: ('h', 32767),
                  5121: ('B', 255), 5120: ('b', 127)}
        scalar, divisor = lookup[a['componentType']]
        unpacker = struct.Struct('<' + scalar * 2)
        normalized = a.get('normalized', False)
        stride = view.get('byteStride', unpacker.size)
        data, start = self.data(view['buffer'])
        start += view.get('byteOffset', 0) + a.get('byteOffset', 0)
        offset = self.file.tell()
        count = a['count']
        block = bytearray(8 * count)
        for i in range(count):
            u, v = unpacker.unpack_from(data, start + i * stride)
            if normalized:
                u, v = max(-1, u / divisor), max(-1, v / divisor)
            struct.pack_into('<ff', block, i * 8, u * scale[0], v * scale[1])
        self.file.write(block)
        views = self.doc['bufferViews']
        views.append({'buffer': self.buffer_index, 'byteOffset': offset, 'byteLength': len(block), 'target': 34962})
        result = len(self.doc['accessors'])
        self.doc['accessors'].append({'bufferView': len(views)-1, 'componentType': 5126,
                                      'count': count, 'type': 'VEC2'})
        self.indices[key] = result
        return result

    def close(self):
        for data, _ in self.maps.values():
            if isinstance(data, mmap.mmap):
                data.close()
        if self.file is not None:
            length = self.file.tell()
            self.file.close()
            self.doc['buffers'].append({'uri': self.target.name, 'byteLength': length})


def prepare(path, light_uv, staging):
    doc, bin_offset = read_gltf(path)
    lookup = json.loads(light_uv.read_text())['meshes'] if light_uv else {}
    channels = {}
    light_channel = 'TEXCOORD_' + str(next_channel(doc, 'TEXCOORD_'))
    channels[LIGHT_ATTRIBUTE] = light_channel
    next_color = next_channel(doc, 'COLOR_')
    extras_file = staging / 'scaled-light-uv.bin'
    uv = UvBuffer(doc, path, extras_file, bin_offset)
    original_buffers = len(doc['buffers'])
    tagged = 0
    try:
        for m, i, p in primitives(doc):
            attrs = p['attributes']
            detail = lookup.get(str(m), {}).get(str(i))
            if detail is not None:
                src = detail['attribute']
                attrs[light_channel] = uv.scaled(attrs[src], detail.get('scale', [1, 1]))
                tagged += 1
            # Native VMAT blend weights may be stored in _COLOR_n. gltfpack
            # ignores arbitrary custom semantics; transport them as recognized
            # channels and restore the exact source names in the finished GLB.
            for key in list(attrs):
                if key == '_TEXCOORD_4':
                    # VRF exports Source's four RGBA8 layer weights as FLOAT4.
                    # The shader consumes the red channel; preserve all four.
                    if '_DUST_BLEND' not in channels:
                        channels['_DUST_BLEND'] = 'COLOR_' + str(next_color)
                        next_color += 1
                    attrs[channels['_DUST_BLEND']] = attrs.pop(key)
                elif key.startswith('_COLOR_'):
                    if key not in channels:
                        channels[key] = 'COLOR_' + str(next_color)
                        next_color += 1
                    attrs[channels[key]] = attrs.pop(key)
    finally:
        uv.close()
    if tagged != sum(len(entries) for entries in lookup.values()):
        raise ValueError('Lighting metadata references missing map primitives')
    for asset in doc['buffers'][:original_buffers] + doc.get('images', []):
        uri = asset.get('uri')
        if uri and not uri.startswith('data:'):
            local = source_location(path, uri)
            if not local.is_file():
                raise FileNotFoundError(local)
            asset['uri'] = quote(os.path.relpath(local, staging), safe='/._-')
    if bin_offset:
        # gltfpack needs a local URI after changing the GLB JSON.
        with path.open('rb') as src:
            src.seek(bin_offset)
            byte_length, kind = struct.unpack('<II', src.read(8))
            if kind != 0x004E4942 or byte_length < doc['buffers'][0]['byteLength']:
                raise ValueError('Invalid embedded GLB buffer: ' + str(path))
            with (staging / 'embedded.bin').open('wb') as dest:
                shutil.copyfileobj(src, dest, 2**20)
        doc['buffers'][0]['uri'] = 'embedded.bin'
    prepared = staging / 'prepared.gltf'
    prepared.write_text(compact(doc), encoding='utf8')
    return prepared, doc, channels, tagged


def reuse_ktx2(prepared, doc, encoded):
    cache, binary = read_gltf(encoded)
    images = {i.get('name'): i for i in cache['images']}
    if any(i.get('name') not in images for i in doc['images']):
        raise ValueError('Precompressed images do not match this VRF export')
    with encoded.open('rb') as src:
        for i, image in enumerate(doc['images']):
            cached = images[image['name']]
            view = cache['bufferViews'][cached['bufferView']]
            if cached.get('mimeType') != 'image/ktx2':
                raise ValueError('Encoded image is not KTX2')
            src.seek(binary + 8 + view.get('byteOffset', 0))
            path = prepared.parent / f'cache-image-{i}.ktx2'
            path.write_bytes(src.read(view['byteLength']))
            image['uri'] = path.name
            image['mimeType'] = 'image/ktx2'
    for texture in doc['textures']:
        index = texture.pop('source')
        texture.setdefault('extensions', {})['KHR_texture_basisu'] = {'source': index}
    for key in ['extensionsUsed', 'extensionsRequired']:
        if 'KHR_texture_basisu' not in doc.setdefault(key, []):
            doc[key].append('KHR_texture_basisu')
    prepared.write_text(compact(doc), encoding='utf8')

def restore_glb(path, output, channels):
    doc, data_start = read_gltf(path)
    reverse = {packed: original for original, packed in channels.items()}
    for _, _, primitive in primitives(doc):
        attrs = primitive['attributes']
        for packed in list(attrs):
            if packed in reverse:
                attrs[reverse[packed]] = attrs.pop(packed)
    text = compact(doc).encode()
    text += b' ' * (-len(text) % 4)
    size = 20 + len(text) + path.stat().st_size - data_start
    with path.open('rb') as src, output.open('wb') as dest:
        dest.write(struct.pack('<4s4I', b'glTF', 2, size, len(text), JSON_CHUNK))
        dest.write(text)
        src.seek(data_start)
        shutil.copyfileobj(src, dest, 2**20)
    return doc


def summarize(doc):
    primitive_list = [p for _, _, p in primitives(doc)]
    meshes = doc.get('meshes', [])
    attrs = sorted({k for p in primitive_list for k in p['attributes']})
    def triangles(mesh):
        return sum(doc['accessors'][p.get('indices', p['attributes']['POSITION'])]['count'] // 3
                   for p in mesh.get('primitives', []) if p.get('mode', 4) == 4)
    tris = [triangles(m) for m in meshes]
    total = 0
    instances = 0
    nodes = doc.get('nodes', [])
    stack = list(doc['scenes'][doc.get('scene', 0)].get('nodes', []))
    while stack:
        node = nodes[stack.pop()]
        stack.extend(node.get('children', []))
        if 'mesh' not in node:
            continue
        gpu = node.get('extensions', {}).get('EXT_mesh_gpu_instancing', {}).get('attributes', {})
        count = doc['accessors'][next(iter(gpu.values()))]['count'] if gpu else 1
        total += count * tris[node['mesh']]
        instances += count
    material_ids = {p['material'] for p in primitive_list if 'material' in p}
    materials = [doc['materials'][i] for i in material_ids]
    return {
        'meshes': len(meshes), 'primitives': len(primitive_list), 'meshInstances': instances,
        'triangles': total, 'materials': len(materials), 'images': len(doc.get('images', [])),
        'materialModes': {m['name']: m.get('alphaMode', 'OPAQUE') for m in materials if m.get('name')},
        'attributes': attrs, 'lightPrimitives': sum(LIGHT_ATTRIBUTE in p['attributes'] for p in primitive_list)
    }


def count_degenerate(doc, prepared):
    # gltfpack discards zero-area triangles, e.g. several thousand on the
    # native skydome. Verify that removal against original indexed positions.
    source = UvBuffer(doc, prepared, prepared.parent/'unused.bin', 0)
    def view(index):
        a = doc['accessors'][index]
        v = doc['bufferViews'][a['bufferView']]
        data, base = source.data(v['buffer'])
        kind = {5121:'B', 5123:'H', 5125:'I', 5126:'f'}[a['componentType']]
        width = {'SCALAR':1, 'VEC3':3}[a['type']]
        coder = struct.Struct('<' + kind*width)
        pos = base + v.get('byteOffset',0) + a.get('byteOffset',0)
        step = v.get('byteStride',coder.size)
        return [coder.unpack_from(data,pos+i*step) for i in range(a['count'])]
    counts = []
    try:
        for mesh in doc['meshes']:
            count = 0
            for p in mesh['primitives']:
                if p.get('mode',4) != 4: continue
                pts = view(p['attributes']['POSITION'])
                ids = [q[0] for q in view(p['indices'])] if 'indices' in p else list(range(len(pts)))
                for i in range(0,len(ids),3):
                    a,b,c = (pts[ids[i+j]] for j in range(3))
                    u = [b[j]-a[j] for j in range(3)]
                    v = [c[j]-a[j] for j in range(3)]
                    area2 = sum((u[(j+1)%3]*v[(j+2)%3]-u[(j+2)%3]*v[(j+1)%3])**2 for j in range(3))
                    count += area2 < 1e-20
            counts.append(count)
    finally:
        source.close()
    return sum(counts[n['mesh']] for n in doc['nodes'] if 'mesh' in n)

def optimization_command(args):
    if args.gltfpack:
        return [str(args.gltfpack.resolve())]
    exe = CACHE / 'gltfpack'
    if exe.is_file():
        return [str(exe)]
    if shutil.which('gltfpack'):
        return ['gltfpack']
    # The npm WASM edition supports geometry only. Original PNG/JPEG images
    # are embedded in that mode and the offline loader needs no transcoder.
    exe = ROOT / 'node_modules/.bin/gltfpack'
    if exe.is_file() and args.textures == 'source':
        return [str(exe)]
    raise RuntimeError('Install native gltfpack or use --textures source with the npm gltfpack package')


def compile_model(args, source, light_uv, job):
    job.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=job) as directory:
        staging = Path(directory)
        prepared, source_doc, channels, tagged = prepare(source, light_uv, staging)
        raw = staging / 'optimized.glb'
        cmd = optimization_command(args)
        cmd += ['-i', str(prepared), '-o', str(raw), '-c', '-ce', 'ext',
                '-kv', '-km', '-ke', '-kn', '-vpf', '-vp', '16', '-vtf', '-vt', '16', '-vn', '12']
        # -kn retains the VRF named graph and shared mesh references. gltfpack
        # explicitly disables -mi with -kn. No triangle simplification is used.
        cache = args.precompressed_dir/source.with_suffix('.glb').name if args.precompressed_dir else None
        if cache and cache.is_file() and args.textures == 'ktx2':
            reuse_ktx2(prepared, source_doc, cache)
        elif args.textures == 'ktx2':
            cmd += ['-tc', '-tu', 'normal', '-tq', '8', '-tj', str(args.threads)]
        elif args.textures == 'webp':
            cmd += ['-tw', '-tq', '9', '-tj', str(args.threads)]
        if args.max_texture:
            cmd += ['-tl', str(args.max_texture)]
        cmd += ['-v']
        print('Compressing', source, 'with', args.textures, flush=True)
        with (job/'gltfpack.log').open('w') as log:
            subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT, check=True)
        restored = staging / 'verified.glb'
        packed_doc = restore_glb(raw, restored, channels)
        before = summarize(source_doc)
        after = summarize(packed_doc)
        missing = {k: v for k, v in before['materialModes'].items() if after['materialModes'].get(k) != v}
        if missing:
            raise ValueError('Named materials or alpha modes missing: ' + str(list(missing.items())[:20]))
        orig_uv = {k for k in before['attributes'] if k.startswith('TEXCOORD_')} - set(channels.values())
        if orig_uv - set(after['attributes']) or (tagged and not after['lightPrimitives']):
            raise ValueError('Export omitted a required texture or lighting channel')
        if any(i.get('uri') for i in packed_doc.get('images', [])):
            raise ValueError('Packed GLB still references external images')
        if not after['triangles']:
            raise ValueError('Packed scene is empty')
        if after['triangles'] < before['triangles'] * .995:
            if before['triangles'] - after['triangles'] > count_degenerate(source_doc, prepared):
                raise ValueError(f'Unexpected geometry loss: {before["triangles"]} to {after["triangles"]} triangles')
        metadata = {k: v for k, v in after.items() if k != 'materialModes'}
        metadata['sourceTriangles'] = before['triangles']
        metadata['extensions'] = packed_doc.get('extensionsRequired', [])
        metadata['sourceLightPrimitives'] = tagged
        metadata['source'] = source.name
        print(compact(metadata), flush=True)
        target = job / 'model.glb'
        restored.replace(target)
        return target, metadata


def atomic_write(path, content):
    fd, name = tempfile.mkstemp(dir=path.parent, prefix='.writing-')
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(content)
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def shard(key, path, mime, destination, urlbase):
    digest = hashlib.sha256()
    parts = []
    total = 0
    with path.open('rb') as src:
        while True:
            chunk = src.read(CHUNK_SIZE)
            if not chunk:
                break
            digest.update(chunk)
            short = hashlib.sha256(chunk).hexdigest()[:16]
            name = f'{key}-{len(parts):03}-{short}.js'
            target = destination / name
            payload = b"window.dustChunk('" + base64.b64encode(chunk) + b"');\n"
            if not target.is_file() or target.stat().st_size != len(payload):
                atomic_write(target, payload)
            parts.append({'file': urlbase + name, 'bytes': len(chunk)})
            total += len(chunk)
    return {'mime': mime, 'bytes': total, 'sha256': digest.hexdigest(), 'parts': parts}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--map', type=Path)
    parser.add_argument('--sidecars-only', action='store_true', help='Refresh ancillary resources of an already published map')
    parser.add_argument('--light-uv', type=Path)
    parser.add_argument('--skybox', type=Path)
    parser.add_argument('--sky-light-uv', type=Path)
    parser.add_argument('--converted', type=Path, default=CONVERTED)
    parser.add_argument('--output', type=Path, default=ROOT/'data')
    parser.add_argument('--url-base', default='data/')
    parser.add_argument('--work', type=Path, default=CACHE/'production')
    parser.add_argument('--textures', choices=['ktx2', 'webp', 'source'], default='ktx2')
    parser.add_argument('--threads', type=int, default=4)
    parser.add_argument('--max-texture', type=int, default=0, help='Optional dimension limit, 0 retains source resolution')
    parser.add_argument('--gltfpack', type=Path)
    parser.add_argument('--precompressed-dir', type=Path, help='Reuse named KTX2 images from the same export, e.g. world.glb and sky.glb')
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    resources = {}
    def model(key, path, uv):
        file, info = compile_model(args, path.resolve(), uv.resolve() if uv else None, args.work.resolve()/key)
        resources[key] = shard(key, file, GLTF_MIME, output, args.url_base)
        resources[key]['info'] = info
    if args.sidecars_only:
        previous = (output/'manifest.js').read_text()
        prefix = 'window.dustResources = '
        if not previous.startswith(prefix) or not previous.rstrip().endswith(';'):
            raise ValueError('Unrecognized existing map manifest')
        resources = json.loads(previous[len(prefix):].rstrip()[:-1])
    else:
        if args.map is None:
            parser.error('--map is required when creating an archive')
        model('map', args.map, args.light_uv)
        if args.skybox:
            model('skybox', args.skybox, args.sky_light_uv)
    for key, (name, mime) in SIDE_FILES.items():
        path = args.converted / name
        if path.is_file():
            resources[key] = shard(key, path, mime, output, args.url_base)
    if args.textures == 'ktx2':
        for key, file, mime in [('basisJS','basis_transcoder.js','text/javascript'),('basisWasm','basis_transcoder.wasm','application/wasm')]:
            resources[key] = shard(key, BASIS / file, mime, output, args.url_base)
    atomic_write(output/'manifest.js', ('window.dustResources = ' + compact(resources) + ';\n').encode())
    print('Published', output/'manifest.js', sum(len(r['parts']) for r in resources.values()), 'offline parts')


if __name__ == '__main__':
    main()
