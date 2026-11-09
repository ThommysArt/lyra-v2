#!/usr/bin/env python3
"""Check native ELF segments and APK zip alignment for Android 16 KB pages."""
import hashlib
import json
from pathlib import Path
import struct
import sys
import zipfile

apk = Path(sys.argv[1])
report = {"apk": str(apk.resolve()), "sha256": hashlib.file_digest(apk.open("rb"), "sha256").hexdigest(), "libraries": []}
with apk.open("rb") as raw, zipfile.ZipFile(apk) as package:
    for entry in package.infolist():
        if not entry.filename.startswith("lib/") or not entry.filename.endswith(".so"):
            continue
        elf = package.read(entry)
        if elf[:6] != b"\x7fELF\x02\x01":
            raise ValueError(f"Expected a little-endian 64-bit ELF: {entry.filename}")
        phoff = struct.unpack_from("<Q", elf, 32)[0]
        phsize, phnum = struct.unpack_from("<HH", elf, 54)
        alignments = []
        for i in range(phnum):
            offset = phoff + i * phsize
            if struct.unpack_from("<I", elf, offset)[0] == 1:
                alignments.append(struct.unpack_from("<Q", elf, offset + 48)[0])
        if not alignments or min(alignments) < 16384:
            raise ValueError(f"ELF is not 16 KB aligned: {entry.filename}: {alignments}")
        raw.seek(entry.header_offset + 26)
        name_length, extra_length = struct.unpack("<HH", raw.read(4))
        data_offset = entry.header_offset + 30 + name_length + extra_length
        if entry.compress_type == zipfile.ZIP_STORED and data_offset % 16384:
            raise ValueError(f"Uncompressed library is not zip-aligned: {entry.filename}")
        report["libraries"].append({"name": entry.filename, "elfAlignment": min(alignments), "compressed": entry.compress_type != zipfile.ZIP_STORED})
if not report["libraries"]:
    raise ValueError("APK has no native libraries")
report["passed"] = True
Path("artifacts").mkdir(exist_ok=True)
Path("artifacts/android-apk-validation.json").write_text(json.dumps(report, indent=2))
print(json.dumps({"passed": True, "libraries": len(report["libraries"]), "sha256": report["sha256"]}))
