#!/usr/bin/env python3
"""Check the Tauri startup JNI bridge and Android 16 KiB native alignment."""
import argparse
import struct
import zipfile


def u32(data, off):
    return struct.unpack_from("<I", data, off)[0]


def uleb(data, off):
    value = 0
    for shift in range(0, 35, 7):
        byte = data[off]
        off += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, off
    raise ValueError("invalid uleb128")


def defined_classes(data):
    if data[:4] != b"dex\n":
        raise ValueError("invalid DEX header")
    string_off = u32(data, 60)
    type_off = u32(data, 68)
    proto_off = u32(data, 76)
    method_off = u32(data, 92)
    class_count, class_off = struct.unpack_from("<II", data, 96)

    def string(idx):
        offset = u32(data, string_off + idx * 4)
        _, start = uleb(data, offset)
        return data[start:data.index(b"\0", start)].decode("utf-8", errors="replace")

    def typ(idx):
        return string(u32(data, type_off + idx * 4))

    for index in range(class_count):
        definition = struct.unpack_from("<8I", data, class_off + 32 * index)
        cls, _, superclass, _, _, _, off, _ = definition
        methods = set()
        if off:
            sizes = []
            for _ in range(4):
                size, off = uleb(data, off)
                sizes.append(size)
            for _ in range(sizes[0] + sizes[1]):
                _, off = uleb(data, off)
                _, off = uleb(data, off)
            for count in sizes[2:]:
                method = 0
                for _ in range(count):
                    delta, off = uleb(data, off)
                    method += delta
                    flags, off = uleb(data, off)
                    code, off = uleb(data, off)
                    _, proto, name = struct.unpack_from("<HHI", data, method_off + method * 8)
                    _, return_type, params = struct.unpack_from("<III", data, proto_off + proto * 12)
                    # JNI invokes public non-static getPluginManager() with zero parameters.
                    if flags & 1 and not flags & 8 and code and (not params or u32(data, params) == 0):
                        methods.add((string(name), typ(return_type)))
        yield typ(cls), (typ(superclass) if superclass != 0xFFFFFFFF else None, methods)


def verify(apk):
    classes = {}
    with zipfile.ZipFile(apk) as archive:
        for name in archive.namelist():
            if name.startswith("classes") and name.endswith(".dex") and "/" not in name:
                classes.update(defined_classes(archive.read(name)))
    current = "Lcom/paperead/desktop/MainActivity;"
    visited = set()
    while current in classes and current not in visited:
        visited.add(current)
        superclass, methods = classes[current]
        if ("getPluginManager", "Lapp/tauri/plugin/PluginManager;") in methods:
            print("JNI startup bridge exists:", current)
            return
        current = superclass
    raise ValueError("JNI startup bridge missing: MainActivity.getPluginManager()")


PAGE_SIZE = 16384
ABI64 = {"arm64-v8a", "x86_64"}


def verify_elf64(data, name):
    # Android's ELF64 ABIs are little endian. Check actual mapped segments,
    # not just the .so file's ZIP alignment or the linker flags used to build.
    if data[:6] != b"\x7fELF\x02\x01":
        raise ValueError(f"{name}: expected little-endian ELF64")
    phoff = struct.unpack_from("<Q", data, 32)[0]
    entsize, count = struct.unpack_from("<HH", data, 54)
    if entsize < 56 or count == 0 or phoff + entsize * count > len(data):
        raise ValueError(f"{name}: invalid ELF program headers")
    aligns = []
    for i in range(count):
        typ, _, off, addr, _, size, _, align = struct.unpack_from(
            "<IIQQQQQQ", data, phoff + i * entsize
        )
        if typ != 1:  # PT_LOAD
            continue
        if off + size > len(data):
            raise ValueError(f"{name}: invalid ELF load segment bounds")
        if align < PAGE_SIZE or align & (align - 1) or (addr - off) % PAGE_SIZE:
            raise ValueError(
                f"{name}: PT_LOAD is incompatible with 16 KiB pages "
                f"(alignment=0x{align:x}, offset=0x{off:x}, vaddr=0x{addr:x})"
            )
        aligns.append(align)
    if not aligns:
        raise ValueError(f"{name}: no ELF load segments")
    return aligns


def verify_native_alignment(apk):
    with zipfile.ZipFile(apk) as archive:
        libs = [
            info for info in archive.infolist()
            if info.filename.startswith("lib/") and info.filename.endswith(".so")
        ]
        if not libs:
            raise ValueError("APK has no native libraries")
        for info in libs:
            name = info.filename
            if name.split("/")[1] not in ABI64:
                continue  # 16 KiB-page compatibility concerns 64-bit Android.
            verify_elf64(archive.read(info), name)
            # An uncompressed native library is mapped directly from its APK.
            # Get the actual data start from the local ZIP header, not the
            # central-directory extra lengths (which may differ).
            if info.compress_type == zipfile.ZIP_STORED:
                archive.fp.seek(info.header_offset)
                header = archive.fp.read(30)
                if header[:4] != b"PK\x03\x04":
                    raise ValueError(f"{name}: invalid ZIP local header")
                name_len, extra_len = struct.unpack_from("<HH", header, 26)
                offset = info.header_offset + 30 + name_len + extra_len
                if offset % PAGE_SIZE:
                    raise ValueError(f"{name}: ZIP native data starts at unaligned offset 0x{offset:x}")
            print("16 KiB native alignment OK:", name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk")
    args = parser.parse_args()
    try:
        verify(args.apk)
        verify_native_alignment(args.apk)
    except (ValueError, OSError, struct.error) as error:
        parser.exit(1, f"APK JNI/native alignment audit failed: {error}\n")
