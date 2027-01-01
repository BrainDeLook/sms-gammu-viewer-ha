"""SMS Gammu Viewer — нативная панель для Home Assistant."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import inspect
import json
import logging
import re
import sqlite3
import tempfile
import time
from functools import partial
from urllib.parse import urlparse, quote
from datetime import datetime, timedelta
from pathlib import Path

import aiohttp
from aiohttp import web

from homeassistant.components import websocket_api
from homeassistant.components.frontend import (
    add_extra_js_url,
    async_register_built_in_panel,
    async_remove_panel,
    remove_extra_js_url,
)
from homeassistant.components.http import KEY_HASS_USER, HomeAssistantView, StaticPathConfig
from homeassistant.components.http.auth import async_sign_path
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.network import NoURLAvailableError, get_url

from .const import (
    CONF_CALL_DEVICE,
    CONF_COLLECT_EMPTY_MAX,
    CONF_LANGUAGE,
    CONF_LINK_PREVIEW_MODE,
    DEFAULT_LINK_PREVIEW_MODE,
    CONF_SHOW_PANEL,
    CONF_SHOW_SIDEBAR_BADGE,
    CONF_USE_BRAND_LOGOS,
    BRAND_CATALOG_URL,
    DEFAULT_USE_BRAND_LOGOS,
    DEFAULT_LANGUAGE,
    DEFAULT_SHOW_PANEL,
    DEFAULT_SHOW_SIDEBAR_BADGE,
    CONF_COLLECT_INTERVAL,
    CONF_NOTIFY_TARGETS,
    CONF_NOTIFY_IMAGES,
    CONF_POLL_INTERVAL,
    DB_FILENAME,
    DEFAULT_COLLECT_EMPTY_MAX,
    DEFAULT_COLLECT_INTERVAL,
    DEFAULT_POLL_INTERVAL,
    DEFAULT_NOTIFY_IMAGES,
    DOMAIN,
    EVENT_PANEL_UPDATED,
    EVENT_SMS_RECEIVED,
    EVENT_SMS_SENT,
    FRONTEND_PATH,
    NOTIFY_ACTION_REPLY_PREFIX,
    NOTIFY_ACTION_READ_PREFIX,
    PANEL_ICON,
    PANEL_TITLE,
    PANEL_URL,
)
from .gateway import GatewayClient, GatewayOffline
from .raw_sms_pipeline import assemble_raw_parts, parse_raw_gateway_parts
from .sms_pipeline import (
    LogicalSms,
    SnapshotStabilizer,
    parse_gateway_messages,
    parse_lean_queue,
    snapshots_equal,
)
from .store import SmsStore
from .ussd import Ussd, UssdError
from .operations import Operations
from .logo_updates import LogoCatalog, LogoFile

_LOGGER = logging.getLogger(__name__)

_BRAND_CATALOG_CACHE: dict | None = None
_BRAND_CATALOG_CACHE_TS = 0.0
_BRAND_CATALOG_CACHE_TTL = 6 * 60 * 60
STATUS_REFRESH_INTERVAL = 45

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

MODEM_ERROR_RESET_THRESHOLD = 5  # После N ошибок подряд — сброс модема
MODEM_RESET_COOLDOWN = 120       # Пауза после сброса (секунды)


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    hass.data.setdefault(DOMAIN, {})
    _register_sidebar_badge_websocket(hass)
    return True


def _register_sidebar_badge_websocket(hass: HomeAssistant) -> None:
    """Expose the unread count to the authenticated HA frontend."""

    @websocket_api.websocket_command({
        "type": f"{DOMAIN}/sidebar_badge",
    })
    @websocket_api.async_response
    async def websocket_sidebar_badge(
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict,
    ) -> None:
        entries = hass.data.get(DOMAIN, {})
        coord = next(iter(entries.values()), None)
        if coord is None:
            connection.send_result(msg["id"], {"enabled": False, "unread": 0})
            return

        enabled = (
            coord.entry.data.get(
                CONF_SHOW_SIDEBAR_BADGE, DEFAULT_SHOW_SIDEBAR_BADGE
            )
            and coord.entry.data.get(CONF_SHOW_PANEL, DEFAULT_SHOW_PANEL)
        )
        if not enabled:
            connection.send_result(msg["id"], {"enabled": False, "unread": 0})
            return

        try:
            unread = await hass.async_add_executor_job(coord.store.unread_count)
        except Exception as exc:
            _LOGGER.debug("Sidebar badge unread count failed: %s", exc)
            unread = 0
        connection.send_result(
            msg["id"], {"enabled": True, "unread": max(0, int(unread or 0))}
        )

    websocket_api.async_register_command(hass, websocket_sidebar_badge)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    hass.data.setdefault(DOMAIN, {})

    db_path = Path(hass.config.config_dir) / DB_FILENAME
    store = SmsStore(db_path)
    await hass.async_add_executor_job(store.init)

    client = GatewayClient(hass, entry.data)
    coordinator = SmsCoordinator(hass, entry, store, client)
    from homeassistant.helpers.event import async_track_time_interval
    coordinator.ops = Operations(coordinator)
    await coordinator.ops.load()
    entry.async_on_unload(async_track_time_interval(hass, coordinator.ops.poll_calls, timedelta(seconds=3)))
    entry.async_on_unload(async_track_time_interval(hass, coordinator.ops.tick, timedelta(minutes=5)))
    coordinator.logos = LogoCatalog(coordinator)
    await coordinator.logos.load()
    coordinator.ussd = Ussd(coordinator)
    await coordinator.ussd.load()
    entry.async_on_unload(hass.bus.async_listen(EVENT_SMS_RECEIVED, coordinator.ussd.receive_sms))
    entry.async_on_unload(async_track_time_interval(hass, coordinator.ussd.tick, timedelta(minutes=1)))
    hass.data[DOMAIN][entry.entry_id] = coordinator

    is_first = len(hass.data[DOMAIN]) == 1
    if is_first:
        # Карточка и статика регистрируются всегда, панель — по настройке
        await _register_frontend(hass)
        if "config_panel_domain" in inspect.signature(async_register_built_in_panel).parameters:
            version = await _integration_version(hass)
            async_register_built_in_panel(
                hass,
                component_name="custom",
                frontend_url_path=DOMAIN,
                config_panel_domain=DOMAIN,
                require_admin=True,
                config={
                    "entry_id": entry.entry_id,
                    "_panel_custom": {
                        "name": "sms-gammu-settings",
                        "module_url": f"/{PANEL_URL}/{FRONTEND_PATH}/settings.js?v={version}",
                    },
                },
            )
            entry.async_on_unload(partial(async_remove_panel, hass, DOMAIN, warn_if_unknown=False))
        show_panel = entry.data.get(CONF_SHOW_PANEL, DEFAULT_SHOW_PANEL)
        if show_panel:
            await _register_panel(hass)
        await _register_services(hass)

    hass.http.register_view(SmsApiView(hass))
    hass.http.register_view(BrandAssetView(hass))
    hass.http.register_view(LogoFile(hass))
    await coordinator.start()
    await hass.config_entries.async_forward_entry_setups(entry, ["sensor", "cover", "button", "binary_sensor", "update"])
    entry.async_on_unload(entry.add_update_listener(_options_updated))

    # Ответ на SMS прямо из мобильного уведомления: companion-приложение
    # шлёт mobile_app_notification_action с введённым текстом (reply_text)
    async def _on_notification_action(event) -> None:
        action = event.data.get("action")
        if not isinstance(action, str):
            return
        if action.startswith(NOTIFY_ACTION_READ_PREFIX):
            number = action[len(NOTIFY_ACTION_READ_PREFIX):]
            if number:
                await hass.async_add_executor_job(store.mark_read_by_number, number)
                coordinator.push_event("contact_read", {"number": number})
            return
        if not action.startswith(NOTIFY_ACTION_REPLY_PREFIX):
            return
        key = action[len(NOTIFY_ACTION_REPLY_PREFIX):]
        text = event.data.get("reply_text")
        if not isinstance(text, str) or not text.strip() or len(text) > 4096:
            return
        # Resolve the original recipient locally, including pre-upgrade actions.
        recipient = await hass.async_add_executor_job(store.reply_recipient, key)
        if not recipient:
            return
        msg_id, number = recipient
        if await coordinator.send_sms(number, text.strip()):
            await hass.async_add_executor_job(store.mark_read, msg_id)
            coordinator.push_event("message_read", {"id": msg_id})
        else:
            _LOGGER.warning("Gateway did not confirm notification reply for SMS %s", msg_id)

    entry.async_on_unload(
        hass.bus.async_listen("mobile_app_notification_action", _on_notification_action)
    )

    # Прогреваем кеш статуса при старте
    await coordinator.refresh_status_cache()

    _LOGGER.info("SMS Gammu Viewer started: %s", entry.title)
    return True


async def _register_services(hass: HomeAssistant) -> None:
    """Регистрирует sms_gammu_viewer.send_sms и sms_gammu_viewer.call."""
    import voluptuous as vol
    from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
    from homeassistant.helpers import config_validation as cv
    from .dialer import hangup as hangup_call, DialError, validate_phone_number
    from .const import (
        CONF_CALL_DIAL_TIMEOUT, CONF_CALL_DURATION,
        DEFAULT_CALL_DIAL_TIMEOUT, DEFAULT_CALL_DURATION, EVENT_CALL_ENDED,
    )

    def _get_coord():
        entries = hass.data.get(DOMAIN, {})
        if not entries:
            raise ServiceValidationError("Интеграция SMS Gammu Viewer не настроена")
        return next(iter(entries.values()))

    from homeassistant.core import SupportsResponse
    from homeassistant.helpers.service import async_register_admin_service

    async def _handle_ussd(call):
        return await _get_coord().ussd.run(call.data["code"], call.data.get("session"))

    async_register_admin_service(hass, DOMAIN, "ussd", _handle_ussd,
        schema=vol.Schema({vol.Required("code"): cv.string, vol.Optional("session"):cv.string}),
        supports_response=SupportsResponse.OPTIONAL)

    async def _handle_send_sms(call) -> None:
        number = call.data.get("number", "").strip()
        message = call.data.get("message", "").strip()
        if not number:
            raise ServiceValidationError("Поле number обязательно")
        if not message:
            raise ServiceValidationError("Поле message обязательно")

        coord = _get_coord()
        ok = await coord.send_sms(number, message)
        if not ok:
            raise HomeAssistantError(f"Не удалось отправить SMS на {number}")
        _LOGGER.info("SMS %s via send_sms service", "queued" if ok == "queued" else "sent")

    async def _handle_call(call) -> None:
        number = call.data.get("number", "").strip()
        if not number:
            raise ServiceValidationError("Поле number обязательно")

        coord = _get_coord()
        call_device = coord.entry.data.get(CONF_CALL_DEVICE, "").strip()
        if not call_device:
            raise ServiceValidationError("Голосовой порт не настроен в интеграции")

        try:
            validate_phone_number(number)
        except DialError as e:
            raise ServiceValidationError(str(e)) from e

        dial_timeout = coord.entry.data.get(CONF_CALL_DIAL_TIMEOUT, DEFAULT_CALL_DIAL_TIMEOUT)
        call_duration = coord.entry.data.get(CONF_CALL_DURATION, DEFAULT_CALL_DURATION)

        _LOGGER.info("Calling +%s via call service...", number)
        reason = await coord.dial(
            call_device, number,
            dial_timeout_sec=dial_timeout, call_duration_sec=call_duration,
        )
        hass.bus.async_fire(EVENT_CALL_ENDED, {"phone_number": number, "reason": reason.value})
        await hass.async_add_executor_job(coord.store.add_call, number, reason.value)
        coord.push_event("call_ended", {"number": number, "reason": reason.value})
        _LOGGER.info("Call to +%s ended: %s", number, reason.value)

    async def _handle_hangup(call) -> None:
        coord = _get_coord()
        call_device = coord.entry.data.get(CONF_CALL_DEVICE, "").strip()
        if not call_device:
            raise ServiceValidationError("Голосовой порт не настроен в интеграции")
        await hangup_call(call_device)

    hass.services.async_register(
        DOMAIN, "send_sms", _handle_send_sms,
        schema=vol.Schema({
            vol.Required("number"): cv.string,
            vol.Required("message"): cv.string,
        }),
    )

    hass.services.async_register(
        DOMAIN, "call", _handle_call,
        schema=vol.Schema({
            vol.Required("number"): cv.string,
        }),
    )

    hass.services.async_register(DOMAIN, "hangup", _handle_hangup, schema=vol.Schema({}))


async def _options_updated(hass: HomeAssistant, entry: ConfigEntry) -> None:
    # ВАЖНО: НЕ делаем async_reload(entry.entry_id) здесь — это ломает
    # регистрацию sidebar-панели (она привязана к первому запуску setup
    # и не переживает полную перезагрузку entry чисто), вызывая бесконечный
    # цикл "Removing unknown panel" + постоянные рестарты poll loop.
    #
    # Вместо этого перезапускаем координатор (подхватывает poll interval,
    # notify targets и т.д.) И отдельно перегружаем ТОЛЬКО платформы
    # cover/button — это даёт им заново вызвать async_setup_entry с
    # актуальным списком call_entities, без затрагивания панели/сенсора.
    coord = hass.data[DOMAIN].get(entry.entry_id)
    if coord:
        await coord.restart()
        coord.push_event("preview_mode", {"mode": entry.data.get(CONF_LINK_PREVIEW_MODE, DEFAULT_LINK_PREVIEW_MODE)})

    # Обновляем видимость панели в сайдбаре
    show_panel = entry.data.get(CONF_SHOW_PANEL, DEFAULT_SHOW_PANEL)
    try:
        if show_panel:
            await _register_panel(hass)
        else:
            try:
                async_remove_panel(hass, PANEL_URL)
            except KeyError:
                pass
    except Exception as e:
        _LOGGER.warning("Failed to update panel visibility: %s", e)

    try:
        await hass.config_entries.async_unload_platforms(entry, ["cover", "button"])
        await hass.config_entries.async_forward_entry_setups(entry, ["cover", "button"])
    except Exception as e:
        _LOGGER.warning(
            "Failed to reload cover/button platforms after options change: %s. "
            "Restart Home Assistant manually to pick up call entity changes.",
            e,
        )


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    await hass.config_entries.async_unload_platforms(entry, ["sensor", "cover", "button", "binary_sensor", "update"])
    coord = hass.data[DOMAIN].pop(entry.entry_id, None)
    if coord:
        await coord.stop()
    if not hass.data[DOMAIN]:
        try:
            async_remove_panel(hass, PANEL_URL)
        except KeyError:
            pass
        try:
            remove_extra_js_url(hass, await _card_url(hass))
        except (KeyError, ValueError):
            pass
        try:
            remove_extra_js_url(hass, await _sidebar_badge_url(hass))
        except (KeyError, ValueError):
            pass
        hass.data.pop(_FRONTEND_REGISTERED, None)
    return True


async def async_remove_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Интеграцию удалили совсем — подчищаем Lovelace-ресурс карточки,
    иначе на дашбордах останется битая ссылка на несуществующий модуль."""
    try:
        resources = _lovelace_resources(hass)
        if resources is None or not hasattr(resources, "async_delete_item"):
            return
        if not getattr(resources, "loaded", True):
            await resources.async_load()
            resources.loaded = True
        for item in list(resources.async_items()):
            if _is_card_resource(item.get("url") or ""):
                await resources.async_delete_item(item["id"])
                _LOGGER.info("Lovelace resource removed: %s", item.get("url"))
    except Exception as e:
        _LOGGER.debug("Lovelace resource cleanup failed: %s", e)


_FRONTEND_REGISTERED = f"{DOMAIN}_frontend_registered"

# Карточка отдаётся через /api-путь, а не через кастомную статику:
# 1) /api/* гарантированно проходит через любой reverse-proxy / Nabu Casa —
#    иначе бы у пользователя не работал сам HA;
# 2) ответ идёт с Cache-Control: no-cache — WebView companion-приложения
#    обязан ревалидировать файл и не может залипнуть на старой копии.
CARD_JS_BASE = "/api/sms_gammu_viewer_static/card.js"
CARD_FILENAME = "sms-gammu-viewer-card.js"
SIDEBAR_BADGE_FILENAME = "sidebar-badge.js"


class CardJsView(HomeAssistantView):
    """Раздача JS-модуля карточки без авторизации (публичный статический
    ресурс, как /static или /hacsfiles)."""

    url = CARD_JS_BASE
    name = "api:sms_gammu_viewer:card_js"
    requires_auth = False

    async def get(self, request: web.Request) -> web.FileResponse:
        card_path = Path(__file__).parent / FRONTEND_PATH / CARD_FILENAME
        return web.FileResponse(
            card_path,
            headers={
                "Cache-Control": "no-cache, must-revalidate",
                "Content-Type": "application/javascript; charset=utf-8",
            },
        )


def _brand_asset_dir(hass: HomeAssistant) -> Path:
    return Path(hass.config.config_dir) / ".storage" / "sms_gammu_viewer_brand_assets"


def _bundled_brand_dir() -> Path:
    return Path(__file__).parent / FRONTEND_PATH / "brand_assets"


def _bundled_brand_catalog() -> Path:
    return _bundled_brand_dir() / "catalog.json"


def _brand_asset_id(url: str) -> str:
    return hashlib.sha256(url.encode("utf-8")).hexdigest()


def _signed_brand_asset_url(hass: HomeAssistant, path: str) -> str:
    """Allow temporary image access without exposing the asset endpoint."""
    return async_sign_path(hass, path, timedelta(days=7), use_content_user=True)


def _signed_brand_catalog(hass: HomeAssistant, catalog: dict) -> dict:
    """Sign protected assets only; preserve cacheable public catalog URLs."""
    logos = []
    for item in catalog.get("logos", []):
        item = dict(item)
        if (path := item.get("localUrl")) and path.startswith("/api/sms_gammu_viewer_brand/"):
            item["localUrl"] = _signed_brand_asset_url(hass, path)
        logos.append(item)
    return {**catalog, "logos": logos}


def _catalog_local_assets(hass: HomeAssistant, logos: list[dict]) -> list[dict]:
    """Check the whole catalog in one executor job."""
    asset_dir = _brand_asset_dir(hass)
    result = []
    for logo in logos:
        item = dict(logo)
        item.pop("localUrl", None)
        asset_id = _brand_asset_id(item.get("svgUrl") or item.get("pngUrl"))
        if (asset_dir / asset_id).is_file():
            item["localUrl"] = f"/api/sms_gammu_viewer_brand/{asset_id}"
        result.append(item)
    return result


def _bundled_png_source(local_file: str, png_path: Path, force: bool) -> tuple[Path, bool] | None:
    """Resolve paths and check freshness outside the event loop."""
    bundled_dir = _bundled_brand_dir().resolve()
    local_path = (bundled_dir / local_file).resolve()
    if not local_path.is_relative_to(bundled_dir) or not local_path.is_file():
        return None
    refresh = force or not png_path.is_file()
    if not refresh:
        refresh = png_path.stat().st_mtime < local_path.stat().st_mtime
    return local_path, refresh


def _svg_to_png(svg: bytes) -> bytes:
    """Rasterize a catalog SVG for mobile notification attachments."""
    import cairosvg

    return cairosvg.svg2png(bytestring=svg, output_width=512, output_height=512)


def _bundled_brand_entry(source_url: str) -> dict | None:
    """Return the bundled catalog entry matching a public Trace Logos URL."""
    try:
        payload = json.loads(_bundled_brand_catalog().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return next(
        (
            item
            for item in payload.get("logos", [])
            if isinstance(item, dict)
            and source_url in (item.get("svgUrl"), item.get("pngUrl"))
        ),
        None,
    )


class BrandAssetView(HomeAssistantView):
    """Serve only previously downloaded brand assets from local HA storage."""

    url = "/api/sms_gammu_viewer_brand/{asset_id}"
    name = "api:sms_gammu_viewer:brand_asset"
    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def get(self, request: web.Request, asset_id: str) -> web.Response:
        asset_match = re.fullmatch(r"([0-9a-f]{64})(?:\.(?:png|jpe?g|webp|gif))?", asset_id)
        if not asset_match:
            raise web.HTTPNotFound()
        asset_id = asset_match.group(1)
        path = _brand_asset_dir(self.hass) / asset_id
        try:
            body = await self.hass.async_add_executor_job(path.read_bytes)
        except (FileNotFoundError, IsADirectoryError):
            raise web.HTTPNotFound()
        if body.startswith(b"\x89PNG"):
            content_type = "image/png"
        elif body.startswith(b"\xff\xd8"):
            content_type = "image/jpeg"
        elif body.startswith(b"GIF8"):
            content_type = "image/gif"
        elif body.startswith(b"RIFF") and body[8:12] == b"WEBP":
            content_type = "image/webp"
        else:
            content_type = "image/svg+xml"
        return web.Response(
            body=body,
            content_type=content_type,
            headers={"Cache-Control": "private, no-store"},
        )


async def _integration_version(hass: HomeAssistant) -> str:
    from homeassistant.loader import async_get_integration
    integration = await async_get_integration(hass, DOMAIN)
    return str(integration.version)


async def _card_url(hass: HomeAssistant) -> str:
    """URL карточки с версией интеграции — после каждого обновления фронтенд
    видит новый URL и гарантированно перечитывает файл вместо кешированного.
    """
    version = await _integration_version(hass)
    return f"{CARD_JS_BASE}?v={version}"


async def _sidebar_badge_url(hass: HomeAssistant) -> str:
    version = await _integration_version(hass)
    return f"/{PANEL_URL}/{FRONTEND_PATH}/{SIDEBAR_BADGE_FILENAME}?v={version}"


async def _register_frontend(hass: HomeAssistant) -> None:
    """Статика + Lovelace-карточка. Отдельно от панели: карточка должна
    работать и при выключенной панели в сайдбаре.
    """
    if hass.data.get(_FRONTEND_REGISTERED):
        return
    frontend_dir = Path(__file__).parent / FRONTEND_PATH
    try:
        await hass.http.async_register_static_paths([
            StaticPathConfig(
                f"/{PANEL_URL}/{FRONTEND_PATH}",
                str(frontend_dir),
                cache_headers=False,
            ),
            *(
                StaticPathConfig(
                    f"/{PANEL_URL}/settings-{language}.json",
                    str(frontend_dir.parent / source),
                    cache_headers=False,
                )
                for language, source in (("ru", "translations/ru.json"), ("en", "strings.json"))
            ),
        ])
    except Exception as e:
        # Путь уже зарегистрирован (повторный setup без рестарта HA)
        _LOGGER.debug("Static path already registered: %s", e)
    hass.http.register_view(CardJsView())
    card_url = await _card_url(hass)
    # Основной механизм — Lovelace-ресурс (как у HACS): список ресурсов
    # фронтенд запрашивает через websocket при каждой загрузке дашборда,
    # поэтому карточка грузится даже когда приложение держит закешированный
    # index.html. extra_js_url оставляем как fallback для YAML-режима
    # Lovelace, где программная запись ресурсов невозможна.
    add_extra_js_url(hass, card_url)
    add_extra_js_url(hass, await _sidebar_badge_url(hass))
    await _register_card_resource(hass)
    _LOGGER.info("Card frontend registered: %s", card_url)
    hass.data[_FRONTEND_REGISTERED] = True


def _lovelace_resources(hass: HomeAssistant):
    """Коллекция Lovelace-ресурсов (storage-режим) или None."""
    lovelace = hass.data.get("lovelace")
    resources = getattr(lovelace, "resources", None)
    if resources is None and isinstance(lovelace, dict):
        resources = lovelace.get("resources")
    return resources


def _is_card_resource(url: str) -> bool:
    """Любая форма ссылки на нашу карточку: старая статика, /api-путь,
    ручные записи пользователя с произвольным ?v=."""
    base = (url or "").split("?")[0]
    return CARD_FILENAME in base or base == CARD_JS_BASE


async def _register_card_resource(hass: HomeAssistant) -> None:
    """Добавляет/обновляет карточку в Settings → Dashboards → Resources.

    Все прежние варианты записи (старый путь статики, ручные ресурсы)
    мигрируются на актуальный URL, дубликаты удаляются — иначе модуль
    грузится дважды и второй define падает.
    """
    desired = await _card_url(hass)
    try:
        resources = _lovelace_resources(hass)
        if resources is None:
            _LOGGER.warning("Lovelace resources unavailable, card resource not registered")
            return
        if not getattr(resources, "loaded", True):
            await resources.async_load()
            resources.loaded = True
        if not hasattr(resources, "async_create_item"):
            # YAML-режим Lovelace: ресурсы только руками, работает fallback
            # через extra_js_url
            _LOGGER.warning(
                "Lovelace is in YAML mode — add the card resource manually: %s",
                desired,
            )
            return
        found = False
        for item in list(resources.async_items()):
            url = item.get("url") or ""
            if not _is_card_resource(url):
                continue
            if not found:
                found = True
                if url != desired:
                    await resources.async_update_item(item["id"], {"url": desired})
                    _LOGGER.info("Lovelace resource migrated: %s -> %s", url, desired)
                else:
                    _LOGGER.info("Lovelace resource already registered: %s", desired)
            else:
                await resources.async_delete_item(item["id"])
                _LOGGER.info("Duplicate card resource removed: %s", url)
        if not found:
            await resources.async_create_item({"res_type": "module", "url": desired})
            _LOGGER.info("Lovelace resource registered: %s", desired)
    except Exception as e:
        _LOGGER.warning("Could not register Lovelace resource: %s", e)


async def _register_panel(hass: HomeAssistant) -> None:
    await _register_frontend(hass)
    version = await _integration_version(hass)
    try:
        async_remove_panel(hass, PANEL_URL)
    except KeyError:
        pass
    async_register_built_in_panel(
        hass,
        component_name="custom",
        sidebar_title=PANEL_TITLE,
        sidebar_icon=PANEL_ICON,
        frontend_url_path=PANEL_URL,
        config={
            "_panel_custom": {
                "name": "sms-gammu-panel",
                # ?v= — сброс кеша фронтенда при каждом обновлении интеграции
                "module_url": f"/{PANEL_URL}/{FRONTEND_PATH}/panel.js?v={version}",
                # The panel owns its viewport height and safe-area padding.
                # This avoids HA's custom-panel wrapper changing its sizing.
                "handle_safe_area": True,
            }
        },
        require_admin=False,
    )


WAP_PUSH_MARKERS = (
    "application/vnd.wap.mms-message",
    "application/vnd.wap.sic",
    "application/vnd.wap.slc",
    "x-wap-application:mms.ua",
)


def _looks_like_wap_push(text: str) -> bool:
    """Определяет служебные WAP Push / MMS-уведомления (бинарный WBXML),
    которые Gammu иногда отдаёт как сырой текст вместо настоящего SMS.
    """
    if not text:
        return False
    if any(marker in text for marker in WAP_PUSH_MARKERS):
        return True
    # WBXML обычно начинается с управляющих байт \x00-\x1f в большом количестве
    control_chars = sum(1 for c in text[:40] if ord(c) < 9 or 13 < ord(c) < 32)
    return control_chars >= 5


class SmsCoordinator:
    def __init__(self, hass, entry, store, client):
        self.hass = hass
        self.entry = entry
        self.store: SmsStore = store
        self.client: GatewayClient = client
        self._task: asyncio.Task | None = None
        self._queue_task: asyncio.Task | None = None
        self._queue_changed = asyncio.Event()
        self._send_lock = asyncio.Lock()
        self._status_task: asyncio.Task | None = None
        self.collecting = False
        self._error_streak = 0
        self.epoch = str(time.time_ns())
        self._last_event_id = 0
        self._events: list[dict] = []  # Recent panel changes for catch-up after reconnect
        self._last_reset_at: float = 0.0
        self._modem_ok: bool = True
        self._sensor_listeners: list = []
        # Многие модемы делят один процессор между голосовым и SMS-каналом —
        # во время активного звонка опрос /sms может временно не отвечать.
        # call/cover/button сущности выставляют этот флаг перед дозвоном и
        # снимают по завершении, чтобы не тратить циклы опроса впустую.
        self.call_in_progress: bool = False
        self._status_cache: dict | None = None
        # Пока идёт отправка SMS — приостанавливаем опрос модема,
        # чтобы gateway не был занят двумя запросами одновременно
        self.send_in_progress: bool = False
        # Serial-порт не переживает два параллельных звонка — все дозвоны
        # (cover/button/сервис/API) идут через этот lock по очереди
        self.dial_lock = asyncio.Lock()

    @property
    def _interval(self) -> int:
        return self.entry.data.get(CONF_POLL_INTERVAL, DEFAULT_POLL_INTERVAL)

    @property
    def _collect_interval(self) -> int:
        return self.entry.data.get(CONF_COLLECT_INTERVAL, DEFAULT_COLLECT_INTERVAL)

    @property
    def _collect_empty_max(self) -> int:
        return self.entry.data.get(CONF_COLLECT_EMPTY_MAX, DEFAULT_COLLECT_EMPTY_MAX)

    @property
    def _notify_targets(self) -> list[str]:
        return self.entry.data.get(CONF_NOTIFY_TARGETS, [])

    def _notify_images_enabled(self) -> bool:
        return bool(self.entry.data.get(CONF_NOTIFY_IMAGES, DEFAULT_NOTIFY_IMAGES))

    def _sender_brand_png_path(self, number: str) -> tuple[str, Path]:
        asset_id = _brand_asset_id(f"sender:{number}|notification-brand-png")
        return asset_id, _brand_asset_dir(self.hass) / asset_id

    async def _remove_sender_brand_png(self, number: str, source_url: str = "") -> None:
        """Remove the current per-sender PNG and caches made by older builds."""
        _, current_path = self._sender_brand_png_path(number)
        paths = [current_path]
        if source_url:
            selected = await self.hass.async_add_executor_job(
                _bundled_brand_entry, source_url
            )
            local_file = str((selected or {}).get("localFile") or "").strip()
            if local_file:
                legacy_id = _brand_asset_id(
                    "bundled:" + local_file + "|notification-png"
                )
                paths.append(_brand_asset_dir(self.hass) / legacy_id)
            paths.append(
                _brand_asset_dir(self.hass)
                / _brand_asset_id(source_url + "|notification-png")
            )
        for path in paths:
            try:
                await self.hass.async_add_executor_job(path.unlink, True)
            except OSError:
                pass

    async def _cache_bundled_brand_png(
        self, number: str, selected: dict, *, force: bool = False
    ) -> dict | None:
        """Rasterize and persist one sender logo before a notification needs it."""
        local_file = str(selected.get("localFile") or "").strip()
        if not local_file:
            return None
        png_id, png_path = self._sender_brand_png_path(number)
        try:
            digest = selected.get("localUrl","").rsplit("/",1)[-1]
            active = self.logos.files.get(digest)
            if active:
                png_id = _brand_asset_id(number + "|" + digest)
                png_path = _brand_asset_dir(self.hass) / png_id
                source = (active, force or not await self.hass.async_add_executor_job(png_path.is_file))
            else:
                source = await self.hass.async_add_executor_job(
                    _bundled_png_source, local_file, png_path, force
                )
            if source is None:
                return None
            local_path, needs_refresh = source
            if needs_refresh:
                svg_body = await self.hass.async_add_executor_job(local_path.read_bytes)
                try:
                    png_body = await self.hass.async_add_executor_job(_svg_to_png, svg_body)
                except Exception as raster_error:
                    # Some HA installations have cairosvg but no native Cairo
                    # library. Use the same public rasterizer fallback as the
                    # legacy remote-asset path, then persist the result locally.
                    svg_url = str(selected.get("svgUrl") or "").strip()
                    parsed = urlparse(svg_url)
                    if parsed.scheme != "https" or parsed.netloc != "trace-logos.ru":
                        raise raster_error
                    _LOGGER.debug(
                        "Local SVG rasterizer unavailable for %s: %s; using image proxy",
                        local_file,
                        raster_error,
                    )
                    proxy_url = (
                        "https://images.weserv.nl/?url="
                        + quote(svg_url.removeprefix("https://"), safe="")
                        + "&output=png"
                    )
                    timeout = aiohttp.ClientTimeout(total=20)
                    async with aiohttp.ClientSession(timeout=timeout) as session:
                        async with session.get(proxy_url) as response:
                            response.raise_for_status()
                            png_body = await response.read()
                    if not png_body.startswith(b"\x89PNG"):
                        raise ValueError("image proxy did not return PNG")
                await self.hass.async_add_executor_job(
                    partial(png_path.parent.mkdir, parents=True, exist_ok=True)
                )
                await self.hass.async_add_executor_job(png_path.write_bytes, png_body)
            return {
                "url": f"/api/sms_gammu_viewer_brand/{png_id}.png",
                "content_type": "image/png",
            }
        except Exception as error:
            _LOGGER.debug(
                "Could not cache bundled brand SVG for %s (%s): %s",
                number,
                local_file,
                error,
            )
            return None

    @staticmethod
    def _brand_match_text(value: str) -> str:
        return re.sub(
            r"\s+", " ", re.sub(
                r"[«»\"'’.,()\[\]{}_\x11/\\-]+", " ", re.sub(
                    r"\b(?:ru|рф|com|net|org|io|su|me|tv|online)\b", " ",
                    str(value or "").lower(), flags=re.IGNORECASE,
                )
            )
        ).strip()

    async def _notification_brand_image(
        self,
        number: str,
        contact: dict | None,
        *,
        prewarm: bool = False,
    ) -> dict | None:
        """Return a locally persisted image suitable for a mobile attachment.

        A contact photo is preferred over a catalog logo. Contact photos are
        stored as data URLs in the phonebook, so persist the decoded bytes in
        the same local asset store used by brand logos. Mobile attachments
        receive a temporary signed URL when the notification is sent.
        """
        if not self._notify_images_enabled() and not prewarm:
            return None
        # A number becomes a brand only through explicit folder membership.
        # Load separate overrides even when it has no phonebook entry. Keep
        # the phonebook avatar first, including after removal from Brands.
        brand_allowed = True
        if re.match(r"^[+\d\s\-()]+$", number.strip()):
            options = await self.hass.async_add_executor_job(self.store.get_chat_folder_options)
            brand_allowed = number in options["brands_manual"] and number not in options["brands_excluded"]
        avatar = str((contact or {}).get("avatar") or "").strip()
        avatar_match = re.fullmatch(
            r"data:(image/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)",
            avatar,
            flags=re.IGNORECASE,
        )
        if avatar_match:
            try:
                body = base64.b64decode(avatar_match.group(2), validate=True)
                if body:
                    asset_id = _brand_asset_id(avatar)
                    asset_path = _brand_asset_dir(self.hass) / asset_id
                    if not await self.hass.async_add_executor_job(asset_path.is_file):
                        await self.hass.async_add_executor_job(
                            partial(asset_path.parent.mkdir, parents=True, exist_ok=True)
                        )
                        await self.hass.async_add_executor_job(asset_path.write_bytes, body)
                    content_type = avatar_match.group(1).lower()
                    suffix = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif"}[content_type]
                    return {"url": f"/api/sms_gammu_viewer_brand/{asset_id}.{suffix}", "content_type": f"image/{suffix}"}
            except Exception as error:
                _LOGGER.debug("Contact avatar unavailable for notification: %s", error)
        custom_icon = str((contact or {}).get("brand_icon_data") or "").strip()
        if brand_allowed and not custom_icon:
            custom_icon = await self.hass.async_add_executor_job(self.store.get_brand_custom_icon, number)
        if not brand_allowed:
            custom_icon = ""
        custom_match = re.fullmatch(
            r"data:(image/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)",
            custom_icon,
            flags=re.IGNORECASE,
        )
        if custom_match:
            try:
                body = base64.b64decode(custom_match.group(2), validate=True)
                if body:
                    asset_id = _brand_asset_id(custom_icon)
                    asset_path = _brand_asset_dir(self.hass) / asset_id
                    if not await self.hass.async_add_executor_job(asset_path.is_file):
                        await self.hass.async_add_executor_job(
                            partial(asset_path.parent.mkdir, parents=True, exist_ok=True)
                        )
                        await self.hass.async_add_executor_job(asset_path.write_bytes, body)
                    content_type = custom_match.group(1).lower()
                    suffix = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}[content_type]
                    return {"url": f"/api/sms_gammu_viewer_brand/{asset_id}.{suffix}", "content_type": content_type}
            except Exception as error:
                _LOGGER.debug("Custom brand icon unavailable for notification: %s", error)
        if not brand_allowed:
            return None
        source = str((contact or {}).get("brand_logo_url") or "").strip()
        if not source:
            try:
                source = str(
                    await self.hass.async_add_executor_job(
                        self.store.get_brand_logo_override, number
                    )
                    or ""
                ).strip()
            except Exception as error:
                _LOGGER.debug("Could not load manual brand logo override: %s", error)
        logos = self.logos.logos
        selected = next((item for item in logos if source and source in (item.get("svgUrl"), item.get("pngUrl"))), None)
        if selected is None and self.entry.data.get(CONF_USE_BRAND_LOGOS, DEFAULT_USE_BRAND_LOGOS):
            value = str((contact or {}).get("name") or number).strip()
            if value and not re.match(r"^[+\d\s\-()]+$", number.strip()):
                normalized = self._brand_match_text(value)
                selected = next((item for item in logos if normalized and normalized in self._brand_match_text(
                    f"{item.get('name', '')} {item.get('name_en', '')} {item.get('tags', '')}"
                )), None)
        if selected is None:
            return None

        # Prefer PNG for iOS attachments; SVG is valid for the card but not a
        # reliably supported UNNotificationAttachment image type.
        svg_url = str(selected.get("svgUrl") or "").strip()
        # Use only URLs explicitly published by the catalog. Guessing a PNG
        # path causes 404s for assets which are export-only in the web UI.
        variant_pngs = [
            variant.get("pngUrl")
            for variant in (selected.get("variants") or [])
            if isinstance(variant, dict) and variant.get("pngUrl")
        ]
        candidates = [selected.get("pngUrl"), *variant_pngs, svg_url]
        if source and source not in candidates:
            candidates.append(source)
        local_file = str(selected.get("localFile") or "").strip()
        if local_file:
            cached = await self._cache_bundled_brand_png(number, selected)
            if cached:
                _LOGGER.debug("Notification PNG cache ready for %s", number)
                return cached

        for asset_url in candidates:
            if not asset_url:
                continue
            parsed = urlparse(asset_url)
            if parsed.scheme != "https" or parsed.netloc != "trace-logos.ru" or not parsed.path.startswith("/assets/logos/"):
                continue
            asset_id = _brand_asset_id(asset_url)
            asset_path = _brand_asset_dir(self.hass) / asset_id
            try:
                if not await self.hass.async_add_executor_job(asset_path.is_file):
                    timeout = aiohttp.ClientTimeout(total=15)
                    async with aiohttp.ClientSession(timeout=timeout) as session:
                        async with session.get(asset_url) as response:
                            response.raise_for_status()
                            body = await response.read()
                    await self.hass.async_add_executor_job(
                        partial(asset_path.parent.mkdir, parents=True, exist_ok=True)
                    )
                    await self.hass.async_add_executor_job(asset_path.write_bytes, body)
                header = await self.hass.async_add_executor_job(asset_path.read_bytes)
                if header.startswith(b"\x89PNG"):
                    content_type = "image/png"
                elif header.startswith(b"\xff\xd8"):
                    content_type = "image/jpeg"
                elif header.startswith(b"GIF8"):
                    content_type = "image/gif"
                elif header.startswith(b"RIFF") and header[8:12] == b"WEBP":
                    content_type = "image/webp"
                else:
                    # Trace Logos often publishes only SVG. The HA frontend
                    # can render it, but iOS notification attachments cannot.
                    # Rasterize it once and persist the PNG beside the source.
                    if b"<svg" not in header[:2048].lower():
                        continue
                    try:
                        png_id = _brand_asset_id(asset_url + "|notification-png")
                        png_path = _brand_asset_dir(self.hass) / png_id
                        if not await self.hass.async_add_executor_job(png_path.is_file):
                            try:
                                png_body = await self.hass.async_add_executor_job(_svg_to_png, header)
                            except Exception as raster_error:
                                # HA OS may not ship libcairo. Use the public
                                # image proxy as a fallback for these public
                                # catalog assets, then keep the PNG locally.
                                _LOGGER.debug("Local SVG rasterizer unavailable: %s", raster_error)
                                proxy_url = "https://images.weserv.nl/?url=" + asset_url.removeprefix("https://") + "&output=png"
                                timeout = aiohttp.ClientTimeout(total=20)
                                async with aiohttp.ClientSession(timeout=timeout) as session:
                                    async with session.get(proxy_url) as response:
                                        response.raise_for_status()
                                        png_body = await response.read()
                                if not png_body.startswith(b"\x89PNG"):
                                    raise ValueError("image proxy did not return PNG")
                            await self.hass.async_add_executor_job(png_path.write_bytes, png_body)
                        _LOGGER.debug("Notification PNG cache ready for %s", number)
                        return {"url": f"/api/sms_gammu_viewer_brand/{png_id}.png", "content_type": "image/png"}
                    except Exception as error:
                        _LOGGER.debug("Could not rasterize brand SVG (%s): %s", asset_url, error)
                        continue
                suffix = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif"}[content_type]
                return {"url": f"/api/sms_gammu_viewer_brand/{asset_id}.{suffix}", "content_type": f"image/{suffix}"}
            except Exception as error:
                _LOGGER.debug("Notification brand asset unavailable (%s): %s", asset_url, error)
        return None

    def register_sensor_listener(self, callback_fn) -> None:
        self._sensor_listeners.append(callback_fn)

    def unregister_sensor_listener(self, callback_fn) -> None:
        if callback_fn in self._sensor_listeners:
            self._sensor_listeners.remove(callback_fn)

    async def start(self) -> None:
        await self.hass.async_add_executor_job(self.store.recover_scheduled)
        self._task = self.hass.async_create_background_task(
            self._loop(), f"{DOMAIN}_poll"
        )
        self._status_task = self.hass.async_create_background_task(
            self._status_loop(), f"{DOMAIN}_status"
        )

        self._queue_task = self.hass.async_create_background_task(
            self._scheduled_loop(), f"{DOMAIN}_scheduled"
        )

    async def _scheduled_loop(self) -> None:
        run = self.hass.async_add_executor_job
        while True:
            self._queue_changed.clear()
            try:
                due = await run(self.store.next_due)
                if due is None:
                    await self._queue_changed.wait()
                    continue
                if due > time.time():
                    try:
                        await asyncio.wait_for(self._queue_changed.wait(), min(60, due - time.time()))
                    except TimeoutError:
                        pass
                    continue
                for number in await run(self.store.expire_mutes, int(time.time())):
                    self.push_event("contact_muted", {"number": number, "muted": False})
                if self.call_in_progress or self.send_in_progress:
                    await asyncio.sleep(2)
                    continue
                job = await run(self.store.claim_scheduled, int(time.time()))
                if not job:
                    continue
                if job["state"] == "sending":
                    ok = False
                    try:
                        ok = await self.send_sms(job["number"], job["text"], job)
                    except Exception:
                        _LOGGER.exception("Gateway did not confirm scheduled SMS %s", job["id"])
                    finally:
                        if ok != "queued":
                            await run(self.store.finish_scheduled, job["id"], ok)
                self.push_event("queue_changed", {})
            except Exception:
                _LOGGER.exception("Scheduled SMS processing failed")
                await asyncio.sleep(5)

    async def _status_loop(self) -> None:
        """Refresh modem status independently of SMS polling and calls."""
        while True:
            try:
                await asyncio.sleep(STATUS_REFRESH_INTERVAL)
                if not self.call_in_progress and not self.send_in_progress:
                    await self.refresh_status_cache()
            except asyncio.CancelledError:
                raise
            except Exception as error:
                _LOGGER.debug("Status refresh loop error: %s", error)

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None
        if self._queue_task:
            self._queue_task.cancel()
            await asyncio.gather(self._queue_task, return_exceptions=True)
            self._queue_task = None
        if self._status_task:
            self._status_task.cancel()
            try:
                await self._status_task
            except asyncio.CancelledError:
                pass
            self._status_task = None

    async def restart(self) -> None:
        await self.stop()
        self.client = GatewayClient(self.hass, self.entry.data)
        await self.start()

    @property
    def status_cache(self) -> dict | None:
        return self._status_cache

    async def refresh_status_cache(self) -> None:
        """Полное обновление кеша статуса (signal/network/modem/sim/capacity)."""
        try:
            _s, _n, _m, _si, _cap = await asyncio.gather(
                self.client.get_signal(),
                self.client.get_network(),
                self.client.get_modem(),
                self.client.get_sim(),
                self.client.get_sms_capacity(),
                return_exceptions=True,
            )
            self._status_cache = {
                "signal":   None if isinstance(_s,   Exception) else _s,
                "network":  None if isinstance(_n,   Exception) else _n,
                "modem":    None if isinstance(_m,   Exception) else _m,
                "sim":      None if isinstance(_si,  Exception) else _si,
                "capacity": None if isinstance(_cap, Exception) else _cap,
                "call_enabled": bool(self.entry.data.get(CONF_CALL_DEVICE, "").strip()),
                "language":   self.entry.data.get(CONF_LANGUAGE, DEFAULT_LANGUAGE),
                "show_panel": self.entry.data.get(CONF_SHOW_PANEL, DEFAULT_SHOW_PANEL),
                "use_brand_logos": self.entry.data.get(
                    CONF_USE_BRAND_LOGOS, DEFAULT_USE_BRAND_LOGOS
                ),
            }
            await self.ops.observe(self._status_cache["signal"], self._status_cache["network"])
            _LOGGER.debug("Status cache refreshed")
        except Exception as e:
            _LOGGER.debug("Status cache refresh failed: %s", e)

    async def send_sms(self, number: str, text: str, job=None):
        run = self.hass.async_add_executor_job
        async with self._send_lock:
            immediate = job is None
            if immediate:
                job = await run(self.store.start_send, number, text, int(time.time()))
            outcome = False
            try:
                outcome = await self._deliver(number, text, job["operation"])
            except GatewayOffline:
                delay = min(900, 15 * 2 ** min(job["attempts"], 6))
                await run(self.store.defer_send, job["id"], int(time.time()) + delay)
                self._queue_changed.set()
                outcome = "queued"
            finally:
                if immediate:
                    if outcome != "queued":
                        await run(self.store.finish_scheduled, job["id"], outcome)
                    self.push_event("queue_changed", {})
            return outcome

    async def _deliver(self, number, text, operation) -> bool:
        """Отправляет SMS и, при успехе, сохраняет исходящее в историю чата,
        шлёт событие new_message фронтенду и sms_sent в шину HA.
        Используется сервисом send_sms, API панели и ответом из уведомления.
        """
        self.send_in_progress = True
        try:
            ok = await self.client.send_sms(number, text, operation)
        finally:
            self.send_in_progress = False
        if not ok:
            return False
        msg_id = await self.hass.async_add_executor_job(
            self.store.add_outgoing, number, text
        )
        if msg_id:
            self.push_event("new_message", {
                "id": msg_id, "number": number, "text": text,
                "date": datetime.now().isoformat(timespec="seconds"),
                "is_read": 1, "direction": "out",
            })
        self.hass.bus.async_fire(EVENT_SMS_SENT, {"number": number, "message": text})
        return True

    async def dial(self, device_path: str, number: str, *,
                   dial_timeout_sec: int, call_duration_sec: int):
        """Дозвон через общий lock: параллельные звонки выстраиваются
        в очередь вместо одновременного открытия serial-порта.
        hangup намеренно идёт мимо lock — он должен уметь прервать
        текущий звонок.
        """
        from .dialer import dial_number
        async with self.dial_lock:
            self.call_in_progress = True
            try:
                return await dial_number(
                    device_path, number,
                    dial_timeout_sec=dial_timeout_sec,
                    call_duration_sec=call_duration_sec,
                )
            finally:
                self.call_in_progress = False

    def push_event(self, event_type: str, data: dict) -> None:
        self._last_event_id += 1
        self._events.append({
            "id": self._last_event_id,
            "type": event_type,
            "data": data,
        })
        if len(self._events) > 100:
            self._events = self._events[-100:]
        # SMS already triggers sms_received/sms_sent after the journal write.
        # Other changes only need a wake-up, never another copy of user data.
        if event_type != "new_message":
            self.hass.bus.async_fire(EVENT_PANEL_UPDATED, {"id": self._last_event_id})
        for listener in list(self._sensor_listeners):
            try:
                listener(event_type, data)
            except Exception as e:
                _LOGGER.debug("Sensor listener error: %s", e)

    def get_events_since(self, last_id: int) -> list[dict]:
        return [e for e in self._events if e["id"] > last_id]

    async def _loop(self) -> None:
        _LOGGER.debug("Poll loop started, interval=%ss", self._interval)
        while True:
            try:
                await asyncio.sleep(self._interval)
                if self.call_in_progress:
                    _LOGGER.debug("Skipping SMS poll — call in progress")
                    continue
                if self.send_in_progress:
                    _LOGGER.debug("Skipping SMS poll — send in progress")
                    continue

                # The lean gateway owns multipart assembly and exposes a
                # durable logical queue. Only probe raw/legacy endpoints when
                # the v1 API explicitly returns 404; never fall back after a
                # transient v1 error because that could consume the same SMS
                # through two protocols.
                lean_supported, queued_messages = await self._safe_get_lean()
                if lean_supported:
                    if queued_messages:
                        await self._collect_lean(queued_messages)
                else:
                    raw_supported, raw_messages = await self._safe_get_raw()
                    if raw_supported:
                        if raw_messages:
                            await self._collect_raw(raw_messages)
                    else:
                        messages = await self._safe_get_all()
                        if messages:
                            self._error_streak = 0
                            await self._collect(messages)
                        elif messages is not None:
                            self._error_streak = 0
            except asyncio.CancelledError:
                raise
            except Exception as e:
                _LOGGER.error("Poll loop error: %s", e)

    async def _collect_lean(self, payload: list[dict]) -> None:
        """Persist and acknowledge immutable messages from the durable queue."""
        queued = parse_lean_queue(payload)
        if len(queued) != len(payload):
            _LOGGER.error(
                "Lean gateway returned %d invalid queue item(s)",
                len(payload) - len(queued),
            )
        for item in queued:
            stored = await self._save_logical_sms(item.message)
            if not stored:
                _LOGGER.error(
                    "Lean SMS was not confirmed in SQLite; leaving queue id=%s",
                    item.id,
                )
                continue
            try:
                acknowledged = await self.client.acknowledge_queued_message(
                    item.id
                )
            except Exception as error:
                await self._record_modem_failure("acknowledge_queued_message", error)
                continue
            if not acknowledged:
                _LOGGER.warning("Lean SMS queue ACK was rejected: id=%s", item.id)
            else:
                _LOGGER.info("Lean SMS queue ACK completed: id=%s", item.id[:12])

    async def _collect_raw(self, payload: list[dict]) -> None:
        """Persist proven raw-part assemblies, then ACK exact modem records."""
        parts = parse_raw_gateway_parts(payload)
        result = assemble_raw_parts(parts)

        if result.pending:
            _LOGGER.info(
                "Raw SMS: waiting for %d incomplete physical part(s)",
                len(result.pending),
            )
        if result.ambiguous:
            quarantined = [
                {
                    "fingerprint": part.fingerprint,
                    "location": part.location,
                    "number": part.number,
                    "reference": part.reference,
                    "sequence": part.sequence,
                    "total": part.total,
                    "date": part.date,
                }
                for part in result.ambiguous
            ]
            await self.hass.async_add_executor_job(
                self.store.quarantine_raw_parts, quarantined, "ambiguous"
            )
            await self.hass.async_add_executor_job(self.store.prune_raw_quarantine, 30)
            _LOGGER.error(
                "Raw SMS: quarantined %d ambiguous physical part(s); "
                "nothing will be joined or deleted",
                len(result.ambiguous),
            )

        for assembled in result.complete:
            stored = await self._save_logical_sms(
                LogicalSms(
                    number=assembled.number,
                    text=assembled.text,
                    date=assembled.date,
                )
            )
            if not stored:
                _LOGGER.error(
                    "Raw SMS was not confirmed in SQLite; leaving modem "
                    "locations untouched: %s",
                    assembled.locations,
                )
                continue
            try:
                acknowledged = await self.client.acknowledge_raw_sms(
                    assembled.locations, assembled.fingerprints
                )
            except Exception as error:
                await self._record_modem_failure("acknowledge_raw_sms", error)
                _LOGGER.exception(
                    "Raw SMS persisted but modem ACK request failed; locations=%s",
                    assembled.locations,
                )
                continue
            if not acknowledged:
                _LOGGER.warning(
                    "Raw SMS persisted but modem ACK was incomplete; the next "
                    "poll will safely deduplicate it"
                )

    async def _collect(self, first_batch: list[dict]) -> None:
        """Consume logical messages without re-linking Gammu's output.

        ``sms-gammu-gateway`` already runs ``gammu.LinkSMS`` and returns one
        REST item per logical message.  We keep those items independent, wait
        for either explicit ``Complete`` metadata or a stable snapshot, then
        pop and save each message atomically through ``/sms/getsms``.
        """
        self.collecting = True
        try:
            batch = first_batch
            while batch:
                stable, disappeared = await self._wait_for_stable_snapshot(batch)
                if not stable:
                    return

                if disappeared:
                    # Another gateway consumer removed the records. We cannot
                    # prove that the last observed text was complete, so do
                    # not persist or notify with a potentially truncated SMS.
                    _LOGGER.warning(
                        "SMS disappeared from gateway while collecting; "
                        "discarding an unconfirmed snapshot (%d logical messages)",
                        len(stable),
                    )
                    return

                _LOGGER.info(
                    "SMS snapshot stable: consuming %d logical message(s)",
                    len(stable),
                )
                # Pop exactly the number of messages in the confirmed snapshot.
                # The gateway deletes the physical Locations belonging to the
                # returned logical message inside the same request.
                for _ in range(len(stable)):
                    popped = await self.client.pop_first_sms()
                    if not popped:
                        _LOGGER.warning("Gateway returned no SMS while popping snapshot")
                        break
                    parsed = parse_gateway_messages([popped])
                    if parsed:
                        await self._save_logical_sms(parsed[0])

                # A message may have arrived while the confirmed snapshot was
                # being consumed. Process the remainder as a new snapshot.
                remainder = await self._safe_get_all()
                if not remainder:
                    return
                batch = remainder
        finally:
            self.collecting = False

    async def _wait_for_stable_snapshot(
        self, first_batch: list[dict]
    ) -> tuple[tuple[LogicalSms, ...], bool]:
        """Return a confirmed snapshot and whether it vanished externally."""
        stabilizer = SnapshotStabilizer(self._collect_empty_max)
        raw_messages = first_batch

        while True:
            messages = parse_gateway_messages(raw_messages)
            observation = stabilizer.observe(messages)
            if observation.ready:
                # Always confirm once more, even when the gateway explicitly
                # reports Complete=true, to close the read/delete race window.
                confirmation_raw = await self._safe_get_all()
                if confirmation_raw is None:
                    await asyncio.sleep(self._collect_interval)
                    continue
                confirmation = parse_gateway_messages(confirmation_raw)
                if not confirmation:
                    return observation.messages, True
                confirmed = stabilizer.observe(confirmation)
                if confirmed.ready and snapshots_equal(
                    observation.messages, confirmation
                ):
                    return confirmation, False
                raw_messages = confirmation_raw
                continue

            await asyncio.sleep(self._collect_interval)
            await self._wait_for_modem_idle()
            next_raw = await self._safe_get_all()
            if next_raw is None:
                continue
            if not next_raw:
                return stabilizer.last, True
            raw_messages = next_raw

    async def _wait_for_modem_idle(self) -> None:
        """Pause collection while another operation owns the modem."""
        if self.call_in_progress or self.send_in_progress:
            _LOGGER.debug("Collect: pausing for call/send operation")
        while self.call_in_progress or self.send_in_progress:
            await asyncio.sleep(1)

    async def _save_logical_sms(self, message: LogicalSms) -> bool:
        """Persist one already-linked gateway message without heuristically appending."""
        # Use the exact sender key that SmsStore persists when building
        # notification links; modem-provided alpha names may contain whitespace.
        number = self.store._sanitize_number(message.number)
        text = message.text
        if _looks_like_wap_push(text):
            text = "📎 Входящий MMS (не поддерживается)"
        date = message.date
        msg_id = await self.hass.async_add_executor_job(
            self.store.add, number, text, date
        )
        if not msg_id:
            stored = await self.hass.async_add_executor_job(
                self.store.contains, number, text, date
            )
            if stored:
                _LOGGER.debug("Ignoring already stored SMS from %s at %s", number, date)
            return stored
        if await self.hass.async_add_executor_job(self.store.is_blocked, number):
            self.push_event("spam_changed", {})
            return True
        self.push_event("new_message", {
            "id": msg_id, "number": number,
            "text": text, "date": date, "is_read": 0
        })
        self.hass.bus.async_fire(EVENT_SMS_RECEIVED, {
            "number": number, "text": text, "date": date,
        })
        await self._notify(number, text, msg_id)
        return True

    async def _safe_get_all(self) -> list[dict] | None:
        try:
            result = await self.client.get_all_sms()
            self._mark_modem_connected()
            return result
        except Exception as e:
            await self._record_modem_failure("get_all_sms", e)
            return None

    async def _safe_get_raw(self) -> tuple[bool, list[dict] | None]:
        """Return (API supported, payload); never fall back after raw API errors."""
        try:
            result = await self.client.get_raw_sms_parts()
            if result is None:
                return False, None
            self._mark_modem_connected()
            return True, result
        except Exception as e:
            await self._record_modem_failure("get_raw_sms_parts", e)
            return True, None

    async def _safe_get_lean(self) -> tuple[bool, list[dict] | None]:
        """Return (API supported, payload) without unsafe protocol fallback."""
        try:
            result = await self.client.get_queued_messages()
            if result is None:
                return False, None
            self._mark_modem_connected()
            return True, result
        except Exception as error:
            await self._record_modem_failure("get_queued_messages", error)
            return True, None

    def _mark_modem_connected(self) -> None:
        if not self._modem_ok:
            self._modem_ok = True
            self.push_event("modem_status", {"ok": True})
            _LOGGER.info("Modem connection restored")
        self._error_streak = 0

    async def _record_modem_failure(self, operation: str, error: Exception) -> None:
        import time

        self._error_streak += 1
        self._modem_ok = False
        _LOGGER.warning(
            "%s failed (%d/%d): %s",
            operation, self._error_streak, MODEM_ERROR_RESET_THRESHOLD, error,
        )
        self.push_event("modem_status", {
            "ok": False,
            "error": str(error),
            "streak": self._error_streak,
        })

        now = time.monotonic()
        if (self._error_streak >= MODEM_ERROR_RESET_THRESHOLD
                and now - self._last_reset_at > MODEM_RESET_COOLDOWN):
            _LOGGER.warning("Too many errors — resetting modem")
            self._last_reset_at = now
            try:
                await self.client.reset_modem()
                self._error_streak = 0
                _LOGGER.info("Modem reset command sent")
                await asyncio.sleep(15)
            except Exception as reset_error:
                _LOGGER.error("Modem reset failed: %s", reset_error)

    async def _notify(self, number: str, text: str, msg_id: int) -> None:
        targets = self._notify_targets
        if not targets:
            return
        try:
            if await self.hass.async_add_executor_job(self.store.is_muted, number):
                _LOGGER.debug("Skipping notification: %s is muted", number)
                return
        except Exception as e:
            _LOGGER.debug("is_muted check failed: %s", e)

        # Имя из телефонной книги если есть, иначе сам номер/alphaTag
        contact = None
        try:
            contact = await self.hass.async_add_executor_job(self.store.get_contact, number)
            display_name = contact["name"] if contact else number
        except Exception:
            display_name = number
        display_name = self.store._display_sender_name(display_name)

        notification_image = await self._notification_brand_image(number, contact)
        attachment_url = None
        if notification_image:
            try:
                base_url = get_url(self.hass, prefer_external=True)
            except NoURLAvailableError:
                _LOGGER.warning("Notification image omitted: no Home Assistant URL is configured")
            else:
                # iOS appends relative attachment URLs as path components,
                # escaping '?' in signed paths and producing a 404. Absolute
                # URLs retain authSig and need no Companion auth header.
                attachment_url = base_url.rstrip("/") + _signed_brand_asset_url(
                    self.hass, notification_image["url"]
                )

        preview = text if len(text) <= 150 else text[:150] + "…"

        # Уникальный тег по отправителю — SMS от разных номеров не заменяют друг друга,
        # от одного — заменяются (показывается только последнее)
        safe_tag = "".join(c for c in number if c.isalnum())
        notif_tag = f"sms_gammu_{safe_tag}"

        lang = self.entry.data.get(CONF_LANGUAGE, DEFAULT_LANGUAGE)
        reply_title = "Ответить" if lang == "ru" else "Reply"
        open_title = "Открыть чат" if lang == "ru" else "Open chat"
        read_title = "Пометить прочитанным" if lang == "ru" else "Mark as read"

        actions = []
        # Поле ответа показываем только для настоящих номеров — на alpha-tag
        # ("Bank", "Gov" и т.п.) отправить SMS всё равно нельзя
        if re.fullmatch(r"\+?[0-9]{1,15}", number):
            actions.append({
                "action": f"{NOTIFY_ACTION_REPLY_PREFIX}id:{msg_id}:{number}",
                "title": reply_title,
                "behavior": "textInput",
                "authenticationRequired": False,
                "textInputButtonTitle": "Отправить" if lang == "ru" else "Send",
                "textInputPlaceholder": "SMS",
            })
        actions.append({
            "action": "URI",
            "title": open_title,
            "uri": f"/sms-viewer?chat={quote(number, safe='')}",
        })
        actions.append({
            "action": f"{NOTIFY_ACTION_READ_PREFIX}{number}",
            "title": read_title,
            "authenticationRequired": True,
        })

        for target in targets:
            parts = target.split(".", 1)
            if len(parts) != 2:
                continue
            notification_data = {
                "url": f"/sms-viewer?chat={quote(number, safe='')}",
                "clickAction": f"/sms-viewer?chat={quote(number, safe='')}",
                "tag": notif_tag,
                "group": "sms_gammu_viewer",
                "actions": actions,
            }
            # Attachments are understood by the Home Assistant mobile_app
            # notifier. Keep other notify targets byte-for-byte compatible.
            if attachment_url and parts[0] == "notify" and parts[1].startswith("mobile_app_"):
                attachment_type = {
                    "image/png": "png",
                    "image/jpeg": "jpeg",
                    "image/gif": "gif",
                    "image/webp": "webp",
                }.get(notification_image["content_type"])
                notification_data["attachment"] = {
                    "url": attachment_url,
                }
                # Companion's attachment.content-type is a file extension,
                # not an HTTP MIME type. Supplying "image/png" makes iOS
                # report "Unrecognized attachment file type" even when the
                # endpoint serves a valid PNG.
                if attachment_type:
                    notification_data["attachment"]["content-type"] = attachment_type
            try:
                await self.hass.services.async_call(
                    parts[0], parts[1],
                    {
                        "title": f"SMS: {display_name}",
                        "message": preview,
                        "data": notification_data,
                    },
                    blocking=False,
                )
            except Exception as e:
                _LOGGER.warning("Notify %s failed: %s", target, e)


class SmsApiView(HomeAssistantView):
    url = "/api/sms_gammu_viewer/{action:.*}"
    name = "api:sms_gammu_viewer"
    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._preview_slots = asyncio.Semaphore(3)
        self._backup_lock = asyncio.Lock()

    def _coord(self) -> SmsCoordinator | None:
        entries = self.hass.data.get(DOMAIN, {})
        return next(iter(entries.values())) if entries else None

    @staticmethod
    def _parse_int(value: str) -> int | None:
        """id из URL: None вместо ValueError (иначе мусор в URL даёт 500)."""
        try:
            return int(value)
        except ValueError:
            return None

    async def _database_transfer(self, request: web.Request, coord: SmsCoordinator,
                                 action: str) -> web.StreamResponse:
        if not request[KEY_HASS_USER].is_admin:
            return self._error("Administrator required", 403)
        if self._backup_lock.locked():
            return self._error("Another transfer is running", 409)
        run = self.hass.async_add_executor_job
        store = coord.store
        async with self._backup_lock:
            folder = await run(tempfile.TemporaryDirectory)
            path = Path(folder.name) / "sms.db"
            try:
                if action == "restore":
                    if request.headers.get("X-SMS-Restore") != "replace":
                        return self._error("Confirmation required", 400)
                    stream = await run(path.open, "wb")
                    size = 0
                    try:
                        async for chunk in request.content.iter_chunked(262144):
                            size += len(chunk)
                            if size > 512 * 1024 * 1024:
                                return self._error("Database too large", 413)
                            await run(stream.write, chunk)
                    finally:
                        await run(stream.close)
                    if coord.collecting or coord.send_in_progress or coord.call_in_progress:
                        return self._error("Modem busy", 409)
                    try:
                        await run(store.restore_snapshot, path)
                    except (ValueError, sqlite3.DatabaseError, OverflowError):
                        return self._error("Invalid or incompatible backup", 400)
                    coord._queue_changed.set()
                    coord._events.clear()
                    coord.push_event("database_restored", {})
                    return self._json({"ok": True})
                if action == "backup_previous":
                    path = store.recovery_path
                    if not await run(path.is_file):
                        return self._error("No previous database", 404)
                else:
                    await run(store.snapshot, path)
                response = web.StreamResponse(headers={
                    "Content-Type": "application/octet-stream",
                    "Content-Disposition": 'attachment; filename="sms-gammu-viewer.db"',
                    "Cache-Control": "no-store",
                })
                response.content_length = (await run(path.stat)).st_size
                stream = await run(path.open, "rb")
                try:
                    await response.prepare(request)
                    while chunk := await run(stream.read, 262144):
                        await response.write(chunk)
                    await response.write_eof()
                finally:
                    await run(stream.close)
                return response
            finally:
                await run(folder.cleanup)

    async def _wallpaper(self, request: web.Request, store: SmsStore) -> web.Response:
        user = request[KEY_HASS_USER]
        number = request.query.get("number")
        if number is not None and not 1 <= len(number) <= 128:
            return self._error("Invalid sender", 400)
        default = "wallpaper:default"
        key = f"wallpaper:{user.id}:{number}" if number else default
        run = self.hass.async_add_executor_job
        if request.method == "POST":
            if not number and not user.is_admin:
                return self._error("Administrator required", 403)
            try:
                payload = await request.json()
            except ValueError:
                return self._error("Invalid JSON", 400)
            value = payload.get("value") if isinstance(payload, dict) else None
            if not isinstance(value, str) or len(value) > 400_000:
                return self._error("Invalid wallpaper", 400)
            if value.startswith("data:image/jpeg;base64,"):
                try:
                    image = base64.b64decode(value.split(",", 1)[1], validate=True)
                except ValueError:
                    return self._error("Invalid image", 400)
                if not image.startswith(b"\xff\xd8\xff") or not image.endswith(b"\xff\xd9"):
                    return self._error("Invalid JPEG", 400)
            elif value not in ("theme", "lagoon", "dusk", "forest", "sand", "iris", "dots") and not (
                number and value == "inherit"
            ) and not re.fullmatch(r"#[a-fA-F0-9]{6}", value):
                return self._error("Invalid wallpaper", 400)
            await run(store.set_setting, key, value)
            return self._json({"ok": True})

        value = await run(store.get_setting, key) or ("inherit" if number else "theme")
        shared = None
        if number and (value == "inherit" or "preview" in request.query):
            shared = await run(store.get_setting, default) or "theme"
        return web.json_response({"value": value, "default": shared},
                                 headers={"Cache-Control": "no-store"})

    async def get(self, request: web.Request, action: str) -> web.Response:
        coord = self._coord()
        if not coord:
            return self._error("Not configured", 503)
        store = coord.store

        if action in ("system", "spam", "saved_backup"):
            if not request[KEY_HASS_USER].is_admin:
                return self._error("Administrator required", 403)
            ops = coord.ops
            run = self.hass.async_add_executor_job
            if action == "system":
                return self._json(dict(options=ops.options, status=ops.status, calls=ops.call_status,
                                       backups=await run(ops.backups), removed=ops.state.get("removed", 0)))
            if action == "spam":
                return self._json(await run(store.spam))
            name = request.query.get("name")
            if name not in await run(ops.backups):
                return self._error("Backup not found", 404)
            return web.FileResponse(ops.directory / name, headers={
                "Content-Disposition": 'attachment; filename="sms-gammu-viewer.db"', "Cache-Control":"no-store"})

        if action == "wallpaper":
            return await self._wallpaper(request, store)

        if action == "ussd":
            if not request[KEY_HASS_USER].is_admin:
                return self._error("Administrator required", 403)
            u = coord.ussd
            return self._json(dict(options=u.options, reading=u.reading, history=u.history))
        if action in ("backup", "backup_previous"):
            return await self._database_transfer(request, coord, action)

        if action == "scheduled":
            return self._json(await self.hass.async_add_executor_job(store.scheduled))

        if action == "contacts":
            data = await self.hass.async_add_executor_job(store.get_contacts)
            return self._json(data)

        if action == "chat_folders":
            data = await self.hass.async_add_executor_job(store.get_chat_folders)
            return self._json(data)

        if action == "chat_folder_options":
            data = await self.hass.async_add_executor_job(store.get_chat_folder_options)
            return self._json(data)

        if action == "save_chat_folders":
            try:
                body = await request.json()
            except Exception:
                return self._error("Invalid JSON", 400)
            folders = body.get("folders") if isinstance(body, dict) else None
            if not isinstance(folders, list) or len(folders) > 100:
                return self._error("Invalid folders", 400)
            normalized = []
            for folder in folders:
                if not isinstance(folder, dict):
                    return self._error("Invalid folder", 400)
                folder_id = str(folder.get("id") or "").strip()
                name = str(folder.get("name") or "").strip()
                icon = str(folder.get("icon") or "").strip()
                numbers = folder.get("numbers") or []
                if (
                    not folder_id or len(folder_id) > 64
                    or not name or len(name) > 80
                    or len(icon) > 8
                    or not isinstance(numbers, list) or len(numbers) > 1000
                ):
                    return self._error("Invalid folder fields", 400)
                clean_numbers = []
                for number in numbers:
                    number = str(number or "").strip()
                    if number and len(number) <= 64 and number not in clean_numbers:
                        clean_numbers.append(number)
                normalized.append({
                    "id": folder_id,
                    "name": name,
                    "icon": icon,
                    "numbers": clean_numbers,
                })
            await self.hass.async_add_executor_job(store.set_chat_folders, normalized)
            return self._json(normalized)

        if action.startswith("messages/"):
            from urllib.parse import unquote as _uq
            number = _uq(action[len("messages/"):])
            view = request.query.get("view")
            if await self.hass.async_add_executor_job(store.is_blocked, number):
                if view != "spam" or not request[KEY_HASS_USER].is_admin:
                    return self._json([])
            if view == "spam":
                return self._json(await self.hass.async_add_executor_job(store.get_by_number,number))
            if view in ("index", "preview"):
                return self._json(await self.hass.async_add_executor_job(
                    store.history_index, number, view == "preview"
                ))
            data = await self.hass.async_add_executor_job(store.get_messages_with_starred, number)
            return self._json(data)

        if action == "messages":
            data = await self.hass.async_add_executor_job(store.get_all)
            return self._json(data)

        if action == "db_stats":
            import os
            db_path = store._path
            db_size = await self.hass.async_add_executor_job(
                lambda: os.path.getsize(db_path) if os.path.exists(db_path) else 0
            )
            msg_count = await self.hass.async_add_executor_job(store.get_message_count)
            return self._json({
                "db_size": db_size,
                "msg_count": msg_count,
                "has_previous": await self.hass.async_add_executor_job(store.recovery_path.is_file),
            })

        if action == "status":
            mode = coord.entry.data.get(CONF_LINK_PREVIEW_MODE, DEFAULT_LINK_PREVIEW_MODE)
            unread = await self.hass.async_add_executor_job(store.unread_count)
            sim_phone_number = await self.hass.async_add_executor_job(
                store.get_setting, "sim_phone_number"
            )
            cache = coord.status_cache
            if cache is not None:
                # Обновляем кеш в фоне, отвечаем сразу из текущего
                self.hass.async_create_task(coord.refresh_status_cache())
                return self._json({
                    "signal":        cache.get("signal"),
                    "network":       cache.get("network"),
                    "modem":         cache.get("modem"),
                    "sim":           cache.get("sim"),
                    "capacity":      cache.get("capacity"),
                    "unread":        unread,
                    "sim_phone_number": sim_phone_number,
                    "collecting":    coord.collecting,
                    "error_streak":  coord._error_streak,
                    "call_enabled":  cache.get("call_enabled"),
                    "language":      cache.get("language"),
                    "show_panel":    cache.get("show_panel"),
                    "link_preview_mode": mode,
                    "use_brand_logos": cache.get("use_brand_logos", False),
                    "poll_interval_hint": coord._interval,
                    "cached": True,
                })
            # Кеша нет — первый запрос, ждём
            signal  = await coord.client.get_signal()
            network = await coord.client.get_network()
            modem   = await coord.client.get_modem()
            sim     = await coord.client.get_sim()
            capacity = await coord.client.get_sms_capacity()
            unread  = await self.hass.async_add_executor_job(store.unread_count)
            sim_phone_number = await self.hass.async_add_executor_job(
                store.get_setting, "sim_phone_number"
            )
            return self._json({
                "signal": signal,
                "network": network,
                "modem": modem,
                "sim": sim,
                "capacity": capacity,
                "unread": unread,
                "collecting": coord.collecting,
                "error_streak": coord._error_streak,
                "call_enabled": bool(coord.entry.data.get("call_device", "").strip()),
                "sim_phone_number": sim_phone_number,
                "language": coord.entry.data.get("language", "ru"),
                "link_preview_mode": mode,
                "use_brand_logos": bool(coord.entry.data.get(CONF_USE_BRAND_LOGOS, DEFAULT_USE_BRAND_LOGOS)),
            })

        if action == "brand_catalog":
            return self._json({"logos":coord.logos.logos})

        if action == "logo_update":
            return self._json(coord.logos.status())

        if action == "brand_asset":
            asset_url = request.rel_url.query.get("url", "")
            parsed = urlparse(asset_url)
            if (
                parsed.scheme != "https"
                or parsed.netloc != "trace-logos.ru"
                or not parsed.path.startswith("/assets/logos/")
            ):
                return self._error("Invalid brand asset URL", 400)
            try:
                asset_id = _brand_asset_id(asset_url)
                asset_dir = _brand_asset_dir(self.hass)
                asset_path = asset_dir / asset_id
                if await self.hass.async_add_executor_job(asset_path.is_file):
                    return self._json({"url": _signed_brand_asset_url(self.hass, f"/api/sms_gammu_viewer_brand/{asset_id}")})
                timeout = aiohttp.ClientTimeout(total=15)
                async with aiohttp.ClientSession(timeout=timeout) as session:
                    async with session.get(asset_url) as response:
                        response.raise_for_status()
                        body = await response.read()
                        content_type = response.headers.get("Content-Type", "image/svg+xml").split(";", 1)[0]
                await self.hass.async_add_executor_job(
                    partial(asset_dir.mkdir, parents=True, exist_ok=True)
                )
                await self.hass.async_add_executor_job(asset_path.write_bytes, body)
                _LOGGER.info("Stored Trace Logo locally: %s", asset_id)
                return self._json({"url": _signed_brand_asset_url(self.hass, f"/api/sms_gammu_viewer_brand/{asset_id}")})
            except Exception as err:
                _LOGGER.debug("Trace Logo asset unavailable (%s): %s", asset_url, err)
                return self._error("Brand asset unavailable", 502)

        if action == "poll_interval":
            return self._json({"interval": coord._interval})

        if action == "call_history":
            data = await self.hass.async_add_executor_job(store.get_call_history)
            return self._json(data)

        if action == "phonebook":
            data = await self.hass.async_add_executor_job(store.get_all_contacts)
            return self._json(data)

        if action.startswith("phonebook/"):
            from urllib.parse import unquote as _uq
            number = _uq(action[len("phonebook/"):])
            data = await self.hass.async_add_executor_job(store.get_contact, number)
            if data is None:
                return self._error("Contact not found", 404)
            return self._json(data)

        if action == "check_call_port":
            call_device = coord.entry.data.get("call_device", "").strip()
            from .dialer import check_port
            result = await check_port(call_device)
            return self._json(result)

        if action.startswith("events"):
            last_id = self._parse_int(request.rel_url.query.get("since", "0")) or 0
            cursor_only = request.rel_url.query.get("cursor_only") == "1"
            events = [] if cursor_only else coord.get_events_since(last_id)
            return self._json({
                "events": events,
                "last_id": coord._last_event_id,
                "panel_push": True,
                "epoch": coord.epoch,
            })

        if action.startswith("export/"):
            from .transfers import transcript, vcard
            fmt = action[len("export/"):]
            run = self.hass.async_add_executor_job
            number = request.query.get("number")
            if not number and not request[KEY_HASS_USER].is_admin:
                return self._error("Administrator required",403)
            if fmt == "vcf" and not number:
                body = await run(lambda: vcard(store.get_all_contacts()))
                mime = "text/vcard"
            elif fmt in ("csv","html"):
                if number and await run(store.is_blocked,number):
                    return self._error("Blocked",403)
                body = await run(lambda: transcript(store.get_by_number(number) if number else
                                                    list(reversed(store.get_all())),fmt))
                mime = "text/csv" if fmt=="csv" else "text/html"
            elif fmt == "json" and not number:
                body = await run(lambda: json.dumps(store.get_all(),ensure_ascii=False,indent=2).encode())
                mime = "application/json"
            else:
                return self._error("Unknown format",400)
            return web.Response(body=body, content_type=mime, headers={"Cache-Control":"no-store",
                "Content-Disposition": f'attachment; filename="sms_export.{fmt}"'})

        return self._error("Unknown action", 404)

    async def post(self, request: web.Request, action: str) -> web.Response:
        coord = self._coord()
        if not coord:
            return self._error("Not configured", 503)
        store = coord.store

        if action in ("system","snapshot","restore_saved","block","import_vcard","bulk","lookup","calendar","links","contact_changes"):
            import voluptuous as vol
            from .transfers import parse_vcard
            if action not in ("lookup","calendar","links","bulk","contact_changes") and not request[KEY_HASS_USER].is_admin:
                return self._error("Administrator required", 403)
            ops = coord.ops
            run = self.hass.async_add_executor_job
            sender = vol.All(str, vol.Length(min=1,max=128))
            try:
                payload = await request.json()
                if not isinstance(payload, dict):
                    raise ValueError
                if action == "system":
                    await ops.configure(payload)
                elif action == "snapshot":
                    async with ops.lock:
                        await run(ops.backup)
                elif action == "restore_saved":
                    name = payload.get("name")
                    async with ops.lock, self._backup_lock:
                        if payload.get("confirm") != "replace" or name not in await run(ops.backups):
                            return self._error("Invalid restore request", 400)
                        if coord.collecting or coord.send_in_progress or coord.call_in_progress:
                            return self._error("Modem busy",409)
                        await run(store.restore_snapshot, ops.directory / name)
                        coord._queue_changed.set()
                        coord._events.clear()
                        coord.push_event("database_restored", {})
                elif action == "block":
                    number = sender(payload.get("number"))
                    blocked = vol.Schema(bool)(payload.get("blocked"))
                    await run(store.block,number,blocked)
                    coord._events.clear()
                    coord.push_event("database_restored", {})
                elif action == "import_vcard":
                    contents = vol.All(str,vol.Length(max=1_000_000))(payload.get("text"))
                    rows = await run(parse_vcard,contents)
                    count = await run(store.import_contacts,rows)
                    coord.push_event("contact_saved", {})
                    return self._json({"count":count,"skipped":len(rows)-count})
                elif action == "bulk":
                    mode = vol.In(("delete","archive","unarchive","folder"))(payload.get("mode"))
                    numbers = vol.All([sender],vol.Length(min=1,max=1000))(payload.get("numbers"))
                    if mode == "delete" and not request[KEY_HASS_USER].is_admin:
                        if set(numbers).intersection(row["number"] for row in await run(store.spam)):
                            return self._error("Blocked",403)
                    await run(store.bulk,mode,numbers,payload.get("folder"),payload.get("source"))
                    coord.push_event("database_restored", {})
                elif action == "contact_changes":
                    numbers = vol.All([sender],vol.Length(min=1,max=100))(payload.get("numbers"))
                    return self._json(await run(store.get_contacts,-1,numbers))
                elif action == "lookup":
                    query = vol.All(str,vol.Length(max=300))(payload.get("query",""))
                    day = vol.All(str,vol.Match(r"^(?:\d{4}-\d\d-\d\d)?\Z"))(payload.get("day",""))
                    offset = vol.All(int,vol.Range(min=0,max=10000000))(payload.get("offset",0))
                    return self._json(await run(store.search,query,day,offset))
                else:
                    number = sender(payload.get("number"))
                    if await run(store.is_blocked,number):
                        return self._error("Blocked",403)
                    if action == "calendar":
                        return self._json(await run(store.calendar,number))
                    cursor = vol.All(int,vol.Range(min=1,max=2**63-1))(payload.get("cursor",2**63-1))
                    return self._json(await run(store.links_page,number,cursor))
                return self._json({"ok": True})
            except (ValueError,vol.Invalid,sqlite3.DatabaseError,OverflowError):
                return self._error("Invalid data or incompatible backup",400)

        if action == "wallpaper":
            return await self._wallpaper(request, store)

        if action == "logo_update":
            if not request[KEY_HASS_USER].is_admin:
                return self._error("Administrator required",403)
            payload = await request.json()
            command = payload.get("action") if isinstance(payload,dict) else None
            if command not in ("check","install","restore","enable","disable"):
                return self._error("Invalid catalog action",400)
            try:
                return self._json(await coord.logos.manage(command))
            except (ValueError, KeyError, OSError, aiohttp.ClientError) as err:
                _LOGGER.warning("Logo update failed: %s", err)
                return self._error("Logo update failed",502)
        if action == "brand_match":
            data = await request.json()
            if not isinstance(data,dict):
                return self._error("Invalid senders",400)
            names, urls = data.get("names"),data.get("urls")
            if any(not isinstance(items,list) or len(items)>1000 or
                   any(not isinstance(x,str) or len(x)>1024 for x in items) for items in (names,urls)):
                return self._error("Invalid senders",400)
            return self._json(await self.hass.async_add_executor_job(coord.logos.match,names,urls))
        if action in ("ussd", "balance", "ussd_settings"):
            import voluptuous as vol
            from homeassistant.exceptions import HomeAssistantError
            if not request[KEY_HASS_USER].is_admin:
                return self._error("Administrator required", 403)
            try:
                payload = await request.json()
                if not isinstance(payload, dict):
                    return self._error("Invalid request",400)
                if action == "ussd_settings":
                    await coord.ussd.configure(payload)
                    return self._json({"ok":True})
                if action == "balance":
                    reply = await coord.ussd.run()
                    return self._json(reply if reply.get("status") == "PendingSms" else coord.ussd.reading)
                args = vol.Schema({vol.Required("code"): str, vol.Optional("session"): str})(payload)
                return self._json(await coord.ussd.run(**args))
            except (ValueError,vol.Invalid):
                return self._error("Invalid USSD settings",400)
            except UssdError as err:
                return self._error(str(err), err.status)
            except HomeAssistantError as err:
                return self._error(str(err),503)
        if action == "restore":
            return await self._database_transfer(request, coord, action)

        if action in {"history_page", "history_search", "read_through"}:
            try:
                payload = await request.json()
            except ValueError:
                return self._error("Invalid JSON", 400)
            number = payload.get("number") if isinstance(payload, dict) else None
            if not isinstance(number, str) or not number or len(number) > 128:
                return self._error("Invalid sender", 400)
            run = self.hass.async_add_executor_job
            if await run(store.is_blocked, number):
                return self._error("Blocked",403)
            if action == "history_search":
                query = payload.get("query")
                if not isinstance(query, str) or not 1 <= len(query) <= 512:
                    return self._error("Invalid query", 400)
                return self._json(await run(store.history_search, number, query))
            if action == "read_through":
                last = payload.get("last")
                if type(last) is not int or not 0 < last < 2**63:
                    return self._error("Invalid last id", 400)
                await run(store.read_through, number, last)
                coord.push_event("contact_read", {"number": number, "last": last})
                return self._json({"ok": True})
            ids = payload.get("ids")
            if (not isinstance(ids, list) or not 1 <= len(ids) <= 96
                    or any(type(i) is not int or not 0 < i < 2**63 for i in ids)):
                return self._error("Invalid page", 400)
            return self._json(await run(store.history_page, number, ids))

        if action == "link_preview":
            from .link_preview import fetch_preview

            try:
                payload = await request.json()
            except ValueError:
                return self._error("Invalid JSON", 400)
            mode = coord.entry.data.get(CONF_LINK_PREVIEW_MODE, DEFAULT_LINK_PREVIEW_MODE)
            if mode == "off" or (mode != "auto" and isinstance(payload, dict) and payload.get("automatic")):
                return self._error("Preview disabled", 403)
            url = payload.get("url") if isinstance(payload, dict) else None
            if not isinstance(url, str) or not 1 <= len(url) <= 2048:
                return self._error("Invalid URL", 400)
            if self._preview_slots.locked():
                return self._error("Preview busy", 429)
            async with self._preview_slots:
                preview = await fetch_preview(url)
            if not preview:
                return self._error("Preview unavailable", 422)
            response = self._json(preview)
            response.headers["Cache-Control"] = "no-store"
            return response

        if action == "save_chat_folder_options":
            try:
                body = await request.json()
            except Exception:
                return self._error("Invalid JSON", 400)
            if not isinstance(body, dict):
                return self._error("Invalid options", 400)
            # ``brands_enabled`` used to be the single switch for both
            # system folders.  Keep that request shape working by applying
            # its value to People when the new independent key is omitted.
            # For a modern partial update, an omitted key keeps its current
            # value instead of unexpectedly disabling the other folder.
            current = await self.hass.async_add_executor_job(store.get_chat_folder_options)
            has_legacy_brands = "brands_enabled" in body
            has_people = "people_enabled" in body
            brands_enabled = (
                bool(body.get("brands_enabled"))
                if has_legacy_brands
                else bool(current.get("brands_enabled", False))
            )
            people_enabled = (
                bool(body.get("people_enabled"))
                if has_people
                else (brands_enabled if has_legacy_brands else bool(current.get("people_enabled", False)))
            )
            clean = {
                "show_all": bool(body.get("show_all", current.get("show_all", True))),
                "people_enabled": people_enabled,
                "brands_enabled": brands_enabled,
            }
            for key in ("brands_manual", "brands_excluded", "people_manual", "people_excluded"):
                values = body.get(key) or []
                if not isinstance(values, list) or len(values) > 1000:
                    return self._error("Invalid folder numbers", 400)
                clean[key] = list(dict.fromkeys(str(value).strip() for value in values if str(value).strip() and len(str(value).strip()) <= 64))
            order = body.get("folder_order") or []
            if not isinstance(order, list) or len(order) > 200:
                return self._error("Invalid folder order", 400)
            clean["folder_order"] = list(dict.fromkeys(str(value).strip() for value in order if str(value).strip() and len(str(value).strip()) <= 64))
            await self.hass.async_add_executor_job(store.set_chat_folder_options, clean)
            return self._json(clean)

        if action == "save_chat_folders":
            try:
                body = await request.json()
            except Exception:
                return self._error("Invalid JSON", 400)
            folders = body.get("folders") if isinstance(body, dict) else None
            if not isinstance(folders, list) or len(folders) > 100:
                return self._error("Invalid folders", 400)
            normalized = []
            for folder in folders:
                if not isinstance(folder, dict):
                    return self._error("Invalid folder", 400)
                folder_id = str(folder.get("id") or "").strip()
                name = str(folder.get("name") or "").strip()
                icon = str(folder.get("icon") or "").strip()
                numbers = folder.get("numbers") or []
                if (not folder_id or len(folder_id) > 64 or not name or len(name) > 80
                        or len(icon) > 8 or not isinstance(numbers, list) or len(numbers) > 1000):
                    return self._error("Invalid folder fields", 400)
                clean_numbers = []
                for number in numbers:
                    number = str(number or "").strip()
                    if number and len(number) <= 64 and number not in clean_numbers:
                        clean_numbers.append(number)
                rule = folder.get("rule", "")
                if folder_id in {"archive", "people", "brands", "all"} or not isinstance(rule, str) or len(rule) > 256:
                    return self._error("Invalid folder rule or id", 400)
                normalized.append({"id": folder_id, "name": name, "icon": icon, "numbers": clean_numbers, "rule": rule.strip()})
            await self.hass.async_add_executor_job(store.set_chat_folders, normalized)
            return self._json(normalized)

        if action == "retry_sms":
            body = await request.json()
            if not isinstance(body, dict) or type(body.get("id")) is not int:
                return self._error("Invalid job", 400)
            if not await self.hass.async_add_executor_job(store.retry_send, body["id"], int(time.time())):
                return self._error("Job not available", 409)
            coord._queue_changed.set()
            coord.push_event("queue_changed", {})
            return self._json({"ok":True})
        if action in {"schedule", "cancel_scheduled", "archive", "mute_for", "delete_selected"}:
            try:
                body = await request.json()
            except ValueError:
                return self._error("Invalid JSON", 400)
            if not isinstance(body, dict):
                return self._error("Invalid body", 400)
            run = self.hass.async_add_executor_job
            if action == "cancel_scheduled":
                job_id = body.get("id")
                if type(job_id) is not int or not 0 < job_id < 2**63:
                    return self._error("Invalid id", 400)
                if not await run(store.cancel_scheduled, job_id):
                    return self._error("SMS already processed or sending", 409)
                coord._queue_changed.set()
                coord.push_event("queue_changed", {})
                return self._json({"ok": True})
            number = body.get("number")
            if not isinstance(number, str) or not number.strip() or len(number) > 128:
                return self._error("Invalid number", 400)
            if action == "schedule":
                text, due = body.get("text"), body.get("due")
                now = int(time.time())
                if (not isinstance(text, str) or not text.strip() or len(text) > 4096
                        or type(due) is not int or not now < due <= now + 366 * 86400
                        or not number.removeprefix("+").isascii() or not number.removeprefix("+").isdigit()):
                    return self._error("Invalid recipient, text or date", 400)
                job_id = await run(store.schedule, number, text.strip(), due)
                coord._queue_changed.set()
                coord.push_event("queue_changed", {})
                return self._json({"ok": True, "id": job_id})
            if action == "archive":
                enabled = body.get("enabled")
                if type(enabled) is not bool:
                    return self._error("Invalid archive flag", 400)
                await run(store.archive, number, enabled)
                coord.push_event("contact_archived", {"number": number})
            elif action == "mute_for":
                seconds = body.get("seconds")
                if type(seconds) is not int or seconds not in (3600, 28800, 86400, 604800):
                    return self._error("Invalid duration", 400)
                await run(store.mute, number, int(time.time()) + seconds)
                coord._queue_changed.set()
                coord.push_event("contact_muted", {"number": number, "muted": True})
            else:
                ids = body.get("ids")
                if (not isinstance(ids, list) or not ids or len(ids) > 50000
                        or any(type(i) is not int or not 0 < i < 2**63 for i in ids)):
                    return self._error("Invalid message ids", 400)
                count = await run(store.delete_selected, number, ids)
                coord.push_event("message_deleted", {"number": number, "ids": ids if len(ids) <= 500 else None})
                return self._json({"ok": True, "count": count})
            return self._json({"ok": True})

        if action.startswith("read/"):
            msg_id = self._parse_int(action[len("read/"):])
            if msg_id is None:
                return self._error("Invalid message id", 400)
            await self.hass.async_add_executor_job(store.mark_read, msg_id)
            coord.push_event("message_read", {"id": msg_id})
            return self._json({"ok": True})

        if action == "clear_storage":
            await self.hass.async_add_executor_job(store.clear_all)
            coord._queue_changed.set()
            coord.push_event("queue_changed", {})
            return self._json({"ok": True})

        if action.startswith("mark_read/"):
            from urllib.parse import unquote as _uq
            number = _uq(action[len("mark_read/"):])
            await self.hass.async_add_executor_job(store.mark_read_by_number, number)
            coord.push_event("contact_read", {"number": number})
            return self._json({"ok": True})

        if action.startswith("mark_unread/"):
            from urllib.parse import unquote as _uq
            number = _uq(action[len("mark_unread/"):])
            changed = await self.hass.async_add_executor_job(store.mark_unread_by_number, number)
            if changed:
                coord.push_event("contact_unread", {"number": number})
            return self._json({"ok": True, "changed": changed})

        if action.startswith("star/"):
            msg_id = self._parse_int(action[len("star/"):])
            if msg_id is None:
                return self._error("Invalid message id", 400)
            await self.hass.async_add_executor_job(store.star_message, msg_id)
            coord.push_event("message_changed", {"id": msg_id})
            return self._json({"ok": True})

        if action.startswith("unstar/"):
            msg_id = self._parse_int(action[len("unstar/"):])
            if msg_id is None:
                return self._error("Invalid message id", 400)
            await self.hass.async_add_executor_job(store.unstar_message, msg_id)
            coord.push_event("message_changed", {"id": msg_id})
            return self._json({"ok": True})

        if action.startswith("pin_message/"):
            msg_id = self._parse_int(action[len("pin_message/"):])
            if msg_id is None:
                return self._error("Invalid message id", 400)
            await self.hass.async_add_executor_job(store.pin_message, msg_id)
            coord.push_event("message_changed", {"id": msg_id})
            return self._json({"ok": True})

        if action.startswith("unpin_message/"):
            msg_id = self._parse_int(action[len("unpin_message/"):])
            if msg_id is None:
                return self._error("Invalid message id", 400)
            await self.hass.async_add_executor_job(store.unpin_message, msg_id)
            coord.push_event("message_changed", {"id": msg_id})
            return self._json({"ok": True})

        if action.startswith("pin/"):
            from urllib.parse import unquote as _uq
            number = _uq(action[len("pin/"):])
            await self.hass.async_add_executor_job(store.pin_number, number)
            coord.push_event("contact_pinned", {"number":number})
            return self._json({"ok": True})

        if action.startswith("unpin/"):
            from urllib.parse import unquote as _uq
            number = _uq(action[len("unpin/"):])
            await self.hass.async_add_executor_job(store.unpin_number, number)
            coord.push_event("contact_pinned", {"number":number})
            return self._json({"ok": True})

        if action.startswith("delete/"):
            msg_id = self._parse_int(action[len("delete/"):])
            if msg_id is None:
                return self._error("Invalid message id", 400)
            await self.hass.async_add_executor_job(store.delete, msg_id)
            coord.push_event("message_deleted", {"id": msg_id})
            return self._json({"ok": True})

        if action.startswith("delete_contact/"):
            number = action[len("delete_contact/"):]
            await self.hass.async_add_executor_job(store.delete_by_number, number)
            coord.push_event("contact_deleted", {"number": number})
            return self._json({"ok": True})

        if action.startswith("mute/"):
            number = action[len("mute/"):]
            await self.hass.async_add_executor_job(store.mute, number)
            coord.push_event("contact_muted", {"number": number, "muted": True})
            return self._json({"ok": True, "muted": True})

        if action.startswith("unmute/"):
            number = action[len("unmute/"):]
            await self.hass.async_add_executor_job(store.unmute, number)
            coord.push_event("contact_muted", {"number": number, "muted": False})
            return self._json({"ok": True, "muted": False})

        if action == "send":
            try:
                body = await request.json()
            except Exception:
                return self._error("Invalid JSON", 400)
            number = body.get("number", "").strip()
            text   = body.get("text", "").strip()
            if not number or not text:
                return self._error("number and text required", 400)
            ok = await coord.send_sms(number, text)
            return self._json({"ok": bool(ok), "queued": ok == "queued", "unknown": not ok})

        if action.startswith("call/"):
            number = action[len("call/"):]
            call_device = coord.entry.data.get("call_device", "").strip()
            if not call_device:
                return self._error("Call device not configured", 503)
            from .dialer import DialError, validate_phone_number
            from .const import (
                CONF_CALL_DIAL_TIMEOUT, CONF_CALL_DURATION,
                DEFAULT_CALL_DIAL_TIMEOUT, DEFAULT_CALL_DURATION,
            )
            try:
                validate_phone_number(number)
            except DialError as e:
                return self._error(str(e), 400)

            dial_timeout = coord.entry.data.get(CONF_CALL_DIAL_TIMEOUT, DEFAULT_CALL_DIAL_TIMEOUT)
            call_duration = coord.entry.data.get(CONF_CALL_DURATION, DEFAULT_CALL_DURATION)

            async def _do_call():
                reason = await coord.dial(
                    call_device, number,
                    dial_timeout_sec=dial_timeout, call_duration_sec=call_duration,
                )
                await self.hass.async_add_executor_job(
                    coord.store.add_call, number, reason.value
                )
                coord.push_event("call_ended", {"number": number, "reason": reason.value})

            self.hass.async_create_task(_do_call())
            return self._json({"ok": True, "calling": True})

        if action == "hangup":
            call_device = coord.entry.data.get("call_device", "").strip()
            if not call_device:
                return self._error("Call device not configured", 503)
            from .dialer import hangup as hangup_call
            ok = await hangup_call(call_device)
            return self._json({"ok": ok})

        if action.startswith("delete_call/"):
            call_id = self._parse_int(action[len("delete_call/"):])
            if call_id is None:
                return self._error("Invalid call id", 400)
            await self.hass.async_add_executor_job(store.delete_call, call_id)
            return self._json({"ok": True})

        if action == "clear_call_history":
            await self.hass.async_add_executor_job(store.clear_call_history)
            return self._json({"ok": True})

        if action == "set_sim_phone_number":
            try:
                body = await request.json()
            except Exception:
                return self._error("Invalid JSON", 400)
            number = (body.get("number") or "").strip()
            await self.hass.async_add_executor_job(
                store.set_setting, "sim_phone_number", number
            )
            return self._json({"ok": True, "number": number})

        if action == "brand_logo_override":
            try:
                body = await request.json()
            except Exception:
                return self._error("Invalid JSON", 400)
            number = str(body.get("number") or "").strip()
            source_url = str(body.get("url") or "").strip()
            if not number or len(number) > 64:
                return self._error("invalid sender", 400)
            if source_url:
                parsed = urlparse(source_url)
                if (
                    parsed.scheme != "https"
                    or parsed.netloc != "trace-logos.ru"
                    or not parsed.path.startswith("/assets/logos/")
                    or len(source_url) > 1000
                ):
                    return self._error("Invalid brand asset URL", 400)
            previous_url = await self.hass.async_add_executor_job(
                store.get_brand_logo_override, number
            )
            previous_custom = await self.hass.async_add_executor_job(
                store.get_brand_custom_icon, number
            )
            await self.hass.async_add_executor_job(
                store.set_brand_logo_override, number, source_url
            )
            if previous_custom:
                await self.hass.async_add_executor_job(store.set_brand_custom_icon, number, "")
            if previous_url != source_url:
                await coord._remove_sender_brand_png(number, previous_url)
                if source_url:
                    # Use exactly the notification conversion path here, but
                    # run it before the first message so the mobile app gets
                    # an already cached PNG. This also handles catalog and
                    # remote fallback assets consistently.
                    await coord._notification_brand_image(
                        number,
                        {"number": number, "brand_logo_url": source_url},
                        prewarm=True,
                    )
            coord.push_event(
                "brand_logo_changed", {"number": number, "custom": bool(source_url)}
            )
            return self._json({"ok": True, "number": number, "url": source_url})

        if action == "brand_icon_override":
            try:
                body = await request.json()
            except Exception:
                return self._error("Invalid JSON", 400)
            number = str(body.get("number") or "").strip()
            data_url = str(body.get("data") or "").strip()
            if not number or len(number) > 64:
                return self._error("invalid sender", 400)
            if data_url:
                match = re.fullmatch(
                    r"data:(image/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)",
                    data_url,
                    flags=re.IGNORECASE,
                )
                if not match or len(data_url) > 350000:
                    return self._error("Invalid brand icon", 400)
                try:
                    decoded = base64.b64decode(match.group(2), validate=True)
                except Exception:
                    return self._error("Invalid brand icon", 400)
                if not decoded or len(decoded) > 260000:
                    return self._error("Invalid brand icon", 400)
            previous_custom = await self.hass.async_add_executor_job(store.get_brand_custom_icon, number)
            await self.hass.async_add_executor_job(store.set_brand_custom_icon, number, data_url)
            if previous_custom and previous_custom != data_url:
                await coord._remove_sender_brand_png(number, previous_custom)
            if data_url:
                await coord._notification_brand_image(number, {"number": number, "brand_icon_data": data_url}, prewarm=True)
            coord.push_event("brand_logo_changed", {"number": number, "custom": bool(data_url)})
            return self._json({"ok": True, "number": number, "custom": bool(data_url)})

        if action == "add_contact":
            try:
                body = await request.json()
            except Exception:
                return self._error("Invalid JSON", 400)
            number = (body.get("number") or "").strip()
            name = (body.get("name") or "").strip()
            label = (body.get("label") or "").strip()
            email = (body.get("email") or "").strip()
            company = (body.get("company") or "").strip()
            birthday = (body.get("birthday") or "").strip()
            notes = (body.get("notes") or "").strip()
            custom_methods = body.get("custom_methods") or []
            if not isinstance(custom_methods, list) or len(custom_methods) > 20:
                return self._error("invalid custom methods", 400)
            normalized_methods = []
            for method in custom_methods:
                if not isinstance(method, dict):
                    return self._error("invalid custom method", 400)
                method_name = str(method.get("method") or "").strip()
                method_value = str(method.get("value") or "").strip()
                if not method_name and not method_value:
                    continue
                if not method_name or not method_value or len(method_name) > 80 or len(method_value) > 500:
                    return self._error("invalid custom method", 400)
                normalized_methods.append({"method": method_name, "value": method_value})
            # ``None`` означает «оставить существующее фото», пустая строка —
            # удалить его. Фронтенд заранее уменьшает фото до 512 px.
            avatar = body.get("avatar") if "avatar" in body else None
            if not number:
                return self._error("number required", 400)
            if not name:
                return self._error("name required", 400)
            if len(number) > 64 or len(name) > 120:
                return self._error("contact field too long", 400)
            if any(len(value) > limit for value, limit in (
                (label, 80), (email, 254), (company, 120),
                (birthday, 10), (notes, 4000),
            )):
                return self._error("contact field too long", 400)
            if avatar is not None:
                if not isinstance(avatar, str):
                    return self._error("invalid avatar", 400)
                if avatar and not avatar.startswith(("data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,")):
                    return self._error("invalid avatar format", 400)
                if len(avatar) > 350_000:
                    return self._error("avatar too large", 413)
            old_contact = await self.hass.async_add_executor_job(
                store.get_contact, number
            )
            old_avatar = str((old_contact or {}).get("avatar") or "")
            await self.hass.async_add_executor_job(
                store.add_contact, number, name, label, email, company,
                birthday, notes, avatar,
                normalized_methods,
            )
            if avatar is not None and old_avatar and old_avatar != avatar:
                old_asset = _brand_asset_dir(self.hass) / _brand_asset_id(old_avatar)
                await self.hass.async_add_executor_job(
                    partial(old_asset.unlink, missing_ok=True)
                )
                _LOGGER.debug("Removed replaced contact avatar asset: %s", old_asset.name)
            contact = await self.hass.async_add_executor_job(store.get_contact, number)
            coord.push_event("contact_saved", {"number": number, "name": name})
            return self._json({"ok": True, "contact": contact})

        if action.startswith("delete_phonebook_contact/"):
            from urllib.parse import unquote as _uq
            number = _uq(action[len("delete_phonebook_contact/"):])
            await self.hass.async_add_executor_job(store.delete_contact, number)
            coord.push_event("contact_deleted_pb", {"number": number})
            return self._json({"ok": True})

        if action == "poll_now":
            if not coord.collecting:
                async def _manual():
                    msgs = await coord._safe_get_all()
                    if msgs:
                        await coord._collect(msgs)
                self.hass.async_create_task(_manual())
            return self._json({"ok": True, "collecting": coord.collecting})

        if action == "reset_modem":
            try:
                result = await coord.client.reset_modem()
                return self._json({"ok": True, "result": result})
            except Exception as e:
                return self._error(str(e), 500)

        return self._error("Unknown action", 404)

    def _json(self, data) -> web.Response:
        return web.Response(
            text=json.dumps(data, ensure_ascii=False, default=str),
            content_type="application/json",
        )

    def _error(self, msg: str, status: int = 400) -> web.Response:
        return web.Response(
            text=json.dumps({"error": msg}),
            status=status,
            content_type="application/json",
        )






























