"""研究项目存储：项目、项目文件树、会话索引。

会话正文不在这里：DSH 日志才是真源，本表只存标题、状态与时间。
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import sqlite3
import shutil
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from server.research.db import connect, init_db
from server.research.files import (
    files_root,
    remove_file_in,
    resolve_in_root,
    safe_name,
)

# 区分“未传 parent_id”与“移动到根目录（None）”。
_UNSET = object()

PROJECT_KINDS = {"research", "review"}
ITEM_KINDS = {"paper", "file", "folder", "note"}
MAX_NAME = 80
MAX_TITLE = 180


def _now() -> int:
    return int(time.time())


def _clean(value: str | None, limit: int, fallback: str) -> str:
    text = (value or "").strip()
    return (text or fallback)[:limit]


def normalize_root(value: str | None) -> str:
    """校验并规范化用户选择的工作文件夹；空字符串表示用默认文件夹。"""
    raw = (value or "").strip()
    if not raw:
        return ""
    path = Path(raw).expanduser()
    try:
        path = path.resolve(strict=True)
    except OSError as error:
        raise ValueError(f"工作文件夹不存在：{raw}") from error
    if not path.is_dir():
        raise ValueError("工作文件夹不是目录")
    if path.parent == path:
        raise ValueError("不能把磁盘根目录作为项目工作文件夹")
    return str(path)


class ResearchStore:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.db_path = self.root / "research.db"
        self.projects_dir = self.root / "projects"
        self.projects_dir.mkdir(parents=True, exist_ok=True)
        init_db(self.db_path)

    # ── 连接 ────────────────────────────────────────────

    @contextmanager
    def _db(self) -> Iterator[Any]:
        conn = connect(self.db_path)
        try:
            yield conn
            conn.commit()
        finally:
            conn.close()

    # ── 项目 ────────────────────────────────────────────

    def create_project(
        self,
        kind: str,
        name: str | None = None,
        description: str = "",
        root_path: str | None = None,
    ) -> dict[str, Any]:
        kind = (kind or "research").strip()
        if kind not in PROJECT_KINDS:
            raise ValueError("invalid project kind")
        project_id = f"p_{uuid.uuid4().hex[:12]}"
        display = _clean(name, MAX_NAME, "新项目")
        external = normalize_root(root_path)
        workspace = self.projects_dir / project_id
        (workspace / "files").mkdir(parents=True, exist_ok=True)
        (workspace / "artifacts").mkdir(parents=True, exist_ok=True)
        now = _now()
        (workspace / "project.json").write_text(
            json.dumps(
                {
                    "id": project_id,
                    "kind": kind,
                    "name": display,
                    "root_path": external,
                    "created_at": now,
                },
                ensure_ascii=False,
                indent=1,
            ),
            encoding="utf-8",
        )
        with self._db() as conn:
            conn.execute(
                """
                INSERT INTO projects
                  (id, kind, name, description, workspace, root_path,
                   created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    project_id,
                    kind,
                    display,
                    description or "",
                    str(workspace),
                    external,
                    now,
                    now,
                ),
            )
        row = self.get_project(project_id)
        assert row is not None
        return row

    def list_projects(
        self, kind: str | None = None, include_archived: bool = False
    ) -> list[dict[str, Any]]:
        if kind is not None and kind not in PROJECT_KINDS:
            raise ValueError("invalid project kind")
        with self._db() as conn:
            rows = conn.execute(
                """
                SELECT p.*,
                  (SELECT COUNT(*) FROM sessions s WHERE s.project_id = p.id)
                    AS session_count,
                  (SELECT COUNT(*) FROM sessions s
                    WHERE s.project_id = p.id AND s.status = 'running')
                    AS running_count
                FROM projects p
                WHERE (? IS NULL OR p.kind = ?)
                  AND (? = 1 OR p.archived = 0)
                ORDER BY p.updated_at DESC, p.created_at DESC
                LIMIT ?
                """,
                (kind, kind, 1 if include_archived else 0, 200 if kind is None else 100),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_project(self, project_id: str) -> dict[str, Any] | None:
        with self._db() as conn:
            row = conn.execute(
                """
                SELECT p.*,
                  (SELECT COUNT(*) FROM sessions s WHERE s.project_id = p.id)
                    AS session_count,
                  (SELECT COUNT(*) FROM sessions s
                    WHERE s.project_id = p.id AND s.status = 'running')
                    AS running_count
                FROM projects p
                WHERE p.id = ?
                """,
                (project_id,),
            ).fetchone()
        return dict(row) if row else None

    def update_project(self, project_id: str, **patch: Any) -> dict[str, Any] | None:
        fields: list[str] = []
        values: list[Any] = []
        if "name" in patch:
            fields.append("name = ?")
            values.append(_clean(patch.get("name"), MAX_NAME, "新项目"))
        if "description" in patch:
            fields.append("description = ?")
            values.append(str(patch.get("description") or ""))
        if "research_question" in patch:
            fields.append("research_question = ?")
            values.append(str(patch.get("research_question") or ""))
        if "instructions" in patch:
            fields.append("instructions = ?")
            values.append(str(patch.get("instructions") or ""))
        if "archived" in patch:
            fields.append("archived = ?")
            values.append(1 if patch.get("archived") else 0)
        if "root_path" in patch:
            fields.append("root_path = ?")
            values.append(normalize_root(patch.get("root_path")))
        if not fields:
            return self.get_project(project_id)
        fields.append("updated_at = ?")
        values.append(_now())
        with self._db() as conn:
            cursor = conn.execute(
                f"UPDATE projects SET {', '.join(fields)} WHERE id = ?",
                (*values, project_id),
            )
            if cursor.rowcount == 0:
                return None
        return self.get_project(project_id)

    def touch_project(self, project_id: str) -> None:
        with self._db() as conn:
            conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                (_now(), project_id),
            )

    def delete_project(self, project_id: str) -> bool:
        """永久删除项目：数据库记录、会话事件、产物和整个工作目录。

        项目里的论文如果仍被文献库其他条目引用，不在这里删；
        只删除 ``project_id`` 属于本项目的那些文献库条目（由调用方处理）。
        """
        project = self.get_project(project_id)
        if project is None:
            return False
        workspace = Path(project["workspace"])
        with self._db() as conn:
            conn.execute(
                """
                DELETE FROM session_sources
                WHERE session_id IN (
                  SELECT id FROM sessions WHERE project_id = ?
                )
                """,
                (project_id,),
            )
            conn.execute("DELETE FROM artifacts WHERE project_id = ?", (project_id,))
            # project_items / sessions / session_events 由外键级联删除
            conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        shutil.rmtree(workspace, ignore_errors=True)
        return True

    def workspace(self, project_id: str) -> Path:
        project = self.get_project(project_id)
        if project is None:
            raise LookupError("project not found")
        return Path(project["workspace"])

    def workspace_root(self, project_id: str) -> Path:
        """项目实际的文件根：用户选择的本地文件夹，未选择时是 workspace/files。"""
        project = self.get_project(project_id)
        if project is None:
            raise LookupError("project not found")
        raw = str(project.get("root_path") or "").strip()
        if raw:
            path = Path(raw)
            if path.is_dir():
                return path.resolve()
        return files_root(Path(project["workspace"]))

    def artifacts_root(self, project_id: str) -> Path:
        """研究产物目录：选了工作区就写进 <工作区>/artifacts，否则留在内部项目目录。"""
        project = self.get_project(project_id)
        if project is None:
            raise LookupError("project not found")
        raw = str(project.get("root_path") or "").strip()
        if raw:
            path = Path(raw)
            if path.is_dir():
                return path.resolve() / "artifacts"
        # workspace 可能以相对路径入库（取决于启动目录），复制路径必须是绝对路径。
        return (Path(project["workspace"]) / "artifacts").resolve()

    def legacy_artifacts_root(self, project_id: str) -> Path:
        """旧版产物目录（内部项目目录），只用于读取兼容。"""
        project = self.get_project(project_id)
        if project is None:
            raise LookupError("project not found")
        return (Path(project["workspace"]) / "artifacts").resolve()

    # ── 项目文件树 ──────────────────────────────────────

    def list_items(self, project_id: str) -> list[dict[str, Any]]:
        with self._db() as conn:
            rows = conn.execute(
                """
                SELECT * FROM project_items
                WHERE project_id = ?
                ORDER BY CASE kind WHEN 'folder' THEN 0 ELSE 1 END,
                         title COLLATE NOCASE
                """,
                (project_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_item(self, item_id: str) -> dict[str, Any] | None:
        with self._db() as conn:
            row = conn.execute(
                "SELECT * FROM project_items WHERE id = ?", (item_id,)
            ).fetchone()
        return dict(row) if row else None

    def add_item(
        self,
        project_id: str,
        kind: str,
        title: str,
        *,
        parent_id: str | None = None,
        path: str | None = None,
        ref_id: str | None = None,
        mime: str = "",
        size: int = 0,
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if kind not in ITEM_KINDS:
            raise ValueError("invalid item kind")
        if self.get_project(project_id) is None:
            raise LookupError("project not found")
        parent_path = ""
        with self._db() as conn:
            if parent_id:
                parent = conn.execute(
                    "SELECT * FROM project_items WHERE id = ? AND project_id = ?",
                    (parent_id, project_id),
                ).fetchone()
                if parent is None:
                    raise LookupError("parent folder not found")
                if parent["kind"] != "folder":
                    raise ValueError("parent is not a folder")
                parent_path = str(parent["path"] or "")
            display = _clean(title, MAX_TITLE, "未命名")
            item_path = (path or "").strip().lstrip("/")
            if not item_path:
                # 文件夹名会直接变成磁盘目录名，必须先清理非法字符。
                display = _clean(safe_name(title, "未命名"), MAX_TITLE, "未命名")
                item_path = f"{parent_path}/{display}" if parent_path else display
            item_id = f"i_{uuid.uuid4().hex[:12]}"
            conn.execute(
                """
                INSERT INTO project_items
                  (id, project_id, parent_id, kind, ref_id, path, title,
                   mime, size, meta, added_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    item_id,
                    project_id,
                    parent_id,
                    kind,
                    ref_id,
                    item_path,
                    display,
                    mime or "",
                    int(size or 0),
                    json.dumps(meta or {}, ensure_ascii=False),
                    _now(),
                ),
            )
            conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                (_now(), project_id),
            )
        row = self.get_item(item_id)
        assert row is not None
        return row

    def create_folder(
        self, project_id: str, name: str, parent_id: str | None = None
    ) -> dict[str, Any]:
        return self.add_item(
            project_id, "folder", name, parent_id=parent_id
        )

    def add_file(
        self,
        project_id: str,
        title: str,
        relative_path: str,
        *,
        parent_id: str | None = None,
        mime: str = "",
        size: int = 0,
        kind: str = "file",
    ) -> dict[str, Any]:
        return self.add_item(
            project_id,
            kind,
            title,
            parent_id=parent_id,
            path=relative_path,
            mime=mime,
            size=size,
        )

    def item_path(self, project_id: str, item: dict[str, Any]) -> Path:
        relative = str(item.get("path") or "")
        return resolve_in_root(self.workspace_root(project_id), relative)

    def remove_item(self, item_id: str) -> bool:
        item = self.get_item(item_id)
        if item is None:
            return False
        project_id = str(item["project_id"])
        with self._db() as conn:
            rows = conn.execute(
                """
                WITH RECURSIVE sub(id) AS (
                  SELECT id FROM project_items WHERE id = ?
                  UNION ALL
                  SELECT i.id FROM project_items i
                    JOIN sub ON i.parent_id = sub.id
                )
                SELECT i.kind, i.path FROM project_items i
                  JOIN sub ON i.id = sub.id
                """,
                (item_id,),
            ).fetchall()
            paths = [
                str(row["path"] or "")
                for row in rows
                if row["kind"] in ("file", "paper") and row["path"]
            ]
            folder_paths = [
                str(row["path"] or "")
                for row in rows
                if row["kind"] == "folder" and row["path"]
            ]
            conn.execute("DELETE FROM project_items WHERE id = ?", (item_id,))
            conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                (_now(), project_id),
            )
        root = self.workspace_root(project_id)
        for relative in paths:
            remove_file_in(root, relative)
        # 目录自下而上删除，避免留下空文件夹。
        for relative in sorted(
            folder_paths, key=lambda value: value.count("/"), reverse=True
        ):
            try:
                target = resolve_in_root(root, relative)
            except ValueError:
                continue
            shutil.rmtree(target, ignore_errors=True)
        return True

    def _descendants(self, conn: Any, item_id: str) -> list[dict[str, Any]]:
        rows = conn.execute(
            """
            WITH RECURSIVE sub(id) AS (
              SELECT id FROM project_items WHERE id = ?
              UNION ALL
              SELECT i.id FROM project_items i JOIN sub ON i.parent_id = sub.id
            )
            SELECT i.* FROM project_items i JOIN sub ON i.id = sub.id
            WHERE i.id <> ?
            """,
            (item_id, item_id),
        ).fetchall()
        return [dict(row) for row in rows]

    def _is_inside(self, item_id: str | None, ancestor_id: str) -> bool:
        """item 是否是 ancestor 的子孙（用于阻止把文件夹拖进自己）。"""
        current = item_id
        seen: set[str] = set()
        while current:
            if current == ancestor_id:
                return True
            if current in seen:
                return False
            seen.add(current)
            row = self.get_item(current)
            current = row.get("parent_id") if row else None
        return False

    def _move_on_disk(
        self, project_id: str, old_relative: str, new_relative: str
    ) -> None:
        if not old_relative or old_relative == new_relative:
            return
        workspace = self.workspace_root(project_id)
        old_path = resolve_in_root(workspace, old_relative)
        new_path = resolve_in_root(workspace, new_relative)
        if not old_path.exists():
            # paper/note 等只在库里有记录时无需动盘。
            return
        # Windows 大小写不敏感：仅改大小写时路径存在指向同一个文件，应放行。
        if new_path.exists() and os.path.normcase(str(old_path)) != os.path.normcase(
            str(new_path)
        ):
            raise ValueError("目标位置已存在同名文件或文件夹")
        new_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(old_path), str(new_path))

    def update_item(
        self,
        project_id: str,
        item_id: str,
        *,
        name: str | None = None,
        parent_id: str | None | object = _UNSET,
    ) -> list[dict[str, Any]]:
        """重命名或移动文件项；返回该项目最新的完整文件列表。"""
        item = self.get_item(item_id)
        if item is None or item["project_id"] != project_id:
            raise LookupError("item not found")

        old_path = str(item.get("path") or "")
        parent_changed = parent_id is not _UNSET
        target_parent = (
            parent_id if parent_changed else item.get("parent_id")
        )
        if target_parent == item_id:
            raise ValueError("不能把文件夹移动到自身")
        if parent_changed and target_parent and self._is_inside(str(target_parent), item_id):
            raise ValueError("不能把文件夹移动到自己的子目录")

        if name is not None:
            title = _clean(
                safe_name(name, "未命名"), MAX_TITLE, item["title"]
            )
        else:
            title = str(item["title"])

        # 文件项的标题可能不含扩展名（如笔记记录），改名/移动时沿用原后缀，
        # 避免磁盘上出现没有扩展名的文件导致预览识别不出类型。
        file_name = title
        if item["kind"] != "folder" and not Path(title).suffix:
            suffix = Path(old_path).suffix
            if suffix:
                file_name = f"{title}{suffix}"

        if parent_changed:
            if target_parent:
                parent = self.get_item(str(target_parent))
                if parent is None or parent["project_id"] != project_id:
                    raise LookupError("parent folder not found")
                if parent["kind"] != "folder":
                    raise ValueError("parent is not a folder")
                parent_path = str(parent["path"] or "")
            else:
                parent_path = ""
        else:
            parent_path = old_path.rsplit("/", 1)[0] if "/" in old_path else ""

        new_path = f"{parent_path}/{file_name}" if parent_path else file_name

        self._move_on_disk(project_id, old_path, new_path)

        with self._db() as conn:
            conn.execute(
                "UPDATE project_items SET parent_id = ?, title = ?, path = ? WHERE id = ?",
                (target_parent, title, new_path, item_id),
            )
            if (
                item["kind"] == "folder"
                and old_path
                and old_path != new_path
            ):
                old_prefix = old_path.rstrip("/") + "/"
                new_prefix = new_path.rstrip("/") + "/"
                for child in self._descendants(conn, item_id):
                    child_path = str(child.get("path") or "")
                    if child_path.startswith(old_prefix):
                        conn.execute(
                            "UPDATE project_items SET path = ? WHERE id = ?",
                            (new_prefix + child_path[len(old_prefix):], child["id"]),
                        )
            conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                (_now(), project_id),
            )
        return self.list_items(project_id)

    def set_item_size(self, project_id: str, item_id: str, size: int) -> None:
        """文件被就地改写后，同步列表里显示的大小。"""
        with self._db() as conn:
            conn.execute(
                """
                UPDATE project_items SET size = ?
                WHERE id = ? AND project_id = ?
                """,
                (int(size), item_id, project_id),
            )

    def _unique_title(
        self,
        conn: Any,
        project_id: str,
        parent_id: str | None,
        title: str,
        workspace: Path | None = None,
        parent_path: str = "",
    ) -> str:
        rows = conn.execute(
            """
            SELECT title FROM project_items
            WHERE project_id = ? AND IFNULL(parent_id, '') = IFNULL(?, '')
            """,
            (project_id, parent_id),
        ).fetchall()
        existing = {str(row["title"]) for row in rows}
        base = (
            resolve_in_root(workspace, parent_path)
            if workspace is not None and parent_path
            else Path(workspace).resolve() if workspace is not None else None
        )

        def available(candidate: str) -> bool:
            # 数据库与磁盘都要没占用，避免复制时覆盖残留文件。
            if candidate in existing:
                return False
            return not (base is not None and (base / candidate).exists())

        if available(title):
            return title
        path = Path(title)
        stem, suffix = path.stem, path.suffix
        for index in range(1, 1000):
            candidate = f"{stem}-{index}{suffix}"
            if available(candidate):
                return candidate
        return f"{stem}-{uuid.uuid4().hex[:6]}{suffix}"

    def copy_item(
        self,
        project_id: str,
        item_id: str,
        parent_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """复制文件或文件夹（递归），返回项目最新文件列表。"""
        item = self.get_item(item_id)
        if item is None or item["project_id"] != project_id:
            raise LookupError("item not found")
        if parent_id and (
            parent_id == item_id or self._is_inside(parent_id, item_id)
        ):
            raise ValueError("不能把文件夹复制到自己的子目录")
        parent_path = ""
        if parent_id:
            parent = self.get_item(parent_id)
            if parent is None or parent["project_id"] != project_id:
                raise LookupError("parent folder not found")
            if parent["kind"] != "folder":
                raise ValueError("parent is not a folder")
            parent_path = str(parent["path"] or "")

        workspace = self.workspace_root(project_id)
        # 标题可能不含扩展名（如笔记记录），复制时补上原文件后缀，
        # 否则新文件的路径会丢掉扩展名，预览时无法识别类型。
        copy_title = str(item["title"])
        if item["kind"] != "folder" and not Path(copy_title).suffix:
            suffix = Path(str(item.get("path") or "")).suffix
            if suffix:
                copy_title = f"{copy_title}{suffix}"
        with self._db() as conn:
            title = self._unique_title(
                conn,
                project_id,
                parent_id,
                copy_title,
                workspace=workspace,
                parent_path=parent_path,
            )
            children = [
                dict(row)
                for row in conn.execute(
                    "SELECT * FROM project_items WHERE parent_id = ?", (item_id,)
                ).fetchall()
            ]

        new_item = self.add_item(
            project_id,
            str(item["kind"]),
            title,
            parent_id=parent_id,
            ref_id=item.get("ref_id"),
            mime=str(item.get("mime") or ""),
            size=int(item.get("size") or 0),
            meta=json.loads(item.get("meta") or "{}"),
        )
        old_path = str(item.get("path") or "")
        new_path = str(new_item.get("path") or "")
        if item["kind"] == "folder":
            resolve_in_root(workspace, new_path).mkdir(parents=True, exist_ok=True)
        elif old_path and new_path:
            source = resolve_in_root(workspace, old_path)
            if source.is_file():
                target = resolve_in_root(workspace, new_path)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target)

        # 子项按 parent 关系逐个复制（磁盘文件随子项一起复制）。
        for child in children:
            self.copy_item(project_id, str(child["id"]), str(new_item["id"]))
        return self.list_items(project_id)

    # ── 会话索引 ────────────────────────────────────────

    def create_session(
        self,
        project_id: str,
        title: str | None = None,
        model: str = "deepseek-v4-flash",
        *, session_id: str | None = None,
    ) -> dict[str, Any]:
        project = self.get_project(project_id)
        if project is None:
            raise LookupError("project not found")
        if project.get("archived"):
            raise PermissionError("project archived")
        session_id = session_id or f"s_{uuid.uuid4().hex[:12]}"
        now = _now()
        with self._db() as conn:
            conn.execute(
                """
                INSERT INTO sessions
                  (id, project_id, title, model, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, 'idle', ?, ?)
                """,
                (
                    session_id,
                    project_id,
                    _clean(title, MAX_NAME, "新会话"),
                    model or "deepseek-v4-flash",
                    now,
                    now,
                ),
            )
            conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                (now, project_id),
            )
        row = self.get_session(session_id)
        assert row is not None
        return row

    def register_native_session(self, session_id: str, cwd: str, source: str) -> dict[str, Any]:
        """Map a native root Session to the exact, already-authorized project.
        Resumes must never recreate deleted sessions or guess a duplicate root.
        """
        if not re.fullmatch(r"(?:[a-f0-9]{32}|s_[a-f0-9]{12}|(?:session-)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})", session_id):
            raise ValueError("invalid session id")
        root = Path(cwd)
        if not root.is_absolute() or not root.is_dir():
            raise ValueError("invalid workspace")
        root = root.resolve(strict=True)

        def verify(row: dict[str, Any]) -> dict[str, Any]:
            project = self.get_project(row["project_id"])
            if not project or project.get("archived") or self.workspace_root(project["id"]).resolve() != root:
                raise PermissionError("session workspace mismatch")
            return row

        existing = self.get_session(session_id)
        if existing:
            return verify(existing)
        if source != "startup":
            raise LookupError("session not found")
        matches = []
        for project in self.list_projects():
            try:
                if self.workspace_root(project["id"]).resolve() == root:
                    matches.append(project["id"])
            except (OSError, LookupError):
                continue
        if len(matches) != 1:
            raise PermissionError("workspace must match exactly one active Paperead project")
        try:
            return self.create_session(matches[0], session_id=session_id)
        except sqlite3.IntegrityError:
            existing = self.get_session(session_id)
            if existing:
                return verify(existing)
            raise

    def list_sessions(self, project_id: str) -> list[dict[str, Any]]:
        with self._db() as conn:
            rows = conn.execute(
                """
                SELECT * FROM sessions
                WHERE project_id = ?
                ORDER BY updated_at DESC, created_at DESC
                """,
                (project_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_session(self, session_id: str) -> dict[str, Any] | None:
        with self._db() as conn:
            row = conn.execute(
                "SELECT * FROM sessions WHERE id = ?", (session_id,)
            ).fetchone()
        return dict(row) if row else None

    def update_session(self, session_id: str, **patch: Any) -> dict[str, Any] | None:
        fields: list[str] = []
        values: list[Any] = []
        if "title" in patch:
            fields.append("title = ?")
            values.append(_clean(patch.get("title"), MAX_NAME, "新会话"))
        if "status" in patch:
            fields.append("status = ?")
            values.append(str(patch.get("status") or "idle"))
        if "last_turn_at" in patch:
            fields.append("last_turn_at = ?")
            values.append(patch.get("last_turn_at"))
        if not fields:
            return self.get_session(session_id)
        fields.append("updated_at = ?")
        values.append(_now())
        with self._db() as conn:
            cursor = conn.execute(
                f"UPDATE sessions SET {', '.join(fields)} WHERE id = ?",
                (*values, session_id),
            )
            if cursor.rowcount == 0:
                return None
            row = conn.execute(
                "SELECT project_id FROM sessions WHERE id = ?", (session_id,)
            ).fetchone()
            if row:
                conn.execute(
                    "UPDATE projects SET updated_at = ? WHERE id = ?",
                    (_now(), row["project_id"]),
                )
        return self.get_session(session_id)

    def delete_session(self, session_id: str) -> bool:
        """删除会话及其事件；产物索引保留，只解除会话关联。"""
        with self._db() as conn:
            row = conn.execute(
                "SELECT project_id FROM sessions WHERE id = ?", (session_id,)
            ).fetchone()
            if row is None:
                return False
            conn.execute(
                "DELETE FROM session_sources WHERE session_id = ?", (session_id,)
            )
            conn.execute(
                "UPDATE artifacts SET session_id = NULL WHERE session_id = ?",
                (session_id,),
            )
            conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
            conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                (_now(), row["project_id"]),
            )
        return True

    # ── 产物索引 ────────────────────────────────────────

    def add_artifact(
        self,
        project_id: str,
        title: str,
        kind: str,
        path: str,
        *,
        session_id: str | None = None,
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if self.get_project(project_id) is None:
            raise LookupError("project not found")
        artifact_id = f"a_{uuid.uuid4().hex[:12]}"
        with self._db() as conn:
            conn.execute(
                """
                INSERT INTO artifacts
                  (id, project_id, session_id, path, kind, title, version,
                   created_at, meta)
                VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
                """,
                (
                    artifact_id,
                    project_id,
                    session_id,
                    path,
                    _clean(kind, 40, "note"),
                    _clean(title, MAX_TITLE, "未命名产物"),
                    _now(),
                    json.dumps(meta or {}, ensure_ascii=False),
                ),
            )
            conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                (_now(), project_id),
            )
        row = self.get_artifact(artifact_id)
        assert row is not None
        return row

    def revise_artifact(
        self,
        artifact_id: str,
        *,
        path: str,
        session_id: str | None,
        kind: str | None = None,
    ) -> dict[str, Any] | None:
        """同名产物再次保存时复用同一条记录，版本号 +1，而不是新增一条。"""
        with self._db() as conn:
            conn.execute(
                """
                UPDATE artifacts
                SET path = ?, session_id = ?, kind = COALESCE(?, kind),
                    version = version + 1, created_at = ?
                WHERE id = ?
                """,
                (path, session_id, kind, _now(), artifact_id),
            )
            conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = "
                "(SELECT project_id FROM artifacts WHERE id = ?)",
                (_now(), artifact_id),
            )
        return self.get_artifact(artifact_id)

    def list_artifacts(
        self, project_id: str, session_id: str | None = None
    ) -> list[dict[str, Any]]:
        with self._db() as conn:
            rows = conn.execute(
                """
                SELECT * FROM artifacts
                WHERE project_id = ? AND (? IS NULL OR session_id = ?)
                ORDER BY created_at DESC
                LIMIT 200
                """,
                (project_id, session_id, session_id),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_artifact(self, artifact_id: str) -> dict[str, Any] | None:
        with self._db() as conn:
            row = conn.execute(
                "SELECT * FROM artifacts WHERE id = ?", (artifact_id,)
            ).fetchone()
        return dict(row) if row else None

    def artifact_path(self, project_id: str, row: dict[str, Any]) -> Path:
        """产物文件的实际磁盘路径：优先当前产物目录，兼容旧版内部目录。"""
        relative = str(row.get("path") or "")
        current = self.artifacts_root(project_id) / relative
        if current.is_file():
            return current
        legacy = self.legacy_artifacts_root(project_id) / relative
        if legacy.is_file():
            return legacy
        return current

    def remove_artifact(
        self, artifact_id: str, *, remove_file: bool = True
    ) -> bool:
        """删除产物记录（默认连同磁盘文件）；同一文件被多条记录引用时保留文件。"""
        row = self.get_artifact(artifact_id)
        if row is None:
            return False
        project_id = str(row["project_id"])
        path = self.artifact_path(project_id, row)
        with self._db() as conn:
            conn.execute("DELETE FROM artifacts WHERE id = ?", (artifact_id,))
            shared = (
                conn.execute(
                    "SELECT 1 FROM artifacts WHERE project_id = ? AND path = ? LIMIT 1",
                    (project_id, str(row.get("path") or "")),
                ).fetchone()
                if remove_file
                else None
            )
            conn.execute(
                "UPDATE projects SET updated_at = ? WHERE id = ?",
                (_now(), project_id),
            )
        if remove_file and shared is None:
            try:
                if path.is_file():
                    path.unlink()
            except OSError:
                # 文件被占用时记录仍要删掉，避免列表里留下打不开的产物。
                pass
        return True

    def transfer_artifact(
        self,
        project_id: str,
        artifact_id: str,
        parent_id: str | None = None,
        *,
        move: bool = False,
    ) -> list[dict[str, Any]]:
        """把产物复制/移动到项目文件树的指定文件夹，作为普通文件落盘。

        产物区是只读虚拟目录，真正可编辑的落点是项目文件根之下；`move=True`
        对应右键「剪切 → 粘贴」，此时产物记录会被移除（文件已离开产物目录）。
        """
        row = self.get_artifact(artifact_id)
        if row is None or row["project_id"] != project_id:
            raise LookupError("artifact not found")
        source = self.artifact_path(project_id, row)
        if not source.is_file():
            raise FileNotFoundError("artifact file not found")

        parent_path = ""
        if parent_id:
            parent = self.get_item(parent_id)
            if parent is None or parent["project_id"] != project_id:
                raise LookupError("parent folder not found")
            if parent["kind"] != "folder":
                raise ValueError("parent is not a folder")
            parent_path = str(parent["path"] or "")

        workspace = self.workspace_root(project_id)
        title = source.name or f"{row.get('title') or '产物'}.md"
        with self._db() as conn:
            unique = self._unique_title(
                conn,
                project_id,
                parent_id,
                title,
                workspace=workspace,
                parent_path=parent_path,
            )
        mime = mimetypes.guess_type(unique)[0] or ""
        new_item = self.add_item(
            project_id,
            "file",
            unique,
            parent_id=parent_id,
            mime=mime,
            size=source.stat().st_size,
        )
        target = resolve_in_root(workspace, str(new_item.get("path") or ""))
        same_file = os.path.normcase(str(source)) == os.path.normcase(str(target))
        if not same_file:
            target.parent.mkdir(parents=True, exist_ok=True)
            if move:
                shutil.move(str(source), str(target))
            else:
                shutil.copy2(source, target)
        if move:
            self.remove_artifact(artifact_id, remove_file=False)
        return self.list_items(project_id)

    # ── 会话事件 ────────────────────────────────────────
    def list_events(
        self, session_id: str, after: int = 0, limit: int = 2000
    ) -> list[dict[str, Any]]:
        with self._db() as conn:
            rows = conn.execute(
                """
                SELECT seq, at, data FROM session_events
                WHERE session_id = ? AND seq > ?
                ORDER BY seq
                LIMIT ?
                """,
                (session_id, max(0, int(after)), limit),
            ).fetchall()
        events: list[dict[str, Any]] = []
        for row in rows:
            try:
                data = json.loads(row["data"])
            except ValueError:
                data = {}
            events.append({"seq": int(row["seq"]), "at": int(row["at"]), **data})
        return events

    def last_message_is_side_chat(self, session_id: str) -> bool:
        with self._db() as conn:
            row = conn.execute(
                "SELECT data FROM session_events WHERE session_id = ? AND type = 'message.user' ORDER BY seq DESC LIMIT 1",
                (session_id,),
            ).fetchone()
        if row is None:
            return False
        try:
            value = json.loads(row["data"])
            return isinstance(value, dict) and value.get("sideChat") is True
        except (ValueError, TypeError):
            return False

    def side_context_snapshot(self, session_id: str) -> tuple[list[dict[str, str]], int]:
        """Bounded read-only snapshot of visible conversation, not agent internals.

        Take only recent user messages and completed assistant text. SQL filters
        out tool/reasoning/permission/private events before reading their data.
        """
        with self._db() as conn:
            rows = conn.execute(
                """
                SELECT seq, type, data FROM session_events
                WHERE session_id = ? AND type IN ('message.user', 'text.delta', 'turn.end')
                ORDER BY seq DESC LIMIT 2000
                """,
                (session_id,),
            ).fetchall()
        turns: dict[int, tuple[int, list[str]]] = {}
        visible: list[tuple[int, str, str]] = []
        through = int(rows[0]["seq"]) if rows else 0
        for row in rows:
            try:
                event = json.loads(row["data"])
            except (ValueError, TypeError):
                continue
            if not isinstance(event, dict):
                continue
            seq, kind = int(row["seq"]), str(row["type"])
            text = event.get("text")
            turn = event.get("turn", 1)
            if not isinstance(turn, int):
                continue
            if kind == "message.user" and isinstance(text, str) and text.strip():
                visible.append((seq, "user", text[-3000:]))
            elif kind == "turn.end":
                turns.setdefault(turn, (seq, []))
            elif kind == "text.delta" and turn in turns and isinstance(text, str):
                # Traversal is newest-first, so a corresponding completed turn
                # has already been seen. Ignore in-progress answer fragments.
                seq_end, parts = turns[turn]
                if sum(map(len, parts)) < 3000:
                    parts.append(text[-3000:])
        for seq, parts in turns.values():
            text = "".join(reversed(parts)).strip()
            if text:
                visible.append((seq, "assistant", text[-3000:]))
        remaining = 12000
        chosen: list[dict[str, str]] = []
        for _, role, text in sorted(visible, reverse=True)[:8]:
            if remaining <= 0:
                break
            content = text[-remaining:]
            chosen.append({"role": role, "text": content})
            remaining -= len(content)
        return list(reversed(chosen)), through

    def last_agent_seq(self, session_id: str) -> int:
        with self._db() as conn:
            row = conn.execute(
                "SELECT agent_seq FROM sessions WHERE id = ?", (session_id,)
            ).fetchone()
        return int(row["agent_seq"] or 0) if row else 0

    def latest_seq(self, session_id: str) -> int:
        """当前已落库的最大 seq；用于判断 agent 事件是不是这一轮的新事件。"""
        with self._db() as conn:
            row = conn.execute(
                "SELECT COALESCE(MAX(seq), 0) AS seq FROM session_events WHERE session_id = ?",
                (session_id,),
            ).fetchone()
        return int(row["seq"] or 0) if row else 0

    def list_all_sessions(self) -> list[dict[str, Any]]:
        with self._db() as conn:
            rows = conn.execute("SELECT * FROM sessions").fetchall()
        return [dict(row) for row in rows]

    def append_event(
        self, session_id: str, event: dict[str, Any]
    ) -> dict[str, Any]:
        """产品事件（用户消息、提示）：Python 自增 seq。"""
        return self._append_event(session_id, None, event)

    def append_agent_event(
        self, session_id: str, agent_seq: int, event: dict[str, Any]
    ) -> dict[str, Any]:
        """agent 事件：按 (agent_seq, at) 去重，两个标签页同时订阅也不会重复落库。"""
        return self._append_event(session_id, int(agent_seq) or None, event)

    def _append_event(
        self,
        session_id: str,
        agent_seq: int | None,
        event: dict[str, Any],
    ) -> dict[str, Any]:
        payload = {
            key: value
            for key, value in event.items()
            if key not in {"seq", "at", "agentSeq"}
        }
        event_type = str(payload.get("type") or "notice")
        at = int(event.get("at") or time.time() * 1000)
        with self._db() as conn:
            if agent_seq is not None:
                row = conn.execute(
                    """
                    SELECT seq, at, data FROM session_events
                    WHERE session_id = ? AND agent_seq = ? AND at = ?
                    """,
                    (session_id, agent_seq, at),
                ).fetchone()
                if row is not None:
                    try:
                        existing = json.loads(row["data"])
                    except ValueError:
                        existing = {}
                    return {"seq": int(row["seq"]), "at": int(row["at"]), **existing}

            row = conn.execute(
                "SELECT COALESCE(MAX(seq), 0) AS seq FROM session_events WHERE session_id = ?",
                (session_id,),
            ).fetchone()
            seq = int(row["seq"] or 0) + 1
            conn.execute(
                """
                INSERT INTO session_events(session_id, seq, agent_seq, at, type, data)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    session_id,
                    seq,
                    agent_seq,
                    at,
                    event_type,
                    json.dumps(payload, ensure_ascii=False),
                ),
            )
            self._apply_event_effects(conn, session_id, event_type, payload, agent_seq)
        return {"seq": seq, "at": at, **payload}

    def _apply_event_effects(
        self,
        conn: Any,
        session_id: str,
        event_type: str,
        payload: dict[str, Any],
        agent_seq: int | None,
    ) -> None:
        now = _now()
        if agent_seq is not None:
            conn.execute(
                "UPDATE sessions SET agent_seq = MAX(agent_seq, ?) WHERE id = ?",
                (agent_seq, session_id),
            )
        if event_type == "title.update":
            title = _clean(str(payload.get("title") or ""), MAX_TITLE, "新会话")
            conn.execute(
                "UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?",
                (title, now, session_id),
            )
        elif event_type == "turn.start":
            conn.execute(
                """
                UPDATE sessions
                SET status = 'running', last_turn_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (now, now, session_id),
            )
        elif event_type == "turn.end":
            conn.execute(
                "UPDATE sessions SET status = 'idle', updated_at = ? WHERE id = ?",
                (now, session_id),
            )
