"""Bake the local CS2 AK viewmodel and its first-person idle pose into an offline asset."""
import argparse
import base64
import importlib.util
import io
import json
from pathlib import Path
import re
import runpy
import struct
import subprocess

import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parents[1]
INCH = .0254
SOURCE_AXES = Rotation.from_quat([-.5, -.5, -.5, .5])
ARMS = 'weapons/models/shared/arms/weapon_arms.vmdl_c'
RIFLE = 'weapons/models/ak47/weapon_rif_ak47.vmdl_c'
IDLE = 'animation/anims/viewmodel/rifle/rifle_ak/idle_ak.vnmclip_c'


class Model:
    def __init__(self, path):
        raw = path.read_bytes()
        size = struct.unpack_from('<I', raw, 12)[0]
        self.doc = json.loads(raw[20:20+size])
        self.binary = raw[28+size:]
        self.folder = path.parent

    def array(self, index):
        a = self.doc['accessors'][index]
        v = self.doc['bufferViews'][a['bufferView']]
        dtype = {5126:'<f4', 5125:'<u4', 5123:'<u2', 5121:'u1'}[a['componentType']]
        width = {'VEC2':2, 'VEC3':3, 'VEC4':4, 'MAT4':16, 'SCALAR':1}[a['type']]
        stride = v.get('byteStride', width*np.dtype(dtype).itemsize)
        arr = np.ndarray((a['count'],width),dtype,self.binary,
                         offset=v.get('byteOffset',0)+a.get('byteOffset',0),
                         strides=(stride,np.dtype(dtype).itemsize))
        return arr / np.iinfo(arr.dtype).max if a.get('normalized') else arr

    def world_matrices(self, pose):
        nodes = self.doc['nodes']
        result = [None]*len(nodes)
        def visit(index, parent):
            n = nodes[index]
            t = n.get('translation',[0,0,0])
            r = Rotation.from_quat(n.get('rotation',[0,0,0,1]))
            if n['name'] in pose:
                track = pose[n['name']]
                t = np.array(track['position'])*INCH
                r = Rotation.from_quat(track['orientation'])
                if n['name']=='root_motion':
                    t = SOURCE_AXES.apply(t)
                    r = SOURCE_AXES*r
            local = np.eye(4)
            local[:3,:3] = r.as_matrix() @ np.diag(n.get('scale',[1,1,1]))
            local[:3,3] = t
            result[index] = parent @ local
            for child in n.get('children',[]): visit(child,result[index])
        for index in self.doc['scenes'][0]['nodes']: visit(index,np.eye(4))
        return np.array(result)


class Output:
    def __init__(self):
        self.data = bytearray()
        self.doc = dict(asset={'version':'2.0'}, scenes=[{'nodes':[0]}], nodes=[{'mesh':0}],
                        meshes=[{'primitives':[]}], accessors=[], bufferViews=[],
                        images=[], textures=[], materials=[])
        self.images = {}

    def view(self, data):
        self.data.extend(bytes(-len(self.data)%4))
        v = {'buffer':0,'byteOffset':len(self.data),'byteLength':len(data)}
        self.data.extend(data)
        self.doc['bufferViews'].append(v)
        return len(self.doc['bufferViews'])-1

    def accessor(self, arr, dtype, component, kind):
        arr = np.ascontiguousarray(arr,dtype=dtype)
        a = {'bufferView':self.view(arr.tobytes()),'type':kind,'count':len(arr),'componentType':component}
        if kind=='VEC3':
            a.update(min=arr.min(axis=0).tolist(),max=arr.max(axis=0).tolist())
        self.doc['accessors'].append(a)
        return len(self.doc['accessors'])-1

    def texture(self, model, info):
        texture = model.doc['textures'][info['index']]
        path = model.folder/model.doc['images'][texture['source']]['uri']
        if path not in self.images:
            with Image.open(path) as image:
                image.thumbnail((1024,1024), Image.Resampling.LANCZOS)
                stream = io.BytesIO()
                image.convert('RGB').save(stream,'JPEG',quality=94,subsampling=0)
            index = len(self.doc['textures'])
            self.doc['images'].append({'bufferView':self.view(stream.getvalue()),'mimeType':'image/jpeg'})
            self.doc['textures'].append({'source':index})
            self.images[path] = index
        return {'index':self.images[path]}

    def bake(self, model, matrices, mount, mesh_name):
        nodes = model.doc['nodes']
        node = next(n for n in nodes if n['name'].endswith(mesh_name))
        skin = model.doc['skins'][node['skin']]
        inverse = model.array(skin['inverseBindMatrices']).reshape(-1,4,4).transpose(0,2,1)
        bones = mount @ matrices[skin['joints']] @ inverse
        for p in model.doc['meshes'][node['mesh']]['primitives']:
            mat = model.doc['materials'][p['material']]
            if mat['name']=='sticker_gaps': continue
            a = {k:model.array(i) for k,i in p['attributes'].items()}
            weights = a['WEIGHTS_0']
            weights = weights/weights.sum(axis=1,keepdims=True).clip(min=1e-9)
            transforms = np.einsum('nj,njab->nab',weights,bones[a['JOINTS_0']])
            rot = transforms[:,:3,:3]
            pos = np.einsum('nij,nj->ni',rot,a['POSITION']) + transforms[:,:3,3]
            normal = np.einsum('nij,nj->ni',rot,a['NORMAL'])
            normal /= np.linalg.norm(normal,axis=1,keepdims=True).clip(min=1e-9)
            indices = model.array(p['indices']).ravel()
            used, remap = np.unique(indices,return_inverse=True)
            attrs = {name:self.accessor(values[used],'<f4',5126,kind) for name,values,kind in
                     [('POSITION',pos,'VEC3'),('NORMAL',normal,'VEC3'),('TEXCOORD_0',a['TEXCOORD_0'],'VEC2')]}
            pbr = dict(mat['pbrMetallicRoughness'])
            for key in ['baseColorTexture','metallicRoughnessTexture']:
                if key in pbr: pbr[key] = self.texture(model,pbr[key])
            material = {'name':mat['name'],'pbrMetallicRoughness':pbr}
            for key in ['normalTexture','occlusionTexture']:
                if key in mat: material[key] = self.texture(model,mat[key])
            self.doc['meshes'][0]['primitives'].append({
                'attributes':attrs,'indices':self.accessor(remap,'<u4',5125,'SCALAR'),
                'material':len(self.doc['materials'])})
            self.doc['materials'].append(material)

    def glb(self):
        self.data.extend(bytes(-len(self.data)%4))
        self.doc['buffers'] = [{'byteLength':len(self.data)}]
        meta = json.dumps(self.doc,separators=(',',':')).encode()
        meta += b' '*(-len(meta)%4)
        return (struct.pack('<4sIIII',b'glTF',2,28+len(meta)+len(self.data),len(meta),0x4e4f534a)
                + meta + struct.pack('<II',len(self.data),0x004e4942) + self.data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ['game','vrf','dmx-module']:
        parser.add_argument('--'+arg,type=Path,required=True)
    args = parser.parse_args()
    cache = ROOT/'.cache/viewmodel/bake'
    cache.mkdir(parents=True,exist_ok=True)
    game = args.game.resolve()
    package = None
    def source(key):
        nonlocal package
        if (game/key).is_file(): return game/key
        if package is None:
            package = runpy.run_path(str(ROOT/'scripts/valve-archive-deps.py'))['index_vpk'](game/'pak01_dir.vpk')
        archive, offset, size, prefix = package[key]
        with archive.open('rb') as f:
            f.seek(offset)
            dest = cache/Path(key).name
            dest.write_bytes(prefix+f.read(size))
        return dest
    for key in (ARMS,RIFLE,IDLE):
        clip = key==IDLE
        # VRF reconstructs the DMX source tree several parents above this folder.
        out = cache/'clips/a/b/c/d/e/f' if clip else cache
        out.mkdir(parents=True,exist_ok=True)
        target = out if clip else out/(Path(key).stem+'.glb')
        flags = [] if clip else ['--gltf_export_format','glb','--gltf_textures_adapt']
        subprocess.run([args.vrf.resolve(),'-i',source(key),'--game',game,'-o',target,*flags],check=True)
    spec = importlib.util.spec_from_file_location('datamodel',args.dmx_module)
    dmx = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(dmx)
    anim = dmx.load(str(next(cache.rglob('idle_ak.dmx'))))
    pose = {}
    for channel in anim.elements:
        if channel.type=='DmeChannel':
            bone = channel['toElement'].name
            pose.setdefault(bone,{})[channel['toAttribute']] = list(channel['log']['layers'][0]['values'][0])
    arms = Model(cache/'weapon_arms.glb')
    rifle = Model(cache/'weapon_rif_ak47.glb')
    arm_pose = arms.world_matrices(pose)
    rifle_bind = rifle.world_matrices({})
    def bone(model,name):
        return next(i for i,n in enumerate(model.doc['nodes']) if n['name']==name)
    mount = arm_pose[bone(arms,'wpn')] @ np.linalg.inv(rifle_bind[bone(rifle,'weapon')])
    out = Output()
    out.bake(arms,arm_pose,np.eye(4),'unnamed_1')
    out.bake(rifle,rifle_bind,mount,'body_hd')
    blob = out.glb()
    folder = ROOT/'data'
    output = folder/'player-view.js'
    output.write_text('window.dustChunk("'+base64.b64encode(blob).decode()+'");\n')
    icons = {
        'rifle':'icons/equipment/ak47.vsvg_c', 'health':'hud/health_cross.vsvg_c',
        'armor':'hud/armor_helmet.vsvg_c', 't':'icons/t_logo.vsvg_c','ct':'icons/ct_logo.vsvg_c',
        'radar':'overheadmaps/de_dust2_radar_psd.vtex_c',
    }
    hud = {}
    art = cache/'hud'
    art.mkdir(exist_ok=True)
    for name, relative in icons.items():
        key = 'panorama/images/'+relative
        subprocess.run([args.vrf.resolve(),'-i',source(key),'--game',game,'-o',art],check=True)
        mime, extension = ('image/png','.png') if name=='radar' else ('image/svg+xml','.svg')
        image = (art/(Path(relative).stem+extension)).read_bytes()
        hud[name] = 'data:'+mime+';base64,'+base64.b64encode(image).decode()
    overview = source('resource/overviews/de_dust2.txt').read_text()
    hud['overview'] = {key:float(re.search('"'+key+r'"\s+"([^"]+)"',overview)[1])
                       for key in ('pos_x','pos_y','scale')}
    (folder/'player-hud.js').write_text('window.dustPlayerArt='+json.dumps(hud)+';\n')
    (folder/'player-view.json').write_text(json.dumps({'bytes':len(blob),'parts':[
        {'file':'data/'+output.name,'bytes':len(blob)}]}))
    print('Baked first-person viewmodel:',len(blob),'bytes')

if __name__=='__main__':
    main()
