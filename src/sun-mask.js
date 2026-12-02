import * as T from 'three';
import { readResource } from './resource-pack.js';

// The native atlas is stored as a single linear channel. It uses the same UV
// orientation as the compact PNG included for older or lower-limit devices.
export async function loadSunMask(renderer, compactTexture) {
  const maxSize = renderer.capabilities.maxTextureSize;
  if (!window.dustResources.sunMask || !globalThis.DecompressionStream || maxSize < 8192) {
    return compactTexture(await readResource('directShadow'));
  }
  const bytes = await readResource('sunMask');
  const dims = new DataView(bytes.buffer, bytes.byteOffset, 8);
  const width = dims.getUint32(0, true), height = dims.getUint32(4, true);
  if (width !== 8192 || height !== 8192) throw new Error('Unexpected native sunlight atlas dimensions');
  const stream = new Blob([bytes.subarray(8)]).stream().pipeThrough(new DecompressionStream('gzip'));
  const pixels = new Uint8Array(await new Response(stream).arrayBuffer());
  if (pixels.length !== width * height) throw new Error('Incomplete native sunlight atlas');
  const texture = new T.DataTexture(pixels, width, height, T.RedFormat, T.UnsignedByteType);
  texture.name = 'Dust II native sunlight occlusion';
  texture.magFilter = texture.minFilter = T.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
