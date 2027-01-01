"""SQLite хранилище SMS внутри Home Assistant."""
from __future__ import annotations

import json
import logging
import re
import sqlite3
import os
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from datetime import datetime, timedelta
from typing import Any

_LOGGER = logging.getLogger(__name__)


class SmsStore:
    def __init__(self, db_path: Path) -> None:
        self._path = str(db_path)

    def init(self) -> None:
        with self._conn() as conn:
            # WAL — быстрее при параллельных чтениях (фронтенд + координатор)
            conn.execute("PRAGMA journal_mode=WAL")

            conn.execute("""
                CREATE TABLE IF NOT EXISTS messages (
                    id        INTEGER PRIMARY KEY AUTOINCREMENT,
                    number    TEXT NOT NULL,
                    text      TEXT NOT NULL,
                    date      TEXT NOT NULL,
                    received  TEXT NOT NULL,
                    is_read   INTEGER NOT NULL DEFAULT 0,
                    direction TEXT NOT NULL DEFAULT 'in',
                    UNIQUE(number, date, text)
                )
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_number ON messages(number)")
            conn.execute("CREATE INDEX IF NOT EXISTS history_order ON messages(number,date,id)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_date   ON messages(date)")
            try:
                conn.execute(
                    "CREATE UNIQUE INDEX IF NOT EXISTS idx_dedup ON messages(number, date, text)"
                )
            except Exception:
                pass

            # Миграция: добавляем колонку direction если её ещё нет (обновление с старой версии)
            try:
                conn.execute("ALTER TABLE messages ADD COLUMN direction TEXT NOT NULL DEFAULT 'in'")
                _LOGGER.info("Migrated messages table: added direction column")
            except Exception:
                pass  # Колонка уже существует

            conn.execute("""
                CREATE TABLE IF NOT EXISTS muted_numbers (
                    number TEXT PRIMARY KEY,
                    muted_at TEXT NOT NULL
                )
            """)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS call_history (
                    id        INTEGER PRIMARY KEY AUTOINCREMENT,
                    number    TEXT NOT NULL,
                    reason    TEXT NOT NULL,
                    called_at TEXT NOT NULL
                )
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_call_number ON call_history(number)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_call_date   ON call_history(called_at)")
            conn.execute("""
                CREATE TABLE IF NOT EXISTS settings (
                    key   TEXT PRIMARY KEY,
                    value TEXT
                )
            """)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS phonebook (
                    number    TEXT PRIMARY KEY,
                    name      TEXT NOT NULL,
                    label     TEXT,
                    created_at TEXT NOT NULL
                )
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_phonebook_name ON phonebook(name)")
            # Расширенный профиль контакта. ALTER оставляет старую телефонную
            # книгу полностью совместимой и не требует отдельной миграции БД.
            for column, declaration in (
                ("email", "TEXT NOT NULL DEFAULT ''"),
                ("company", "TEXT NOT NULL DEFAULT ''"),
                ("birthday", "TEXT NOT NULL DEFAULT ''"),
                ("notes", "TEXT NOT NULL DEFAULT ''"),
                ("avatar", "TEXT NOT NULL DEFAULT ''"),
                ("custom_methods", "TEXT NOT NULL DEFAULT '[]'"),
                ("updated_at", "TEXT NOT NULL DEFAULT ''"),
            ):
                try:
                    conn.execute(
                        f"ALTER TABLE phonebook ADD COLUMN {column} {declaration}"
                    )
                    _LOGGER.info("Migrated phonebook table: added %s", column)
                except sqlite3.OperationalError:
                    pass
            # Эти таблицы раньше создавались лениво в get_contacts /
            # get_messages_with_starred — из-за этого pin_number/star_message
            # падали с "no such table", если вызывались раньше первого чтения
            conn.execute("CREATE TABLE IF NOT EXISTS pinned_numbers (number TEXT PRIMARY KEY)")
            if "muted_until" not in {row[1] for row in conn.execute("PRAGMA table_info(muted_numbers)")}:
                conn.execute("ALTER TABLE muted_numbers ADD COLUMN muted_until INTEGER")
            conn.execute("CREATE TABLE IF NOT EXISTS archived_numbers (number TEXT PRIMARY KEY)")
            conn.execute("""CREATE TABLE IF NOT EXISTS scheduled_sms (
                id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT NOT NULL, text TEXT NOT NULL,
                due INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending')""")
            columns = {row[1] for row in conn.execute("PRAGMA table_info(scheduled_sms)")}
            if "operation" not in columns:
                conn.execute("ALTER TABLE scheduled_sms ADD COLUMN operation TEXT")
            if "attempts" not in columns:
                conn.execute("ALTER TABLE scheduled_sms ADD COLUMN attempts INTEGER DEFAULT 0")
            conn.execute("CREATE INDEX IF NOT EXISTS scheduled_due ON scheduled_sms(state,due)")
            conn.execute("""CREATE TRIGGER IF NOT EXISTS cleanup_message AFTER DELETE ON messages BEGIN
                DELETE FROM pinned_messages WHERE msg_id=OLD.id;
                DELETE FROM starred_messages WHERE msg_id=OLD.id;
                DELETE FROM archived_numbers WHERE number=OLD.number AND NOT EXISTS
                    (SELECT 1 FROM messages WHERE number=OLD.number);
            END""")
            conn.execute("CREATE TABLE IF NOT EXISTS starred_messages (msg_id INTEGER PRIMARY KEY)")
            conn.execute("CREATE TABLE IF NOT EXISTS pinned_messages (msg_id INTEGER PRIMARY KEY)")
            conn.execute("""
                CREATE TABLE IF NOT EXISTS raw_sms_quarantine (
                    fingerprint TEXT PRIMARY KEY,
                    location INTEGER NOT NULL,
                    number TEXT NOT NULL,
                    reference INTEGER,
                    sequence INTEGER,
                    total INTEGER,
                    date TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    quarantined_at TEXT NOT NULL
                )
            """)
            # Старые «избранные» сообщения сохраняем как закреплённые при переходе
            # на новую модель, чтобы пользователь не потерял отметки.
            conn.execute("INSERT OR IGNORE INTO pinned_messages (msg_id) SELECT msg_id FROM starred_messages")
            conn.execute("""
                CREATE TABLE IF NOT EXISTS brand_logo_overrides (
                    number     TEXT PRIMARY KEY,
                    source_url TEXT NOT NULL,
                    custom_data TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL
                )
            """)
            try:
                conn.execute("ALTER TABLE brand_logo_overrides ADD COLUMN custom_data TEXT NOT NULL DEFAULT ''")
            except sqlite3.OperationalError:
                pass

            # Миграция: чистим номера с переводами строк/лишними пробелами
            try:
                self._migrate_clean_numbers(conn)
            except Exception as e:
                _LOGGER.warning("Number cleanup migration failed: %s", e)

    def _migrate_clean_numbers(self, conn: sqlite3.Connection) -> None:
        rows = conn.execute(
            "SELECT DISTINCT number FROM messages WHERE number LIKE '%' || char(10) || '%' "
            "OR number LIKE '%' || char(13) || '%'"
        ).fetchall()
        for row in rows:
            old_number = row[0]
            new_number = self._sanitize_number(old_number)
            if new_number == old_number:
                continue
            _LOGGER.info("Cleaning up number: %r -> %r", old_number, new_number)
            existing_ids = conn.execute(
                "SELECT id, date, text FROM messages WHERE number=?", (old_number,)
            ).fetchall()
            for r in existing_ids:
                try:
                    conn.execute(
                        "UPDATE messages SET number=? WHERE id=?",
                        (new_number, r[0]),
                    )
                except sqlite3.IntegrityError:
                    conn.execute("DELETE FROM messages WHERE id=?", (r[0],))

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        """Соединение с автокоммитом (rollback при исключении) и гарантированным close.

        Голый ``with sqlite3.connect(...)`` управляет только транзакцией и
        НЕ закрывает соединение — без явного close файловые дескрипторы
        копились бы до срабатывания GC.
        """
        conn = sqlite3.connect(self._path, uri=True)
        conn.row_factory = sqlite3.Row
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    @staticmethod
    def _sanitize_number(number: str) -> str:
        """Убирает переводы строк и лишние пробелы из номера/имени отправителя."""
        if not number:
            return number
        cleaned = number.replace("\r", " ").replace("\n", " ")
        cleaned = " ".join(cleaned.split())
        return cleaned

    @staticmethod
    def _display_sender_name(name: str) -> str:
        """Show a leaked GSM 7-bit underscore without changing the stored sender key."""
        return name.replace("\x11", "_")

    def add(self, number: str, text: str, date: str) -> int | None:
        """Добавляет входящее SMS. Возвращает id только если реально новый, None если дубликат."""
        number = self._sanitize_number(number)
        received = datetime.now().isoformat(timespec="seconds")
        try:
            with self._conn() as conn:
                cur = conn.execute(
                    "INSERT OR IGNORE INTO messages (number, text, date, received, is_read, direction) VALUES (?,?,?,?,0,'in')",
                    (number, text, date, received),
                )
                if cur.rowcount > 0:
                    conn.execute("""DELETE FROM archived_numbers WHERE number=? AND NOT EXISTS
                        (SELECT 1 FROM muted_numbers WHERE number=? AND
                         (muted_until IS NULL OR muted_until > unixepoch()))""", (number, number))
                    return cur.lastrowid

                # Частичный дубликат: новый текст является началом уже сохранённого
                existing = conn.execute(
                    "SELECT id, text FROM messages WHERE number=? AND date=? AND direction='in'",
                    (number, date),
                ).fetchall()
                for row in existing:
                    saved_text = row[1]
                    if saved_text.startswith(text) or text.startswith(saved_text):
                        if len(text) > len(saved_text):
                            conn.execute(
                                "UPDATE messages SET text=? WHERE id=?",
                                (text, row[0]),
                            )
                            return row[0]
                        return None
                return None
        except Exception as e:
            _LOGGER.error("SmsStore.add error: %s", e)
            return None

    def contains(self, number: str, text: str, date: str) -> bool:
        """Check that an incoming message is durably present before modem ACK."""
        number = self._sanitize_number(number)
        try:
            with self._conn() as conn:
                row = conn.execute(
                    "SELECT 1 FROM messages WHERE number=? AND text=? AND date=? "
                    "AND direction='in' LIMIT 1",
                    (number, text, date),
                ).fetchone()
            return row is not None
        except Exception as e:
            _LOGGER.error("SmsStore.contains error: %s", e)
            return False

    def add_outgoing(self, number: str, text: str) -> int | None:
        """Сохраняет исходящее SMS в историю чата."""
        number = self._sanitize_number(number)
        now = datetime.now().isoformat(timespec="seconds")
        try:
            with self._conn() as conn:
                cur = conn.execute(
                    "INSERT INTO messages (number, text, date, received, is_read, direction) VALUES (?,?,?,?,1,'out')",
                    (number, text, now, now),
                )
                return cur.lastrowid
        except Exception as e:
            _LOGGER.error("SmsStore.add_outgoing error: %s", e)
            return None

    def reply_recipient(self, key: str) -> tuple[int, str] | None:
        with self._conn() as conn:
            if match := re.fullmatch(r"id:([0-9]{1,18}):(.+)", key):
                row = conn.execute(
                    "SELECT id,number FROM messages WHERE direction='in' AND id=? AND number=?",
                    (int(match[1]), match[2]),
                ).fetchone()
            else:
                # Legacy push notifications only carry a sender number.
                row = conn.execute(
                    "SELECT id,number FROM messages WHERE direction='in' AND number=? ORDER BY id DESC LIMIT 1",
                    (key,),
                ).fetchone()
        if row and re.fullmatch(r"\+?[0-9]{1,15}", row["number"]):
            return row["id"], row["number"]
        return None

    def mark_read(self, msg_id: int) -> None:
        with self._conn() as conn:
            conn.execute("UPDATE messages SET is_read=1 WHERE id=?", (msg_id,))

    def mark_read_by_number(self, number: str) -> None:
        with self._conn() as conn:
            conn.execute("UPDATE messages SET is_read=1 WHERE number=?", (number,))

    def mark_unread_by_number(self, number: str) -> bool:
        """Mark the newest incoming message unread to flag the conversation."""
        number = self._sanitize_number(number)
        with self._conn() as conn:
            cur = conn.execute(
                "UPDATE messages SET is_read=0 WHERE id=("
                "SELECT id FROM messages WHERE number=? AND direction='in' "
                "ORDER BY id DESC LIMIT 1)",
                (number,),
            )
            return cur.rowcount > 0

    def pin_number(self, number: str) -> None:
        with self._conn() as conn:
            conn.execute("INSERT OR IGNORE INTO pinned_numbers (number) VALUES (?)", (number,))

    def unpin_number(self, number: str) -> None:
        with self._conn() as conn:
            conn.execute("DELETE FROM pinned_numbers WHERE number=?", (number,))

    def delete(self, msg_id: int) -> None:
        with self._conn() as conn:
            conn.execute("DELETE FROM messages WHERE id=?", (msg_id,))

    def delete_by_number(self, number: str) -> None:
        with self._conn() as conn:
            conn.execute("DELETE FROM messages WHERE number=?", (number,))

    def find_recent(self, number: str, within_seconds: int = 120) -> dict | None:
        """Ищет последнее входящее сообщение от номера за последние N секунд."""
        from datetime import datetime, timedelta
        # add() сохраняет санитизированный номер — ищем по такому же,
        # иначе alpha-tag с переводами строк никогда не найдётся
        number = self._sanitize_number(number)
        cutoff = (datetime.now() - timedelta(seconds=within_seconds)).isoformat(timespec="seconds")
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM messages WHERE number=? AND received >= ? AND direction='in' ORDER BY id DESC LIMIT 1",
                (number, cutoff),
            ).fetchone()
        return dict(row) if row else None

    def append_text(self, msg_id: int, extra_text: str) -> None:
        """Дописывает текст к существующему сообщению."""
        with self._conn() as conn:
            conn.execute(
                "UPDATE messages SET text = text || ? WHERE id = ?",
                (extra_text, msg_id),
            )

    def latest_message(self) -> dict:
        with self._conn() as conn:
            row = conn.execute("SELECT number,text FROM messages WHERE NOT EXISTS(SELECT 1 FROM settings WHERE key='blocked:'||messages.number AND value='1') ORDER BY date DESC,id DESC LIMIT 1").fetchone()
            return dict(row) if row else {}

    def get_all(self) -> list[dict[str, Any]]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT * FROM messages ORDER BY date DESC, id DESC"
            ).fetchall()
        return [dict(r) for r in rows]

    def get_by_number(self, number: str) -> list[dict[str, Any]]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT * FROM messages WHERE number=? ORDER BY date ASC, id ASC",
                (number,),
            ).fetchall()
        return [dict(r) for r in rows]

    def get_contacts(self, limit: int = -1, numbers: list[str] | None = None) -> list[dict[str, Any]]:
        """Список уникальных номеров с последним SMS, непрочитанными, mute-статусом и именем из книги.
        
        unread считает только входящие непрочитанные (direction='in').
        """
        with self._conn() as conn:
            rows = conn.execute("""
                SELECT
                    m.number as number,
                    COUNT(*) as total,
                    SUM(CASE WHEN is_read=0 AND direction='in' THEN 1 ELSE 0 END) as unread,
                    MAX(m.received) as last_activity,
                    (SELECT date FROM messages m2
                     WHERE m2.number = m.number
                     ORDER BY id DESC LIMIT 1) as last_date,
                    (SELECT text FROM messages m2
                     WHERE m2.number = m.number
                     ORDER BY id DESC LIMIT 1) as last_text,
                    (SELECT direction FROM messages m3
                     WHERE m3.number = m.number
                     ORDER BY id DESC LIMIT 1) as last_direction,
                    (SELECT 1 FROM muted_numbers mn WHERE mn.number = m.number
                        AND (muted_until IS NULL OR muted_until > unixepoch())) as is_muted,
                    (SELECT muted_until FROM muted_numbers WHERE number=m.number) AS muted_until,
                    EXISTS(SELECT 1 FROM archived_numbers WHERE number=m.number) AS is_archived,
                    (SELECT text FROM messages WHERE number=m.number AND direction='in'
                     ORDER BY date DESC,id DESC LIMIT 1) AS last_incoming,
                    pb.name as contact_name,
                    pb.label as contact_label,
                    pb.avatar as avatar,
                    (SELECT source_url FROM brand_logo_overrides blo
                     WHERE blo.number = m.number) as brand_logo_url,
                    (SELECT custom_data FROM brand_logo_overrides blo
                     WHERE blo.number = m.number) as brand_icon_data,
                    (SELECT 1 FROM pinned_numbers pn WHERE pn.number = m.number) as is_pinned
                FROM messages m
                LEFT JOIN phonebook pb ON pb.number = m.number
                WHERE NOT EXISTS(SELECT 1 FROM settings WHERE key='blocked:'||m.number AND value='1')
                  AND (? OR m.number IN (SELECT value FROM json_each(?)))
                GROUP BY m.number
                ORDER BY is_pinned DESC, last_activity DESC LIMIT ?
            """, (numbers is None,json.dumps(numbers or []),limit)).fetchall()
        result = [dict(r) for r in rows]
        for r in result:
            r["is_archived"] = bool(r["is_archived"])
            r["is_muted"] = bool(r["is_muted"])
            r["is_pinned"] = bool(r["is_pinned"])
            if "\x11" in (r["contact_name"] or r["number"]):
                r["contact_name"] = self._display_sender_name(
                    r["contact_name"] or r["number"]
                )
        return result

    def clear_all(self) -> None:
        """Удаляет все сообщения из базы данных."""
        with self._conn() as conn:
            conn.execute("DELETE FROM messages")
            conn.execute("DELETE FROM scheduled_sms WHERE state!='sending'")

    def quarantine_raw_parts(self, parts: list[dict[str, Any]], reason: str = "ambiguous") -> int:
        """Remember ambiguous physical parts without deleting them from the modem."""
        now = datetime.now().isoformat(timespec="seconds")
        inserted = 0
        with self._conn() as conn:
            for part in parts:
                fingerprint = str(part.get("fingerprint") or "")
                if not fingerprint:
                    continue
                cur = conn.execute(
                    """INSERT OR IGNORE INTO raw_sms_quarantine
                       (fingerprint, location, number, reference, sequence, total, date, reason, quarantined_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (fingerprint, int(part.get("location", -1)), str(part.get("number") or ""),
                     part.get("reference"), part.get("sequence"), part.get("total"),
                     str(part.get("date") or ""), reason, now),
                )
                inserted += int(cur.rowcount > 0)
        return inserted

    def prune_raw_quarantine(self, max_age_days: int = 30) -> int:
        with self._conn() as conn:
            cur = conn.execute(
                "DELETE FROM raw_sms_quarantine WHERE quarantined_at < datetime('now', ?)",
                (f"-{max(1, int(max_age_days))} days",),
            )
            return cur.rowcount

    def star_message(self, msg_id: int) -> None:
        with self._conn() as conn:
            conn.execute("INSERT OR IGNORE INTO starred_messages (msg_id) VALUES (?)", (msg_id,))

    def unstar_message(self, msg_id: int) -> None:
        with self._conn() as conn:
            conn.execute("DELETE FROM starred_messages WHERE msg_id=?", (msg_id,))

    def is_starred(self, msg_id: int) -> bool:
        with self._conn() as conn:
            row = conn.execute("SELECT 1 FROM starred_messages WHERE msg_id=?", (msg_id,)).fetchone()
            return row is not None

    def history_index(self, number: str, preview: bool = False) -> list[dict]:
        """Keep older bodies on disk. A small index supports navigation and selection."""
        with self._conn() as conn:
            conn.execute("BEGIN")
            limit = 12 if preview else 96
            recent = [dict(row) for row in conn.execute("""
                SELECT id, text, date, is_read, direction,
                    EXISTS(SELECT 1 FROM starred_messages WHERE msg_id=m.id) AS is_starred,
                    EXISTS(SELECT 1 FROM pinned_messages WHERE msg_id=m.id) AS is_message_pinned
                FROM messages m WHERE number=? ORDER BY date DESC,id DESC LIMIT ?
            """, (number, limit))]
            recent.reverse()
            if preview or len(recent) < limit:
                return recent
            older = []
            for row in conn.execute("""
                SELECT m.id, m.is_read, s.msg_id IS NOT NULL, p.msg_id IS NOT NULL,
                    CASE WHEN s.msg_id IS NOT NULL OR p.msg_id IS NOT NULL THEN m.text END,
                    m.date, m.direction
                FROM messages m LEFT JOIN starred_messages s ON s.msg_id=m.id
                LEFT JOIN pinned_messages p ON p.msg_id=m.id
                WHERE m.number=? AND (m.date,m.id)<(?,?) ORDER BY m.date,m.id
            """, (number, recent[0]["date"], recent[0]["id"])):
                item = {"id": row[0], "is_read": row[1]}
                if row[2] or row[3]:
                    item.update(is_starred=row[2], is_message_pinned=row[3],
                                text=row[4], date=row[5], direction=row[6])
                older.append(item)
            older.extend(recent)
            return older

    def history_page(self, number: str, ids: list[int]) -> list[dict]:
        with self._conn() as conn:
            return [dict(row) for row in conn.execute("""
                SELECT id,text,date,direction,is_read,
                    EXISTS(SELECT 1 FROM starred_messages WHERE msg_id=m.id) AS is_starred,
                    EXISTS(SELECT 1 FROM pinned_messages WHERE msg_id=m.id) AS is_message_pinned
                FROM messages m WHERE number=? AND id IN (SELECT value FROM json_each(?))
                ORDER BY date,id
            """, (number, json.dumps(ids)))]

    def history_search(self, number: str, query: str) -> list[int]:
        term = query.casefold()
        with self._conn() as conn:
            return [row[0] for row in conn.execute(
                "SELECT id,text FROM messages WHERE number=? ORDER BY date,id", (number,)
            ) if term in row[1].casefold()]

    def read_through(self, number: str, last_id: int) -> None:
        with self._conn() as conn:
            conn.execute("UPDATE messages SET is_read=1 WHERE number=? AND id<=? AND is_read=0",
                         (number, last_id))

    def get_messages_with_starred(self, number: str):
        with self._conn() as conn:
            rows = conn.execute("""
                SELECT m.*, EXISTS(SELECT 1 FROM starred_messages s WHERE s.msg_id = m.id) as is_starred,
                    EXISTS(SELECT 1 FROM pinned_messages p WHERE p.msg_id = m.id) as is_message_pinned
                FROM messages m WHERE m.number=? ORDER BY date ASC, id ASC
            """, (number,)).fetchall()
        return [dict(r) for r in rows]

    def pin_message(self, msg_id: int) -> None:
        with self._conn() as conn:
            conn.execute("INSERT OR IGNORE INTO pinned_messages (msg_id) VALUES (?)", (msg_id,))

    def unpin_message(self, msg_id: int) -> None:
        with self._conn() as conn:
            conn.execute("DELETE FROM pinned_messages WHERE msg_id=?", (msg_id,))

    def get_message_count(self) -> int:
        with self._conn() as conn:
            row = conn.execute("SELECT COUNT(*) FROM messages").fetchone()
            return row[0] if row else 0

    def unread_count(self) -> int:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT COUNT(*) FROM messages WHERE is_read=0 AND direction='in' AND NOT EXISTS(SELECT 1 FROM settings WHERE key='blocked:'||messages.number AND value='1')"
            ).fetchone()
        return row[0] if row else 0

    def mute(self, number: str, until: int | None = None) -> None:
        with self._conn() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO muted_numbers (number, muted_at, muted_until) VALUES (?, ?, ?)",
                (number, datetime.now().isoformat(timespec="seconds"), until),
            )

    def unmute(self, number: str) -> None:
        with self._conn() as conn:
            conn.execute("DELETE FROM muted_numbers WHERE number=?", (number,))

    def is_muted(self, number: str) -> bool:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT 1 FROM muted_numbers WHERE number=? AND (muted_until IS NULL OR muted_until > unixepoch())", (number,)
            ).fetchone()
        return row is not None

    def get_muted_numbers(self) -> list[str]:
        with self._conn() as conn:
            rows = conn.execute("SELECT number FROM muted_numbers WHERE muted_until IS NULL OR muted_until > unixepoch()").fetchall()
        return [r[0] for r in rows]

    def add_call(self, number: str, reason: str) -> int | None:
        """Записывает звонок в историю."""
        try:
            with self._conn() as conn:
                cur = conn.execute(
                    "INSERT INTO call_history (number, reason, called_at) VALUES (?, ?, ?)",
                    (number, reason, datetime.now().isoformat(timespec="seconds")),
                )
                return cur.lastrowid
        except Exception as e:
            _LOGGER.error("SmsStore.add_call error: %s", e)
            return None

    def finish_call(self, row, number, reason):
        with self._conn() as db:
            db.execute("UPDATE call_history SET reason=?,number=? WHERE id=? AND reason='ringing'",
                       (reason, number, row))

    def get_call_history(self, limit: int = 30) -> list[dict[str, Any]]:
        """Последние звонки, новые сверху, с именем из телефонной книги."""
        with self._conn() as conn:
            rows = conn.execute(
                """
                SELECT ch.*, pb.name as contact_name
                FROM call_history ch
                LEFT JOIN phonebook pb ON pb.number = ch.number
                ORDER BY ch.id DESC LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]

    def delete_call(self, call_id: int) -> None:
        with self._conn() as conn:
            conn.execute("DELETE FROM call_history WHERE id=?", (call_id,))

    def clear_call_history(self) -> None:
        with self._conn() as conn:
            conn.execute("DELETE FROM call_history")

    def get_setting(self, key: str) -> str | None:
        with self._conn() as conn:
            row = conn.execute(
                "SELECT value FROM settings WHERE key=?", (key,)
            ).fetchone()
        return row[0] if row else None

    def set_setting(self, key: str, value: str) -> None:
        with self._conn() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                (key, value),
            )

    def get_chat_folders(self) -> list[dict[str, Any]]:
        """Return persisted chat folders, keeping malformed data safe."""
        raw = self.get_setting("chat_folders")
        if not raw:
            return []
        try:
            value = json.loads(raw)
        except (TypeError, ValueError):
            return []
        return value if isinstance(value, list) else []

    def set_chat_folders(self, folders: list[dict[str, Any]]) -> None:
        self.set_setting("chat_folders", json.dumps(folders, ensure_ascii=False))

    @staticmethod
    def _normalize_chat_folder_options(value: Any) -> dict[str, Any]:
        """Return a safe, forward-compatible chat-folder options object.

        Before independent system-folder switches were introduced,
        ``brands_enabled`` controlled both the People and Brands tabs.  When
        either of the new keys is absent we therefore fall back to that legacy
        value.  This keeps existing installations visually unchanged while
        allowing newer clients to persist the two switches independently.
        """
        if not isinstance(value, dict):
            value = {}

        legacy_present = "brands_enabled" in value
        legacy_enabled = bool(value.get("brands_enabled", False))
        people_enabled = (
            bool(value.get("people_enabled"))
            if "people_enabled" in value
            else legacy_enabled
        )
        brands_enabled = (
            bool(value.get("brands_enabled"))
            if legacy_present
            else False
        )

        brands_manual = value.get("brands_manual", [])
        if not isinstance(brands_manual, list):
            brands_manual = []
        brands_excluded = value.get("brands_excluded", [])
        if not isinstance(brands_excluded, list):
            brands_excluded = []
        people_manual = value.get("people_manual", [])
        if not isinstance(people_manual, list):
            people_manual = []
        people_excluded = value.get("people_excluded", [])
        if not isinstance(people_excluded, list):
            people_excluded = []
        folder_order = value.get("folder_order", [])
        if not isinstance(folder_order, list):
            folder_order = []

        return {
            "show_all": bool(value.get("show_all", True)),
            "people_enabled": people_enabled,
            "brands_enabled": brands_enabled,
            "brands_manual": brands_manual,
            "brands_excluded": brands_excluded,
            "people_manual": people_manual,
            "people_excluded": people_excluded,
            "folder_order": folder_order,
        }

    def get_chat_folder_options(self) -> dict[str, Any]:
        raw = self.get_setting("chat_folder_options")
        if not raw:
            return self._normalize_chat_folder_options({})
        try:
            value = json.loads(raw)
        except (TypeError, ValueError):
            value = {}
        return self._normalize_chat_folder_options(value)

    def set_chat_folder_options(self, options: dict[str, Any]) -> None:
        normalized = self._normalize_chat_folder_options(options)
        self.set_setting("chat_folder_options", json.dumps(normalized, ensure_ascii=False))

    def set_brand_logo_override(self, number: str, source_url: str) -> None:
        """Persist or clear the manually selected logo for an SMS sender."""
        number = self._sanitize_number(number)
        with self._conn() as conn:
            if source_url:
                conn.execute(
                    "INSERT OR REPLACE INTO brand_logo_overrides "
                    "(number, source_url, custom_data, updated_at) VALUES (?, ?, "
                    "COALESCE((SELECT custom_data FROM brand_logo_overrides WHERE number=?), ''), ?)",
                    (number, source_url, number, datetime.now().isoformat(timespec="seconds")),
                )
            else:
                conn.execute("UPDATE brand_logo_overrides SET source_url='', updated_at=? WHERE number=?", (datetime.now().isoformat(timespec="seconds"), number))
                conn.execute("DELETE FROM brand_logo_overrides WHERE number=? AND custom_data=''", (number,))

    def get_brand_logo_override(self, number: str) -> str:
        number = self._sanitize_number(number)
        with self._conn() as conn:
            row = conn.execute(
                "SELECT source_url FROM brand_logo_overrides WHERE number=?", (number,)
            ).fetchone()
        return row[0] if row else ""

    def set_brand_custom_icon(self, number: str, data_url: str) -> None:
        """Persist a sender icon independently from the phonebook."""
        number = self._sanitize_number(number)
        with self._conn() as conn:
            if data_url:
                conn.execute(
                    "INSERT OR REPLACE INTO brand_logo_overrides "
                    "(number, source_url, custom_data, updated_at) VALUES (?, '', ?, ?)",
                    (number, data_url, datetime.now().isoformat(timespec="seconds")),
                )
            else:
                conn.execute("UPDATE brand_logo_overrides SET custom_data='', updated_at=? WHERE number=?", (datetime.now().isoformat(timespec="seconds"), number))
                conn.execute("DELETE FROM brand_logo_overrides WHERE number=? AND source_url=''", (number,))

    def get_brand_custom_icon(self, number: str) -> str:
        number = self._sanitize_number(number)
        with self._conn() as conn:
            row = conn.execute("SELECT custom_data FROM brand_logo_overrides WHERE number=?", (number,)).fetchone()
        return row[0] if row else ""

    # ─── Телефонная книга ───────────────────────────────────────────

    def add_contact(
        self,
        number: str,
        name: str,
        label: str = "",
        email: str = "",
        company: str = "",
        birthday: str = "",
        notes: str = "",
        avatar: str | None = None,
        custom_methods: list[dict[str, str]] | None = None,
    ) -> None:
        number = self._sanitize_number(number)
        now = datetime.now().isoformat(timespec="seconds")
        custom_methods_json = json.dumps(custom_methods, ensure_ascii=False) if custom_methods is not None else None
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO phonebook (
                    number, name, label, email, company, birthday, notes,
                    avatar, custom_methods, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, '[]'), ?, ?)
                ON CONFLICT(number) DO UPDATE SET
                    name=excluded.name,
                    label=excluded.label,
                    email=excluded.email,
                    company=excluded.company,
                    birthday=excluded.birthday,
                    notes=excluded.notes,
                    custom_methods=CASE
                        WHEN ? IS NULL THEN phonebook.custom_methods
                        ELSE excluded.custom_methods
                    END,
                    avatar=CASE
                        WHEN ? IS NULL THEN phonebook.avatar
                        ELSE excluded.avatar
                    END,
                    updated_at=excluded.updated_at
                """,
                (
                    number, name, label, email, company, birthday, notes,
                    avatar or "", custom_methods_json,
                    now, now, custom_methods_json, avatar,
                ),
            )

    def delete_contact(self, number: str) -> None:
        number = self._sanitize_number(number)
        with self._conn() as conn:
            conn.execute("DELETE FROM phonebook WHERE number=?", (number,))

    def get_contact(self, number: str) -> dict[str, Any] | None:
        number = self._sanitize_number(number)
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM phonebook WHERE number=?", (number,)
            ).fetchone()
        if not row:
            return None
        result = dict(row)
        try:
            result["custom_methods"] = json.loads(result.get("custom_methods") or "[]")
        except (TypeError, ValueError):
            result["custom_methods"] = []
        result["brand_logo_url"] = self.get_brand_logo_override(number)
        result["brand_icon_data"] = self.get_brand_custom_icon(number)
        return result

    def get_all_contacts(self) -> list[dict[str, Any]]:
        with self._conn() as conn:
            rows = conn.execute("""
                SELECT pb.*,
                    (SELECT 1 FROM muted_numbers mn WHERE mn.number = pb.number
                        AND (muted_until IS NULL OR muted_until > unixepoch())) as is_muted,
                    (SELECT muted_until FROM muted_numbers WHERE number=pb.number) AS muted_until,
                    (SELECT 1 FROM pinned_numbers pn WHERE pn.number = pb.number) as is_pinned,
                    (SELECT source_url FROM brand_logo_overrides blo
                     WHERE blo.number = pb.number) as brand_logo_url
                    ,(SELECT custom_data FROM brand_logo_overrides blo
                      WHERE blo.number = pb.number) as brand_icon_data
                FROM phonebook pb
                ORDER BY pb.name COLLATE NOCASE
            """).fetchall()
        result = []
        for row in rows:
            item = dict(row)
            try:
                item["custom_methods"] = json.loads(item.get("custom_methods") or "[]")
            except (TypeError, ValueError):
                item["custom_methods"] = []
            result.append(item)
        for r in result:
            r["is_muted"] = bool(r["is_muted"])
            r["is_pinned"] = bool(r["is_pinned"])
        return result

    def archive(self, number: str, enabled: bool) -> None:
        with self._conn() as conn:
            if enabled:
                conn.execute("INSERT OR IGNORE INTO archived_numbers SELECT number FROM messages WHERE number=? LIMIT 1", (number,))
            else:
                conn.execute("DELETE FROM archived_numbers WHERE number=?", (number,))

    def delete_selected(self, number: str, ids: list[int]) -> int:
        with self._conn() as conn:
            return conn.execute(
                "DELETE FROM messages WHERE number=? AND id IN (SELECT value FROM json_each(?))",
                (number, json.dumps(ids)),
            ).rowcount

    def schedule(self, number: str, text: str, due: int) -> int:
        with self._conn() as conn:
            return conn.execute("INSERT INTO scheduled_sms(number,text,due) VALUES(?,?,?)",
                                (number, text, due)).lastrowid

    def start_send(self, number, text, now):
        with self._conn() as conn:
            return dict(conn.execute("""INSERT INTO scheduled_sms(number,text,due,state,operation)
                VALUES(?,?,?,'sending',lower(hex(randomblob(16)))) RETURNING *""",
                (number, text, now)).fetchone())

    def retry_send(self, job_id, now):
        with self._conn() as conn:
            return bool(conn.execute("""UPDATE scheduled_sms SET state='pending', due=?, attempts=0,
                operation=lower(hex(randomblob(16))) WHERE id=? AND state IN ('unknown','failed','missed','restored')""",
                (now, job_id)).rowcount)

    def defer_send(self, job_id, due):
        with self._conn() as conn:
            conn.execute("""UPDATE scheduled_sms SET state=CASE WHEN attempts>=11 THEN 'failed' ELSE 'pending' END,
                attempts=attempts+1, due=? WHERE id=? AND state='sending'""", (due,job_id))

    def scheduled(self) -> list[dict]:
        with self._conn() as conn:
            return [dict(row) for row in conn.execute("SELECT * FROM scheduled_sms ORDER BY due,id")]

    def cancel_scheduled(self, job_id: int) -> bool:
        with self._conn() as conn:
            return bool(conn.execute("DELETE FROM scheduled_sms WHERE id=? AND state!='sending'", (job_id,)).rowcount)

    def recover_scheduled(self) -> None:
        # A gateway may have accepted the SMS before HA stopped.
        with self._conn() as conn:
            conn.execute("UPDATE scheduled_sms SET state='unknown' WHERE state='sending'")

    def claim_scheduled(self, now: int) -> dict | None:
        with self._conn() as conn:
            row = conn.execute("""UPDATE scheduled_sms SET operation=coalesce(operation,lower(hex(randomblob(16)))), state=CASE WHEN due < ? THEN 'missed' ELSE 'sending' END
                WHERE id=(SELECT id FROM scheduled_sms WHERE state='pending' AND due<=? ORDER BY due,id LIMIT 1)
                RETURNING *""", (now - 900, now)).fetchone()
            return dict(row) if row else None

    def finish_scheduled(self, job_id: int, ok: bool) -> None:
        with self._conn() as conn:
            if ok:
                conn.execute("DELETE FROM scheduled_sms WHERE id=?", (job_id,))
            else:
                conn.execute("UPDATE scheduled_sms SET state='unknown' WHERE state='sending' AND id=?", (job_id,))

    def next_due(self) -> int | None:
        with self._conn() as conn:
            return conn.execute("""SELECT MIN(due) FROM (
                SELECT MIN(due) AS due FROM scheduled_sms WHERE state='pending'
                UNION ALL SELECT MIN(muted_until) FROM muted_numbers
            )""").fetchone()[0]

    def expire_mutes(self, now: int) -> list[str]:
        with self._conn() as conn:
            return [r[0] for r in conn.execute(
                "DELETE FROM muted_numbers WHERE muted_until<=? RETURNING number", (now,)
            )]

    @property
    def recovery_path(self) -> Path:
        return Path(self._path + ".before-restore")

    def snapshot(self, destination: Path) -> None:
        """Create a consistent standalone database, including committed WAL pages."""
        with self._conn() as conn:
            conn.execute("VACUUM INTO ?", (str(destination),))

    def restore_snapshot(self, source: Path) -> None:
        """Copy known data only. Never install SQL objects from an uploaded database."""
        tables = ("messages", "phonebook", "settings", "call_history", "muted_numbers",
                  "pinned_numbers", "archived_numbers", "starred_messages", "pinned_messages",
                  "brand_logo_overrides", "raw_sms_quarantine", "scheduled_sms")
        with self._conn() as conn:
            conn.execute("PRAGMA trusted_schema=OFF")
            conn.execute("ATTACH DATABASE ? AS saved", (source.resolve().as_uri() + "?mode=ro&immutable=1",))
            if conn.execute("PRAGMA saved.quick_check(1)").fetchone()[0] != "ok":
                raise ValueError("Invalid snapshot")
            names = {r[1] for r in conn.execute("PRAGMA saved.table_list") if r[2] == "table"}
            if names - {"sqlite_schema", "sqlite_sequence", "sqlite_stat1", "sqlite_stat4"} != set(tables):
                raise ValueError("Incompatible snapshot")
            columns = {}
            for table in tables:
                schema = {r[1]: r[2] for r in conn.execute(f"PRAGMA main.table_info({table})")}
                saved = {r[1]: r[2] for r in conn.execute(f"PRAGMA saved.table_info({table})")}
                if table == "scheduled_sms" and "operation" not in saved and "attempts" not in saved:
                    schema.pop("operation")
                    schema.pop("attempts")
                if schema != saved:
                    raise ValueError("Incompatible schema")
                columns[table] = ",".join(f'"{name}"' for name in schema)
            conn.execute("BEGIN IMMEDIATE")
            if conn.execute("SELECT 1 FROM scheduled_sms WHERE state='sending'").fetchone():
                raise ValueError("SMS in progress")
            with tempfile.TemporaryDirectory(dir=self.recovery_path.parent) as tmp:
                previous = Path(tmp) / "previous.db"
                self.snapshot(previous)
                for table in tables:
                    conn.execute(f"DELETE FROM main.{table}")
                for table, fields in columns.items():
                    conn.execute(f"INSERT INTO main.{table} ({fields}) SELECT {fields} FROM saved.{table}")
                # Restoring a historical queue must never send a second SMS.
                conn.execute("UPDATE scheduled_sms SET state='restored' WHERE state IN ('pending','sending')")
                os.replace(previous, self.recovery_path)

    def chat_summary(self, limit: int) -> tuple[int, list[dict]]:
        return self.unread_count(), self.get_contacts(limit)

    def diagnostics(self) -> dict:
        with self._conn() as conn:
            counts = {table: conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                      for table in ("messages", "phonebook", "archived_numbers", "scheduled_sms",
                                    "raw_sms_quarantine", "pinned_messages")}
            return {"counts": counts, "journal_mode": conn.execute("PRAGMA journal_mode").fetchone()[0],
                    "size_bytes": conn.execute("PRAGMA page_count").fetchone()[0]
                    * conn.execute("PRAGMA page_size").fetchone()[0]}

    def is_blocked(self, number):
        return self.get_setting("blocked:" + number) == "1"

    def block(self, number, blocked):
        with self._conn() as db:
            if blocked:
                db.execute("INSERT OR REPLACE INTO settings VALUES(?, '1')", ("blocked:" + number,))
            else:
                db.execute("DELETE FROM settings WHERE key=?", ("blocked:" + number,))

    def spam(self):
        with self._conn() as db:
            return [dict(row) for row in db.execute("""
                SELECT substr(s.key,9) number,count(m.id) total, max(m.date) last_date
                FROM settings s LEFT JOIN messages m ON m.number=substr(s.key,9)
                WHERE s.key GLOB 'blocked:*' AND s.value='1' GROUP BY s.key ORDER BY last_date DESC
            """)]

    def search(self, query, day, offset):
        with self._conn() as db:
            db.create_function("fold", 1, lambda s: self._display_sender_name(s or "").casefold())
            hidden = "NOT EXISTS(SELECT 1 FROM settings WHERE key='blocked:'||number AND value='1')"
            contacts = []
            if not offset and query and not day:
                contacts = [dict(row) for row in db.execute(f"""
                    SELECT number,name FROM (SELECT p.number,p.name FROM phonebook p UNION ALL
                        SELECT DISTINCT m.number,NULL FROM messages m WHERE NOT EXISTS
                        (SELECT 1 FROM phonebook WHERE number=m.number))
                    WHERE {hidden} AND (instr(fold(number),?) OR instr(fold(name),?))
                    ORDER BY name LIMIT 100""", (query.casefold(),query.casefold()))]
            rows = db.execute(f"""SELECT id,number,text,date FROM messages
                WHERE {hidden} AND instr(fold(text),?) AND (?='' OR substr(date,1,10)=?)
                ORDER BY date DESC,id DESC LIMIT 51 OFFSET ?""",
                (query.casefold(),day,day,offset)).fetchall()
            return dict(contacts=contacts, messages=[dict(r) for r in rows[:50]], more=len(rows)>50)

    def calendar(self, number):
        with self._conn() as db:
            return {r[0]:r[1] for r in db.execute("""SELECT substr(date,1,10),min(id)
                FROM messages WHERE number=? GROUP BY 1 ORDER BY 1""",(number,))}

    def links_page(self, number, cursor):
        with self._conn() as db:
            return [dict(r) for r in db.execute("""SELECT id,date,text FROM messages
                WHERE number=? AND id<? AND (instr(text,'.') OR instr(text,'://'))
                ORDER BY id DESC LIMIT 200""",(number,cursor))]

    def bulk(self, action, numbers, folder_id, source_id=None):
        with self._conn() as db:
            db.execute("BEGIN IMMEDIATE")
            if action == "folder":
                row = db.execute("SELECT value FROM settings WHERE key='chat_folders'").fetchone()
                folders = json.loads(row[0]) if row else []
                folder = next((f for f in folders if f["id"] == folder_id), None)
                if folder is None:
                    raise ValueError("Folder not found")
                if source_id and source_id != folder_id:
                    source = next((f for f in folders if f["id"] == source_id), None)
                    if source is None:
                        raise ValueError("Source folder not found")
                    selected = set(numbers)
                    source["numbers"] = [n for n in source.get("numbers", []) if n not in selected]
                folder["numbers"] = list(dict.fromkeys([*folder.get("numbers", []), *numbers]))
                if len(folder["numbers"]) > 1000:
                    raise ValueError("Too many contacts")
                db.execute("UPDATE settings SET value=? WHERE key='chat_folders'", (json.dumps(folders),))
            elif action == "archive":
                db.executemany("INSERT OR IGNORE INTO archived_numbers VALUES(?)", ((n,) for n in numbers))
            elif action == "unarchive":
                db.executemany("DELETE FROM archived_numbers WHERE number=?", ((n,) for n in numbers))
            elif action == "delete":
                db.executemany("DELETE FROM messages WHERE number=?", ((n,) for n in numbers))

    @staticmethod
    def _expiry_filter(options):
        terms = ["received < ?", "datetime(received) IS NOT NULL"]
        if options["keep_unread"]:
            terms.append("is_read=1")
        for key, table in (("keep_starred","starred_messages"), ("keep_pinned","pinned_messages")):
            if options[key]:
                terms.append(f"NOT EXISTS(SELECT 1 FROM {table} WHERE msg_id=messages.id)")
        return " AND ".join(terms)

    def expiry_limit(self, options):
        if not options["retention"]:
            return None
        cutoff = (datetime.now() - timedelta(days=options["retention"])).isoformat(timespec="seconds")
        with self._conn() as db:
            last = db.execute("SELECT max(id) FROM messages WHERE "+self._expiry_filter(options),
                              (cutoff,)).fetchone()[0]
            return (cutoff,last) if last else None

    def maintain(self, options, limit):
        deleted = 0
        with self._conn() as db:
            if limit:
                deleted = db.execute("DELETE FROM messages WHERE "+self._expiry_filter(options)+
                                     " AND id<=?",limit).rowcount
                db.commit()
            db.execute("PRAGMA optimize")
            db.execute("PRAGMA wal_checkpoint(PASSIVE)")
        return deleted

    def import_contacts(self, rows):
        with self._conn() as db:
            now = datetime.now().isoformat(timespec="seconds")
            return db.executemany("""INSERT OR IGNORE INTO phonebook
                (number,name,email,company,birthday,notes,created_at,updated_at)
                VALUES(?,?,?,?,?,?,?,?)""", [(*row, now, now) for row in rows]).rowcount
