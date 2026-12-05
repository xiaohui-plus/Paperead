from __future__ import annotations

import hashlib
import io
import zipfile
from pathlib import Path

import pytest

from server import babeldoc_engine, babeldoc_setup


def _fake_zip() -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as bundle:
        bundle.writestr("python/python.exe", b"stub")
        bundle.writestr("run_babeldoc.py", "print('stub')\n")
    return buffer.getvalue()


def _release(
    tmp_path: Path, data: bytes, pieces: int = 2, *, with_meta: bool = True
) -> tuple[Path, dict]:
    release = tmp_path / "release"
    release.mkdir()
    names: list[str] = []
    step = max(1, len(data) // pieces)
    index = 0
    offset = 0
    while offset < len(data):
        index += 1
        name = f"babeldoc-engine-0.7.1-windows-x86_64.zip.part{index:03d}"
        (release / name).write_bytes(data[offset : offset + step])
        names.append(name)
        offset += step
    manifest = {
        "version": "0.7.1",
        "platform": "windows-x86_64",
        "asset": "babeldoc-engine-0.7.1-windows-x86_64.zip",
        "parts": names,
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    if with_meta:
        part_meta = {}
        for name in names:
            part = (release / name).read_bytes()
            part_meta[name] = {
                "size": len(part),
                "sha256": hashlib.sha256(part).hexdigest(),
            }
        manifest["part_meta"] = part_meta
    return release, manifest


def test_launcher_accepts_portable_python(tmp_path: Path) -> None:
    python = tmp_path / "python" / "python.exe"
    python.parent.mkdir()
    python.write_bytes(b"stub")
    (tmp_path / "run_babeldoc.py").write_text("print('x')\n", encoding="utf-8")

    command = babeldoc_engine.launcher(tmp_path)

    assert command is not None
    assert command[0] == str(python)
    assert command[1] == "-u"
    assert command[2].endswith("run_babeldoc.py")


def test_launcher_accepts_venv_exe(tmp_path: Path) -> None:
    exe = tmp_path / "Scripts" / "babeldoc.exe"
    exe.parent.mkdir()
    exe.write_bytes(b"stub")

    assert babeldoc_engine.launcher(tmp_path) == [str(exe)]


def test_launcher_missing_reports_absent_file(tmp_path: Path) -> None:
    (tmp_path / "python").mkdir()
    (tmp_path / "python" / "python.exe").write_bytes(b"stub")

    assert babeldoc_engine.launcher_missing(tmp_path) == ["run_babeldoc.py"]


def test_install_downloads_parts_and_extracts(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data = _fake_zip()
    release, manifest = _release(tmp_path, data)
    data_dir = tmp_path / "data"
    monkeypatch.setenv("PAPEREAD_DATA", str(data_dir))
    babeldoc_setup._STATE.update(status="idle", percent=0, error="", startedAt=0, finishedAt=0)

    target = babeldoc_setup._install(manifest, release.as_uri())

    assert babeldoc_engine.launcher(target) is not None
    assert (target / "python" / "python.exe").is_file()
    assert babeldoc_setup.status()["home"] == str(target)
    # 临时下载目录要清干净
    assert not list((data_dir / "engines" / "babeldoc").glob(".download-*"))


def test_install_accepts_legacy_manifest_without_part_meta(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """旧清单只有字符串 parts：新客户端仍要能装，不能强行要求 part_meta。"""
    release, manifest = _release(tmp_path, _fake_zip(), with_meta=False)
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))

    target = babeldoc_setup._install(manifest, release.as_uri())

    assert (target / "run_babeldoc.py").is_file()


def test_install_rejects_bad_checksum(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data = _fake_zip()
    release, manifest = _release(tmp_path, data)
    manifest["sha256"] = "0" * 64
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))

    with pytest.raises(ValueError):
        babeldoc_setup._install(manifest, release.as_uri())

    assert not babeldoc_setup.install_dir().exists()


def test_install_falls_back_to_secondary_source(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """主源只上传了清单、分卷不全时，同一份清单可跨源拼出完整压缩包。

    真实场景：Gitee 固定 latest 发行版漏传 part001/002，旧逻辑整轮必然失败。
    """
    data = _fake_zip()
    release, manifest = _release(tmp_path, data)
    backup = tmp_path / "backup"
    backup.mkdir()
    first = manifest["parts"][0]
    (release / first).rename(backup / first)
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(
        babeldoc_setup,
        "_download_bases",
        lambda primary: [primary, backup.as_uri()],
    )

    target = babeldoc_setup._install(manifest, release.as_uri())

    assert (target / "run_babeldoc.py").is_file()
    # 装到当前期望版本目录后 ready 才算真就绪
    assert babeldoc_setup.status()["ready"] is True


def test_part_checksum_rejects_same_size_corrupted_source(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """同名同大小但内容被换过（异批分卷）的源要被逐卷校验拦住并换源。

    旧逻辑只做整体 SHA：会先接受坏卷，最后只报笼统的「内容校验失败」；
    逐卷校验能在坏卷处立即换源，最终拼出正确压缩包。
    """
    data = _fake_zip()
    release, manifest = _release(tmp_path, data)
    first = manifest["parts"][0]
    backup = tmp_path / "backup"
    backup.mkdir()
    (backup / first).write_bytes((release / first).read_bytes())
    # 同大小、不同内容：模拟固定 latest 残留的异批分卷
    bad = bytearray((release / first).read_bytes())
    bad[0] ^= 0xFF
    (release / first).write_bytes(bytes(bad))
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))
    monkeypatch.setattr(
        babeldoc_setup,
        "_download_bases",
        lambda primary: [primary, backup.as_uri()],
    )

    target = babeldoc_setup._install(manifest, release.as_uri())

    assert (target / "run_babeldoc.py").is_file()


def test_missing_launcher_error_names_the_missing_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """解压完整但缺启动文件时，错误要指出缺哪个文件，便于定位磁盘/杀软问题。"""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as bundle:
        bundle.writestr("python/python.exe", b"stub")
    release, manifest = _release(tmp_path, buffer.getvalue())
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))

    with pytest.raises(ValueError, match="run_babeldoc.py"):
        babeldoc_setup._install(manifest, release.as_uri())


def test_install_clears_archive_cache_after_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """安装成功后不保留 200MB+ 的压缩包缓存。"""
    release, manifest = _release(tmp_path, _fake_zip())
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))

    babeldoc_setup._install(manifest, release.as_uri())

    assert not list(babeldoc_setup._cache_dir().glob("*.zip"))


def test_safe_names_reject_traversal() -> None:
    with pytest.raises(ValueError):
        babeldoc_setup._safe_names("parts", ["../evil.zip"])
    with pytest.raises(ValueError):
        babeldoc_setup._safe_names("parts", [])


def test_fetch_json_reports_gitee_empty_repo_message(tmp_path: Path) -> None:
    """Gitee 空仓库返回 200 + message；要报真实原因，而不是「清单版本号非法」。"""
    payload = tmp_path / "empty.json"
    payload.write_text(
        '{"message":"空仓库不允许进行的操作","status":200}', encoding="utf-8"
    )

    with pytest.raises(ValueError, match="空仓库"):
        babeldoc_setup._fetch_json(payload.as_uri())


def test_auto_download_is_skipped_in_mock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PAPEREAD_MOCK", "1")
    babeldoc_setup._STATE.update(status="idle")

    babeldoc_setup.start_if_missing()

    assert babeldoc_setup._STATE["status"] == "idle"


def test_install_manifest_version_mismatch_still_lands_on_expected_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """清单版本与 ENGINE_VERSION 漂移时，仍装到期望目录。

    旧逻辑按清单版本命名目录、就绪判断却只认 ENGINE_VERSION，导致下载完成后
    ``ready`` 永远为 False，每次启动重复下载同一份引擎，用户看到「装好了却
    始终没完成依赖」。
    """
    data = _fake_zip()
    release, manifest = _release(tmp_path, data)
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))
    monkeypatch.delenv("PAPEREAD_BABELDOC_HOME", raising=False)
    manifest["version"] = "0.7.2"
    babeldoc_setup._STATE.update(status="idle", percent=0, error="", startedAt=0, finishedAt=0)

    target = babeldoc_setup._install(manifest, release.as_uri())

    assert target == babeldoc_setup.install_dir()
    state = babeldoc_setup.status()
    assert state["installedVersion"] == babeldoc_setup.ENGINE_VERSION
    assert state["ready"] is True


def test_ready_accepts_older_installed_engine(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """旧版本目录可用时不再重复下载；只提示可升级。"""
    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))
    monkeypatch.delenv("PAPEREAD_BABELDOC_HOME", raising=False)
    old = babeldoc_setup.babeldoc_engine.engine_root() / "0.7.0"
    (old / "python").mkdir(parents=True)
    (old / "python" / "python.exe").write_bytes(b"stub")
    (old / "run_babeldoc.py").write_text("print('x')\n", encoding="utf-8")

    state = babeldoc_setup.status()

    assert state["installed"] is True
    assert state["ready"] is True
    assert state["installedVersion"] == "0.7.0"
    assert state["upgradeAvailable"] is True


def test_status_recovers_dead_running_thread(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """线程已退出但状态还停在 running 时，界面不能永远转圈。"""
    import threading

    monkeypatch.setenv("PAPEREAD_DATA", str(tmp_path / "data"))
    done = threading.Thread(target=lambda: None)
    done.start()
    done.join()
    babeldoc_setup._THREAD = done
    babeldoc_setup._STATE.update(status="running", phase="download", percent=42)
    try:
        state = babeldoc_setup.status()
    finally:
        babeldoc_setup._THREAD = None
        babeldoc_setup._STATE.update(status="idle", phase="", percent=0, error="")

    assert state["status"] == "error"
    assert state["threadAlive"] is False
    assert "线程" in state["error"]