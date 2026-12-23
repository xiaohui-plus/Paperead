from __future__ import annotations

import json

from server import agent_launcher as launcher


def _payload(path, version="0.1.0-rc.6", complete=True):
    path.mkdir(parents=True, exist_ok=True)
    (path / "package.json").write_text(json.dumps({
        "name": "paperead-agent",
        "dependencies": {"@deepseek-ai/dsh": version},
    }), encoding="utf-8")
    for file in ("src/bin.mjs", "bundle/cordis.patch.yml"):
        target = path / file
        target.parent.mkdir(parents=True, exist_ok=True)
        target.touch()
    if complete:
        for file in ("node_modules/@deepseek-ai/dsh-app-boot/package.json",
                     "node_modules/@deepseek-ai/dsh-base/cordis.patch.yml"):
            target = path / file
            target.parent.mkdir(parents=True, exist_ok=True)
            target.touch()


def test_reuse_matching_installed_agent_when_source_deps_missing(monkeypatch, tmp_path):
    source = tmp_path / "repo" / "agent"
    packed = tmp_path / "installed" / "resources" / "agent"
    _payload(source, complete=False)
    _payload(packed)
    monkeypatch.delenv("PAPEREAD_AGENT_DIR", raising=False)
    monkeypatch.setattr(launcher, "bundle_root", lambda: source.parent)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(launcher, "_installed_agent_candidates", lambda: [packed])
    assert launcher._find_agent_dir() == packed.resolve()


def test_source_priority_and_incompatible_payload(monkeypatch, tmp_path):
    source = tmp_path / "repo" / "agent"
    packed = tmp_path / "installed" / "agent"
    _payload(source, complete=False)
    _payload(packed, version="0.0.1")
    monkeypatch.delenv("PAPEREAD_AGENT_DIR", raising=False)
    monkeypatch.setattr(launcher, "bundle_root", lambda: source.parent)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(launcher, "_installed_agent_candidates", lambda: [packed])
    assert launcher._find_agent_dir() is None
    _payload(source)
    assert launcher._find_agent_dir() == source.resolve()


def test_explicit_complete_override_wins(monkeypatch, tmp_path):
    source = tmp_path / "repo" / "agent"
    override = tmp_path / "override"
    _payload(source)
    _payload(override)
    monkeypatch.setenv("PAPEREAD_AGENT_DIR", str(override))
    monkeypatch.setattr(launcher, "bundle_root", lambda: source.parent)
    monkeypatch.setattr(launcher, "_installed_agent_candidates", lambda: [])
    assert launcher._find_agent_dir() == override.resolve()
