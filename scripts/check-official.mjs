import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gunzipSync, inflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(resolve(project, 'data/manifest.js'), 'utf8')
  .slice('window.dustResources = '.length).trim().slice(0, -1));

function readResource(key, retain) {
  const resource = manifest[key];
  const hash = createHash('sha256');
  let total = 0;
  const full = retain ? Buffer.allocUnsafe(resource.bytes) : null;
  for (const part of resource.parts) {
    const text = readFileSync(resolve(project, part.file), 'utf8');
    assert.ok(text.startsWith("window.dustChunk('") && text.endsWith("');\n"));
    const contents = Buffer.from(text.slice(18, -4), 'base64');
    assert.equal(contents.length, part.bytes);
    if (full) contents.copy(full, total);
    hash.update(contents);
    total += contents.length;
  }
  assert.equal(total, resource.bytes);
  assert.equal(hash.digest('hex'), resource.sha256);
  return full;
}

const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const scalar = {
  5120: [1, 'getInt8', 127], 5121: [1, 'getUint8', 255], 5122: [2, 'getInt16', 32767],
  5123: [2, 'getUint16', 65535], 5125: [4, 'getUint32', 4294967295], 5126: [4, 'getFloat32', 1]
};

function accessorReader(doc, binary) {
  const decoded = new Map();
  return function read(index) {
    const a = doc.accessors[index];
    const v = doc.bufferViews[a.bufferView];
    const ext = v.extensions?.EXT_meshopt_compression;
    if (!decoded.has(a.bufferView)) {
      let bytes;
      if (ext) {
        bytes = new Uint8Array(ext.count * ext.byteStride);
        const compressed = binary.subarray(ext.byteOffset || 0, (ext.byteOffset || 0) + ext.byteLength);
        MeshoptDecoder.decodeGltfBuffer(bytes, ext.count, ext.byteStride, compressed, ext.mode, ext.filter);
      } else {
        bytes = binary.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength);
      }
      decoded.set(a.bufferView, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    }
    const data = decoded.get(a.bufferView);
    const [size, getter, max] = scalar[a.componentType];
    const n = components[a.type];
    const stride = v.byteStride || (ext?.byteStride) || n*size;
    const value = (i,c) => {
      const v = data[getter]((a.byteOffset || 0) + i*stride + c*size, true);
      return a.normalized ? Math.max(-1, v/max) : v;
    };
    return { count: a.count, value, n };
  };
}

function readGlb(raw) {
  const size = raw.readUInt32LE(12);
  return [JSON.parse(raw.subarray(20,20+size)), raw.subarray(28+size)];
}

function compareScene(key, folder) {
  const [packed, packedBin] = readGlb(readResource(key, true));
  const info = manifest[key].info;
  assert.equal(packed.images.length, info.images);
  assert.ok(packed.images.every(i => i.mimeType === 'image/ktx2' && i.bufferView !== undefined));
  assert.ok(packed.materials.every(m => m.extras?.vmat?.Name));
  const rawPath = resolve(project, '.cache/valve/converted', folder);
  const input = JSON.parse(readFileSync(resolve(rawPath, folder+'.gltf')));
  const inputBin = readFileSync(resolve(rawPath, input.buffers[0].uri));
  const reference = JSON.parse(readFileSync(resolve(rawPath, folder+'-light-uv.json'))).meshes;
  const original = accessorReader(input,inputBin), output = accessorReader(packed,packedBin);
  const sourceNodes = new Map(input.nodes.map(node => [node.name,node]));
  let baked = 0, mixed = 0, rawSamples = 0, maxUv = 0, maxBlend = 0;
  const seen = new Set();
  for (const node of packed.nodes) {
    if (node.mesh === undefined || seen.has(node.mesh)) continue;
    seen.add(node.mesh);
    const srcMesh = sourceNodes.get(node.name)?.mesh;
    assert.ok(srcMesh !== undefined);
    const srcGroup = input.meshes[srcMesh].primitives;
    for (const [i,p] of packed.meshes[node.mesh].primitives.entries()) {
      const attrs = p.attributes, src = srcGroup[i]?.attributes;
      if (!src) continue;
      const details = reference[srcMesh]?.[i];
      if (attrs._DUST_LIGHT_UV !== undefined) {
        assert.ok(details, 'Missing light reference for ' + node.name);
        const uv = output(attrs._DUST_LIGHT_UV);
        const materialUV = output(attrs[details.attribute]);
        const scale = details.scale || [1,1];
        for (let j = 0; j < uv.count; j+=Math.max(1,Math.floor(uv.count/32))) {
          for(let c=0;c<2;c++) maxUv=Math.max(maxUv,Math.abs(uv.value(j,c)-materialUV.value(j,c)*scale[c]));
        }
        baked++;
      }
      const hasBlend = attrs._DUST_BLEND !== undefined;
      if (hasBlend) mixed++;
      if (!(hasBlend || details) || (baked+mixed)%23!==0) continue;
      const a = original(src.POSITION), b = output(attrs.POSITION);
      const sourceLayer = hasBlend ? original(src._TEXCOORD_4) : null;
      const layer = hasBlend ? output(attrs._DUST_BLEND) : null;
      const sourceUV = details ? original(src[details.attribute]) : null;
      const uv = details ? output(attrs._DUST_LIGHT_UV) : null;
      // Compare against actual VRF vertex values. Vertices on a paint seam
      // can share a position, so consider every coincident source vertex.
      for (let j=0;j<b.count;j+=Math.max(1,Math.floor(b.count/3))) {
        const point=[0,1,2].map(c=>b.value(j,c));
        let best = Infinity;
        for (let k=0;k<a.count;k++) {
          if (point.some((v,c)=>Math.abs(v-a.value(k,c))>.002)) continue;
          let error = 0;
          if (layer) for(let c=0;c<4;c++) error=Math.max(error,Math.abs(sourceLayer.value(k,c)-layer.value(j,c)));
          if (uv) for(let c=0;c<2;c++) error=Math.max(error,Math.abs(sourceUV.value(k,c)*(details.scale?.[c]??1)-uv.value(j,c)));
          best=Math.min(best,error);
        }
        assert.ok(best<.0041, 'Vertex mismatch in '+node.name+' '+j+' delta '+best);
        maxBlend=Math.max(maxBlend,best);
        rawSamples++;
      }
    }
  }
  assert.equal(baked, info.lightPrimitives);
  assert.ok(mixed>0 && rawSamples>0 && maxUv<.00004);
  console.log(key, {images:info.images, baked, mixed, rawSamples, maxPackedUvDelta:maxUv, maxRawSampleDelta:maxBlend});
}

await MeshoptDecoder.ready;
const sunlight = readResource('sunMask',true);
assert.equal(sunlight.readUInt32LE(0),8192);
assert.equal(sunlight.readUInt32LE(4),8192);
const shadowPixels = gunzipSync(sunlight.subarray(8));
assert.equal(shadowPixels.length,8192 ** 2);
assert.equal(createHash('sha256').update(shadowPixels).digest('hex'),
  '214097dfda7b57cddc4005f05198f4fec153f4e867294bdad20d3c6a793be180');
const probes = readResource('probes',true);
assert.equal(probes.toString('ascii',0,4),'LPV2');
const headerEnd = 8+probes.readUInt32LE(4);
const meta = JSON.parse(probes.subarray(8,headerEnd).toString('utf8'));
assert.equal(meta.volumes.length,43);
assert.deepEqual(meta.dims,[192,176,120]);
const voxels = meta.dims.reduce((a,b)=>a*b);
const probePixels = inflateSync(probes.subarray(headerEnd));
assert.equal(probePixels.length,4*voxels+2*meta.gridSize.reduce((a,b)=>a*b));
const directVisibilityMask = Buffer.allocUnsafe(voxels);
for(let i=0;i<voxels;i++) directVisibilityMask[i]=probePixels[4*i+3];
assert.equal(createHash('sha256').update(directVisibilityMask).digest('hex'),
  '3564538bf19cdf9f846e3566cc0579991a0891af8dd04be4e3fd7cf51fb733cf');
for (const key of Object.keys(manifest)) {
  if (!['map','skybox','sunMask','probes'].includes(key)) readResource(key,false);
}
compareScene('map','world');
compareScene('skybox','sky');
console.log('Verified all packaged checksums, KTX2 references, native lighting UVs and four-channel surface weights.');
