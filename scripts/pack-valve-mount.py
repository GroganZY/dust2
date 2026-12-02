#!/usr/bin/env python3
"""Create an offline Source 2 Viewer mount from Valve-verified map resources.

This tool keeps each selected file's original contents and verifies the CRC32 in
Valve's source directory record. Only the external VPK partition layout changes.
"""

import argparse
from collections import defaultdict
from contextlib import ExitStack
from pathlib import Path, PurePosixPath
from runpy import run_path
import shutil
import struct
import zlib


index_vpk = run_path(str(Path(__file__).with_name("valve-archive-deps.py")))[
    "index_vpk"
]
PART_SIZE = 256 * 1024**2


def pack_group(name, source_dir, loose_root, output_dir, names):
    index = index_vpk(source_dir / name / "pak01_dir.vpk", include_crc=True)
    out = output_dir / name
    out.mkdir(parents=True, exist_ok=True)
    tree = defaultdict(lambda: defaultdict(list))
    total = 0
    parts = 0
    position = 0
    with ExitStack() as files:
        readers = {}
        writer = None
        for key in sorted(names):
            archive, offset, length, prefix, crc = index[key]
            loose = loose_root / name / "pak01_dir" / key
            if loose.is_file():
                data = loose.read_bytes()
            else:
                if archive not in readers:
                    readers[archive] = files.enter_context(archive.open("rb"))
                reader = readers[archive]
                reader.seek(offset)
                data = prefix + reader.read(length)
            if len(data) != len(prefix) + length or zlib.crc32(data) != crc:
                raise IOError(f"Source CRC mismatch for {name}/{key}")
            if writer is None or position + len(data) > PART_SIZE:
                if writer:
                    writer.close()
                writer = files.enter_context((out / f"pak01_{parts:03}.vpk").open("wb"))
                parts += 1
                position = 0
            resource = PurePosixPath(key)
            tree[resource.suffix[1:]][str(resource.parent)].append(
                (resource.stem, crc, parts - 1, position, len(data))
            )
            writer.write(data)
            total += len(data)
            position += len(data)
    directory = bytearray()
    cstr = lambda s: s.encode("utf8") + b"\0"
    for ext, folders in sorted(tree.items()):
        directory.extend(cstr(ext))
        for folder, rows in sorted(folders.items()):
            directory.extend(cstr(" " if folder == "." else folder))
            for stem, crc, part, offset, length in rows:
                directory.extend(cstr(stem))
                directory.extend(
                    struct.pack("<IHHIIH", crc, 0, part, offset, length, 65535)
                )
            directory.append(0)
        directory.append(0)
    directory.append(0)
    header = struct.pack("<7I", 0x55AA1234, 2, len(directory), 0, 0, 0, 0)
    complete = out / "pak01_dir.vpk"
    pending = complete.with_suffix(".partial")
    pending.write_bytes(header + directory)
    pending.replace(complete)
    print(
        f"{name}: {len(names):,} CRC-checked entries, {total:,} bytes, {parts} volume(s)",
        flush=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-game", type=Path, required=True)
    parser.add_argument("--loose-game", type=Path, required=True)
    parser.add_argument("--entries", type=Path, required=True)
    parser.add_argument("--out-game", type=Path, required=True)
    args = parser.parse_args()
    if args.source_game.resolve() == args.out_game.resolve():
        raise ValueError("Use a separate output root for the compact mount")
    references = set(args.entries.read_text().splitlines())
    map_root = args.source_game / "csgo/maps"
    originals = [
        f for f in map_root.rglob("*dust2*.vpk") if not f.name.startswith("._")
    ]
    for path in originals:
        references.difference_update(index_vpk(path))
    for game in ("csgo", "core"):
        found = index_vpk(args.source_game / game / "pak01_dir.vpk").keys() & references
        pack_group(game, args.source_game, args.loose_game, args.out_game, found)
        references.difference_update(found)
    for path in [
        *originals,
        *(args.source_game / g / "gameinfo.gi" for g in ("csgo", "core")),
    ]:
        target = args.out_game / path.relative_to(args.source_game)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, target)
    if references:
        print(
            f"{len(references)} unresolved resource-cache aliases have no standalone source VPK entry"
        )
        for ref in sorted(references):
            if not ref.startswith("_bakeresourcecache/"):
                print(f"  unmatched: {ref}")


if __name__ == "__main__":
    main()
