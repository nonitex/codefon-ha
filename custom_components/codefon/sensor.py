"""The line's state (idle, ringing, talking: which flat, since when) and the event list."""

from __future__ import annotations

import logging
from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import CodefonConfigEntry
from .api import CodefonError, async_get_recent
from .const import CONF_DEVICE_ID, CONF_TOKEN, STATES
from .entity import CodefonEntity

_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(
    hass: HomeAssistant, entry: CodefonConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    client, device_id = entry.runtime_data.client, entry.data[CONF_DEVICE_ID]
    async_add_entities([CodefonStateSensor(client, device_id), CodefonRecentSensor(client, device_id, entry.data[CONF_TOKEN])])


class CodefonStateSensor(CodefonEntity, SensorEntity):
    _attr_device_class = SensorDeviceClass.ENUM
    _attr_options = STATES

    def __init__(self, client, device_id: str) -> None:
        super().__init__(client, device_id, "state")

    @property
    def native_value(self) -> str | None:
        state = self.client.state.get("state")
        return state if state in STATES else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        s = self.client.state
        flat = s.get("flat")
        names = (self.client.hello or {}).get("names", {})
        # answered_by: "logger" (picked up through this device) or "handset" (the flat's telephone).
        attrs: dict[str, Any] = {"flat": flat, "since": s.get("since"), "answered_by": s.get("by")}
        if flat is not None and str(flat) in names:
            attrs["name"] = names[str(flat)]
        return attrs

    def handle_message(self, kind: str, msg: dict[str, Any]) -> None:
        if kind in ("state", "hello"):
            self.async_write_ha_state()


class CodefonRecentSensor(CodefonEntity, SensorEntity):
    """The newest finished calls (at most 50, newest first) in the "events"
    attribute, the number of all stored ones as the state: the same as the
    MQTT "Eseménylista" (firmware/mqtt.h, "recent"), for the dashboards.
    Fetched again whenever the device says the list changed, and after a
    reconnect."""

    _attr_icon = "mdi:format-list-bulleted"
    # 50 calls are several KB: kept out of the recorder's history.
    _unrecorded_attributes = frozenset({"events"})

    def __init__(self, client, device_id: str, token: str) -> None:
        super().__init__(client, device_id, "recent")
        self._token = token
        self._data: dict[str, Any] = {}
        self._fetching = False
        self._again = False

    @property
    def native_value(self) -> int | None:
        return self._data.get("total")

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"events": self._data.get("events", [])}

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.hass.async_create_task(self._refresh())

    def handle_message(self, kind: str, msg: dict[str, Any]) -> None:
        if kind in ("recent", "hello"):
            self.hass.async_create_task(self._refresh())

    def _on_message(self, kind: str, msg: dict[str, Any]) -> None:
        super()._on_message(kind, msg)
        # Missed changes while the socket was down.
        if kind == "connection" and msg.get("connected"):
            self.hass.async_create_task(self._refresh())

    async def _refresh(self) -> None:
        # One fetch at a time; a change during one fetches once more after it.
        if self._fetching:
            self._again = True
            return
        self._fetching = True
        try:
            while True:
                self._again = False
                try:
                    self._data = await async_get_recent(
                        async_get_clientsession(self.hass), self.client.host, self._token
                    )
                except CodefonError as err:
                    _LOGGER.debug("Codefon %s: /api/recent: %s", self.client.host, err)
                    return
                self.async_write_ha_state()
                if not self._again:
                    return
        finally:
            self._fetching = False
