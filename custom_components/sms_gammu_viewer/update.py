"""Expose the catalog independently of HACS."""
from datetime import timedelta
import time

from homeassistant.components.update import UpdateEntity, UpdateEntityFeature
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from .const import DOMAIN
from .logo_updates import SIGNAL

SCAN_INTERVAL = timedelta(hours=24)


async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([CatalogUpdate(hass.data[DOMAIN][entry.entry_id])])


class CatalogUpdate(UpdateEntity):
    _attr_name = "SMS Brand Logos"
    _attr_supported_features = UpdateEntityFeature.INSTALL

    def __init__(self, coord):
        self.catalog = coord.logos
        self._attr_unique_id = coord.entry.entry_id + "_catalog"

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        self.async_on_remove(async_dispatcher_connect(self.hass, SIGNAL, self.async_write_ha_state))

        self.async_schedule_update_ha_state(True)

    def version_is_newer(self, latest_version: str, installed_version: str) -> bool:
        # Content hashes have no numeric ordering.
        return latest_version != installed_version

    @property
    def installed_version(self):
        return self.catalog.version[:12]

    @property
    def latest_version(self):
        return self.catalog.info.get("latest",self.catalog.version)[:12]

    async def async_update(self):
        if time.time() - self.catalog.info["checked"] > 23*3600:
            await self.catalog.manage("install" if self.catalog.info["auto"] else "check")

    async def async_install(self, version, backup, **kwargs):
        await self.catalog.manage("install")
