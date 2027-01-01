"""SIM balance threshold."""
from homeassistant.components.binary_sensor import BinarySensorEntity
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from .const import DOMAIN
from .ussd import SIGNAL


async def async_setup_entry(hass, entry, async_add_entities):
    coord = hass.data[DOMAIN][entry.entry_id]
    async_add_entities([LowBalance(coord), *(
        Connectivity(coord, key, name) for key, name in (
            ("gateway", "SMS Gateway Online"), ("modem", "SMS Modem Online"),
            ("network", "SMS Network Registered"))
    )])


class Connectivity(BinarySensorEntity):
    _attr_should_poll = False
    _attr_device_class = "connectivity"

    def __init__(self, coord, key, name):
        self.ops = coord.ops
        self.key = key
        self._attr_name = name
        self._attr_unique_id = f"{coord.entry.entry_id}_connection_{key}"

    async def async_added_to_hass(self):
        from .operations import SIGNAL as changed
        self.async_on_remove(async_dispatcher_connect(self.hass, changed, self.async_write_ha_state))

    @property
    def is_on(self):
        return self.ops.status[self.key]


class LowBalance(BinarySensorEntity):
    _attr_name = "SMS Low Balance"
    _attr_should_poll = False
    _attr_device_class = "problem"

    def __init__(self, coord):
        self.monitor = coord.ussd
        self._attr_unique_id = f"{coord.entry.entry_id}_low_balance"

    async def async_added_to_hass(self):
        self.async_on_remove(async_dispatcher_connect(self.hass, SIGNAL, self.async_write_ha_state))

    @property
    def is_on(self):
        value = self.monitor.reading.get("value")
        return None if value is None else value < self.monitor.options["threshold"]
