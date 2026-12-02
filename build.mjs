import { build } from 'esbuild';
import { access, readFile, writeFile } from 'node:fs/promises';

const root = new URL('./', import.meta.url);
process.chdir(decodeURIComponent(root.pathname));
const inputs = ['data/manifest.js', 'assets/nav-data.json', 'src/exhibit-section.json', 'src/valve-effect-masks.json'];
for (const path of inputs) {
  try { await access(new URL(path, root)); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`缺少本地资源 ${path}。请按 README.md 导入构建数据，或按 BUILD.md 从自己的 CS2 安装导出。`);
  }
}
const read = path => readFile(new URL(path, root));
const pack = await build({
  entryPoints: ['src/main.js'], bundle: true, minify: true, format: 'iife',
  target: 'es2020', platform: 'browser', write: false, legalComments: 'inline',
});
const license = (await read('node_modules/three/LICENSE')).toString();
let viewManifest;
try { viewManifest=JSON.parse(await read('data/player-view.json')); }
catch(error) { if(error.code!=='ENOENT')throw error; }
let playerScripts='';
if(viewManifest){
  const manifest=viewManifest;
  await access(new URL('data/player-hud.js',root));
  for(const part of manifest.parts)await access(new URL(part.file,root));
  playerScripts = '<script src="./data/player-hud.js"></script><script>window.dustResources.playerView='+
    JSON.stringify(manifest).replaceAll('<','\\u003c')+';</script>';
}
const hudStyle = await read('src/player-hud.css');
const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#535c5b"><title>Dust II · 炙热沙城</title>
<style>html,body{margin:0;overflow:hidden;width:100%;height:100%;background:#60696a}body{background:radial-gradient(ellipse at 49% 39%,#85887f 0%,#67716f 42%,#3e4d51 100%)}canvas{display:block;width:100%;height:100%;touch-action:none;outline:none;cursor:grab}canvas:active{cursor:grabbing}output{position:fixed;bottom:1rem;left:1rem;max-width:90%;font:16px system-ui;color:white}${hudStyle}</style></head>
<body><canvas tabindex="0" aria-label="炙热沙城 II 三维地图。Enter 进入第一人称，WASD 跑动，空格跳跃，按住 Ctrl 或 C 蹲下，Shift 慢走，单击或拖动环顾，F 切换飞行，Q 和 E 升降，0 打开全图。触屏长按左侧后滑动行走，右手转向。"></canvas>
<script src="./data/manifest.js"></script>${playerScripts}
<!-- Three.js / MIT: ${license} -->
<script>${pack.outputFiles[0].text.replaceAll('</script','<\\/script')}</script></body></html>`;
const output = html.replace(/[\t ]+$/gm, '');
await writeFile(new URL('index.html',root), output);
console.log('index.html · '+(Buffer.byteLength(output)/1048576).toFixed(1)+' MiB');
