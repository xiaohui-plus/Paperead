import asyncio
import importlib.util
from pathlib import Path

import pytest


def load_script():
    path=Path(__file__).resolve().parents[1]/"scripts"/"prepare-babeldoc-assets.py"
    spec=importlib.util.spec_from_file_location("prepare_babeldoc_assets", path)
    script=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    return script


def test_bounded_asset_downloads():
    script=load_script()
    active=peak=0
    completed=[]
    async def fetch(name):
        nonlocal active,peak
        active+=1
        peak=max(peak,active)
        await asyncio.sleep(0)
        completed.append(name)
        active-=1
    asyncio.run(script.download_bounded(range(146),fetch,2))
    assert peak==2
    assert sorted(completed)==list(range(146))


def test_bounded_asset_download_failure_is_not_hidden():
    script=load_script()
    async def failing(name):
        if name==1:
            raise RuntimeError("download failed")
    with pytest.raises(RuntimeError,match="download failed"):
        asyncio.run(script.download_bounded(range(5),failing,2))
