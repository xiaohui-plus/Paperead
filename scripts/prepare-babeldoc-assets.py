"""Build a verified BabelDOC 0.7.1 offline asset archive without connection bursts.

Only used on the build worker. The pinned upstream CLI submits all 146 CMap
downloads concurrently; constrained proxies may return 503 or pool timeouts.
Retain upstream per-file hashes, retry logic and zip creation, but bound its
asset fetching. Never run at application startup.
"""
from __future__ import annotations

import argparse
import asyncio
from importlib.metadata import version
from itertools import islice
from pathlib import Path


async def download_bounded(items, fetch, parallelism: int = 2):
    if not 1 <= parallelism <= 4:
        raise ValueError("parallelism must be in 1..4")
    names = iter(items)
    while batch := list(islice(names, parallelism)):
        await asyncio.gather(*(fetch(name) for name in batch))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--parallelism", type=int, choices=(1, 2, 3, 4), default=2)
    args = parser.parse_args()
    if version("babeldoc") != "0.7.1":
        raise RuntimeError("Asset preparation is tested against pinned BabelDOC 0.7.1 only.")
    from babeldoc.assets import assets

    async def fonts(client=None):
        await download_bounded(
            assets.EMBEDDING_FONT_METADATA,
            lambda name: assets.get_font_and_metadata_async(name, client),
            args.parallelism,
        )

    async def cmaps(client=None):
        await download_bounded(
            assets.CMAP_METADATA,
            lambda name: assets.get_cmap_file_path_async(name, client),
            args.parallelism,
        )

    assets.download_all_fonts_async = fonts
    assets.download_all_cmaps_async = cmaps
    assets.generate_offline_assets_package(args.output)


if __name__ == "__main__":
    main()
