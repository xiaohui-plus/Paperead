import struct
import zipfile

import pytest

from scripts.verify_android_jni import verify_elf64, verify_native_alignment


def elf64(align, address=0):
    data = bytearray(192)
    data[:6] = b"\x7fELF\x02\x01"
    struct.pack_into("<Q", data, 32, 64)
    struct.pack_into("<HH", data, 54, 56, 1)
    struct.pack_into("<IIQQQQQQ", data, 64, 1, 5, 0, address, 0, 192, 192, align)
    return bytes(data)


def write_apk(path, data, aligned=True):
    info = zipfile.ZipInfo("lib/arm64-v8a/libtest.so")
    if aligned:
        pad = (-(30 + len(info.filename))) % 16384
        if pad < 4:
            pad += 16384
        info.extra = struct.pack("<HH", 0xCAFE, pad - 4) + bytes(pad - 4)
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(info, data)


def test_16k_native_alignment(tmp_path):
    apk = tmp_path / "aligned.apk"
    write_apk(apk, elf64(16384))
    verify_native_alignment(apk)


def test_4k_elf_not_hidden_by_16k_zip(tmp_path):
    apk = tmp_path / "aligned-zip-4k-elf.apk"
    write_apk(apk, elf64(4096))
    with pytest.raises(ValueError, match="PT_LOAD"):
        verify_native_alignment(apk)


def test_unaligned_zip_not_hidden_by_16k_elf(tmp_path):
    apk = tmp_path / "unaligned-zip.apk"
    write_apk(apk, elf64(16384), aligned=False)
    with pytest.raises(ValueError, match="ZIP native data"):
        verify_native_alignment(apk)


def test_misaligned_elf_virtual_address():
    with pytest.raises(ValueError, match="PT_LOAD"):
        verify_elf64(elf64(16384, 4096), "bad.so")
