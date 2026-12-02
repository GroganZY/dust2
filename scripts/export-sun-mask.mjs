// Extract the original sun channel at mip zero without storing unused local-light channels.
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [input, output, modules] = process.argv.slice(2);
if (!modules) throw Error('Usage: node export-sun-mask.mjs direct_light_shadows.vtex_c sun-mask.bin module_directory');
const library = pathToFileURL(path.resolve(modules, '@gmvjs/source2/dist/texture.js'));
const { decodeVtex } = await import(library);
const { rgba, width, height, info } = decodeVtex(await readFile(input), Infinity);
if (info.format !== 20 || info.depth !== 1) throw Error('Expected the original Dust II BC7 shadow atlas');
const red = Buffer.allocUnsafe(width * height);
for (let i = 0; i < red.length; i++) red[i] = rgba[i * 4];
const header = Buffer.alloc(8);
header.writeUInt32LE(width, 0);
header.writeUInt32LE(height, 4);
const body = gzipSync(red, { level: 9 });
await writeFile(output, Buffer.concat([header, body]));
console.log(width, height, body.length, 'bytes of compressed R8 sunlight occlusion');
