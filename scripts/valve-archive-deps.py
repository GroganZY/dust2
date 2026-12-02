#!/usr/bin/env python3
"""List only Steam VPK parts containing compiled visual resources referenced by Dust II.

Point at csgo containing pak01_dir.vpk and maps/de_dust2.vpk. Download the
printed missing parts using DepotDownloader -filelist, then run this again.
VPK v2 and Source 2 RERL layouts follow ValveResourceFormat's package reader
and ResourceExtRefList.Read. No network request or game installation is needed.
"""

import argparse
from collections import Counter
from pathlib import Path
import struct
import sys


VISUAL = {
    ".vmap_c",
    ".vwrld_c",
    ".vwnod_c",
    ".vmdl_c",
    ".vmesh_c",
    ".vmat_c",
    ".vtex_c",
    ".vagrp_c",
    ".vskel_c",
    ".vmorf_c",
    ".vents_c",
    ".vmap",
}


def zero_string(data, offset):
    end = data.index(b"\0", offset)
    return data[offset:end].decode(), end + 1


def index_vpk(path, include_crc=False):
    with path.open("rb") as inp:
        magic, version, tree = struct.unpack("<3I", inp.read(12))
        if magic != 0x55AA1234 or version != 2:
            raise ValueError(path)
        inp.seek(28)
        data = inp.read(tree)
    stop = 28 + tree
    off = 0
    result = {}
    while True:
        ext, off = zero_string(data, off)
        if not ext:
            break
        while True:
            folder, off = zero_string(data, off)
            if not folder:
                break
            while True:
                name, off = zero_string(data, off)
                if not name:
                    break
                crc, pbytes, part, start, size, end = struct.unpack_from(
                    "<IHHIIH", data, off
                )
                off += 18
                if end != 65535:
                    raise ValueError("Incorrect Valve VPK entry")
                pre = data[off : off + pbytes]
                off += pbytes
                key = (folder + "/" if folder != " " else "") + name + "." + ext
                archive = (
                    path
                    if part == 32767
                    else path.with_name(
                        path.name.replace("_dir.vpk", f"_{part:03d}.vpk")
                    )
                )
                result[key] = (
                    archive,
                    stop + start if part == 32767 else start,
                    size,
                    pre,
                )
                if include_crc:
                    result[key] += (crc,)
    return result


def dependencies(content):
    if len(content) < 16:
        return
    declared, header, _, offset, count = struct.unpack_from("<IHHII", content)
    if header != 12 or offset + 8 + count * 12 > len(content):
        return
    start = 8 + offset
    for i in range(count):
        idx = start + i * 12
        tag, offset, size = struct.unpack_from("<4sII", content, idx)
        if tag != b"RERL" or size < 8:
            continue
        loc = idx + 4 + offset
        relative, n = struct.unpack_from("<II", content, loc)
        for j in range(n):
            string_offset = loc + relative + j * 16 + 8
            rel = struct.unpack_from("<i", content, string_offset)[0]
            name, _ = zero_string(content, string_offset + rel)
            if name:
                yield name if name.endswith("_c") else name + "_c"


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("csgo", type=Path)
    ap.add_argument("--list", type=Path, required=True)
    ap.add_argument("--entries", type=Path)
    ap.add_argument(
        "--loose-root", type=Path, help="SteamFileDownloader output game/ directory"
    )
    ap.add_argument(
        "--missing-entries",
        type=Path,
        help="List VPK entry patterns usable with SteamFileDownloader get",
    )
    args = ap.parse_args()
    root = args.csgo
    core = root.parent / "core/pak01_dir.vpk"
    index = index_vpk(core) if core.exists() else {}
    index.update(index_vpk(root / "pak01_dir.vpk"))
    local = {}
    for pkg in sorted((root / "maps").rglob("*dust2*.vpk")):
        if pkg.name.startswith("._"):
            continue
        entries = index_vpk(pkg)
        local.update(entries)
    index.update(local)
    queue = [k for k in local if Path(k).suffix in VISUAL]
    visited = set()
    missing = set()
    missing_entries = set()
    unresolved = set()
    opened = {}
    counts = Counter()
    # Skip reading texture bulk for the RERL pass; textures are terminal.
    while queue:
        name = queue.pop()
        if name in visited or Path(name).suffix not in VISUAL:
            continue
        visited.add(name)
        entry = index.get(name)
        if not entry:
            unresolved.add(name)
            continue
        path, off, size, pre = entry
        loose = (
            args.loose_root / path.parent.name / "pak01_dir" / name
            if args.loose_root
            else None
        )
        have_loose = bool(loose and loose.is_file())
        if not have_loose and not path.is_file():
            missing.add(path)
            missing_entries.add(f"game/{path.parent.name}/pak01_dir.vpk:{name}")
            continue
        if Path(name).suffix == ".vtex_c":
            continue
        if have_loose:
            data = loose.read_bytes()
        else:
            if path not in opened:
                opened[path] = path.open("rb")
            f = opened[path]
            f.seek(off)
            data = pre + f.read(size)
        refs = list(dependencies(data))
        queue.extend(refs)
        counts[Path(name).suffix] += 1
    for f in opened.values():
        f.close()
    args.list.write_text(
        "".join(f"game/{p.relative_to(root.parent)}\n" for p in sorted(missing))
    )
    if args.missing_entries:
        args.missing_entries.write_text(
            "".join(k + "\n" for k in sorted(missing_entries))
        )
    if args.entries:
        args.entries.write_text("".join(k + "\n" for k in sorted(visited)))
    print(
        f"{len(local)} map entries, {len(visited)} visual references, {len(missing)} missing archive(s), {len(unresolved)} unmatched refs",
        file=sys.stderr,
    )
    print(dict(counts), file=sys.stderr)
    if unresolved:
        print(
            "Unresolved resource examples:",
            *sorted(unresolved)[:12],
            sep="\n",
            file=sys.stderr,
        )


if __name__ == "__main__":
    main()
