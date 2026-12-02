#!/usr/bin/env python3
"""Export an installed CS2 Dust II map and its native lighting to browser-readable files."""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".cache/valve"
VERSION = "21.2"
SHA256_MAC = "8051b5100f2e2e9463c5c8b8ce420461d0b5a5977aa5a4d09dc185d810017470"


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for b in iter(lambda: stream.read(1024*1024), b""):
            h.update(b)
    return h.hexdigest()


def get_cli(override):
    if override:
        return override.resolve()
    if (platform.system(),platform.machine()) != ("Darwin","arm64"):
        raise SystemExit("Supply --vrf pointing to the Source 2 Viewer CLI 21.2 release for your platform.")
    cache_bin = CACHE / ("vrf-" + VERSION)
    cli = cache_bin/"Source2Viewer-CLI"
    if cli.is_file():
        return cli
    archive = CACHE / ("vrf-" + VERSION + "-arm64.zip")
    if not archive.exists() or digest(archive) != SHA256_MAC:
        tmp = archive.with_suffix(".part")
        url = f"https://github.com/ValveResourceFormat/ValveResourceFormat/releases/download/{VERSION}/cli-macos-arm64.zip"
        with urllib.request.urlopen(url, timeout=120) as inp, tmp.open("wb") as out:
            shutil.copyfileobj(inp, out)
        if digest(tmp) != SHA256_MAC:
            raise RuntimeError("Source 2 Viewer CLI checksum mismatch")
        tmp.replace(archive)
    cache_bin.mkdir(parents=True,exist_ok=True)
    with zipfile.ZipFile(archive) as zipfile_in:
        for name in ("Source2Viewer-CLI","libSkiaSharp.dylib","libspirv-cross.dylib","THIRD_PARTY_NOTICES.txt"):
            zipfile_in.extract(name, cache_bin)
    cli.chmod(cli.stat().st_mode|0o111)
    return cli


def run_cli(cli, args, log):
    with log.open("w") as stream:
        proc=subprocess.run([str(cli),*map(str,args)],stdout=stream,stderr=subprocess.STDOUT,cwd=CACHE)
    message=log.read_text(errors="replace")
    # The CLI may exit zero after an entry-level failure.
    if proc.returncode or "file(s) failed to process" in message or "System.IO.FileNotFoundException" in message:
        raise RuntimeError(f"VRF failed. Read {log} and complete any game archive dependencies.")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    compact=CACHE/"render-game/game/csgo"
    default_game=compact if compact.exists() else CACHE/"cs2/game/csgo"
    parser.add_argument("--game",type=Path,default=default_game,help="installed game/csgo folder")
    parser.add_argument("--out",type=Path,default=CACHE/"converted")
    parser.add_argument("--vrf",type=Path,help="existing Source2Viewer-CLI binary")
    parser.add_argument("--part",choices=["world","sky","light","collision","all"],default="all")
    parser.add_argument("--light-size",type=int,default=2048,help="maximum output texture dimensions")
    args=parser.parse_args(); game=args.game.resolve(); out=args.out.resolve()
    if not (game/"gameinfo.gi").is_file(): raise SystemExit(f"Expected {game/'gameinfo.gi'}")
    CACHE.mkdir(parents=True,exist_ok=True);out.mkdir(parents=True,exist_ok=True)
    cli=get_cli(args.vrf)
    version=subprocess.check_output([str(cli),"--version"],text=True).splitlines()[0]
    if not version.startswith("Version: " + VERSION + "."): raise SystemExit(f"Unsupported VRF release: {version}")
    main_path = "maps/de_dust2"
    sky_path = "maps/prefabs/de_dust2/de_dust2_skybox"
    if args.part in {"all","collision"}:
        stage=CACHE/"player-collision"
        stage.mkdir(exist_ok=True)
        physics=stage/"world_physics.vmdl_c"
        dump=stage/"physics.txt"
        run_cli(cli,["-i",game/(main_path+".vpk"),"-f",main_path+"/world_physics.vmdl_c","-o",physics],stage/"extract.log")
        with dump.open("wb") as stream:
            subprocess.run([cli,"-i",physics,"-b","PHYS"],stdout=stream,check=True)
        subprocess.run([sys.executable,ROOT/"scripts/export-player-collision.py",dump,out/"player-collision.bin.gz"],check=True)
    for name,source in [("world",main_path),("sky",sky_path)]:
        if args.part not in {name,"all"}: continue
        folder = out/name; folder.mkdir(exist_ok=True); gltf=folder/(name+".gltf")
        run_cli(cli,["--game",game,"-i",game/(source+".vpk"),"-f",source+".vmap_c","-o",gltf,
                     "--gltf_export_format","gltf","--gltf_textures_adapt","--gltf_export_extras"],out/(name+".log"))
        j=json.loads(gltf.read_text())
        uris=[row["uri"] for field in ("images","buffers") for row in j.get(field,[]) if "uri" in row]
        if not j.get("meshes") or not all((folder/name).exists() for name in uris if not name.startswith("data:")):
            raise RuntimeError(f"Incomplete glTF output: {gltf}")
        report = {"source":source+".vpk","sha256":digest(game/(source+".vpk")), "exporter":version,
                  "meshes":len(j["meshes"]),"nodes":len(j["nodes"]),"materials":len(j.get("materials",[])),
                  "imageCount":len(j.get("images",[])),"uriCount":len(uris)}
        (folder/"export.json").write_text(json.dumps(report,indent=2)+"\n")
        print(f"{gltf} — {report}")
    if args.part in {"all","light"}:
        tools=CACHE/"lighting-tools"
        if not (tools/"node_modules/@gmvjs/source2/dist/texture.js").is_file():
            subprocess.run(["npm","install","--prefix",tools,"--cache",ROOT/".cache/npm","--ignore-scripts","--no-fund","--no-audit",
                            "@gmvjs/source2@0.1.2","pngjs@7.0.0"],check=True)
        for name,source in [("world",main_path),("sky",sky_path)]:
            intermediate=CACHE/("lighting" if name=="world" else "sky-lighting")
            intermediate.mkdir(exist_ok=True)
            entries={key+".vtex_c":source+"/lightmaps/"+key+".vtex_c"
                     for key in ("irradiance","direct_light_shadows","directional_irradiance")}
            entries.update({"world.vwrld_c":source+"/world.vwrld_c","default_ents.vents_c":source+"/entities/default_ents.vents_c"})
            for local,vpk_path in entries.items():
                run_cli(cli,["-i",game/(source+".vpk"),"-f",vpk_path,"-o",intermediate/local],intermediate/(local+".log"))
            run_cli(cli,["-i",intermediate/"default_ents.vents_c","-d","-o",intermediate/"entities.txt"],intermediate/"entities.log")
            lighting=out if name=="world" else out/"sky-lighting"
            subprocess.run(["node",ROOT/"scripts/export-valve-lighting.mjs",intermediate,lighting,
                            tools/"node_modules",str(args.light_size)],check=True)
            if name == "world":
                subprocess.run(["node", ROOT/"scripts/export-sun-mask.mjs", intermediate/"direct_light_shadows.vtex_c",
                                lighting/"sun-mask.bin", tools/"node_modules"], check=True)
                subprocess.run([sys.executable, ROOT/"scripts/export-valve-probes.py", "--map", game/(source+".vpk"),
                                "--vrf", cli, "--out", lighting/"probe-volumes.bin"], check=True)
            gltf=out/name/(name+".gltf")
            if gltf.exists():
                raw=CACHE/"uv-check/raw"
                run_cli(cli,["-i",game/(source+".vpk"),"-e","vmdl_c","-f",source+"/worldnodes/","-o",raw,
                             "--quiet"],intermediate/"worldnodes.log")
                scales=json.loads((lighting/"lighting.json").read_text())["scale"]
                subprocess.run(["node",ROOT/"scripts/identify-valve-light-uv.mjs",gltf,
                                raw/source/"worldnodes",tools/"node_modules",*map(str,scales)],check=True)


if __name__=="__main__":
    main()
