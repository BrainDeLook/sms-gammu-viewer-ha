"""Home Assistant diagnostics. Only expose operational counters and flags."""
from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant

from .const import DOMAIN


async def async_get_config_entry_diagnostics(hass: HomeAssistant, entry: ConfigEntry) -> dict:
    coordinator = hass.data.get(DOMAIN, {}).get(entry.entry_id)
    if coordinator is None:
        return {"loaded": False}
    return {
        "loaded": True,
        "poll_interval_seconds": coordinator._interval,
        "modem_ok": coordinator._modem_ok,
        "consecutive_errors": coordinator._error_streak,
        "status_cached": coordinator.status_cache is not None,
        "collecting": coordinator.collecting,
        "sending": coordinator.send_in_progress,
        "calling": coordinator.call_in_progress,
        "tasks": {
            name: task is not None and not task.done()
            for name, task in (("poll", coordinator._task), ("status", coordinator._status_task),
                               ("schedule", coordinator._queue_task))
        },
        "database": await hass.async_add_executor_job(coordinator.store.diagnostics),
    }
