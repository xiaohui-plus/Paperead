#!/usr/bin/env python3
"""Check an Android APK still defines the JNI entrypoint Tauri resolves at launch."""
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk")
    args = parser.parse_args()
    try:
        verify(args.apk)
    except (ValueError, OSError, struct.error) as error:
        parser.exit(1, f"APK JNI audit failed: {error}\n")
