"""The call recording on the device (firmware/callaudio.h), as a switch.

Only where the device can record (S3 with the audio partition: its hello
carries "rec"). Recording residents needs their consent (docs/HARDWARE.md).
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.switch import SwitchEntity
from homeassistant.const import EntityCategory
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import CodefonConfigEntry
from .api import CodefonError, async_set_recording
from .const import CONF_DEVICE_ID, CONF_TOKEN
from .entity import CodefonEntity


async def async_setup_entry(
    hass: HomeAssistant, entry: CodefonConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    client = entry.runtime_data.client
    if "rec" in client.settings:
        async_add_entities([CodefonRecordingSwitch(client, entry.data[CONF_DEVICE_ID], entry.data[CONF_TOKEN])])


class CodefonRecordingSwitch(CodefonEntity, SwitchEntity):
    _attr_entity_category = EntityCategory.CONFIG
    _attr_icon = "mdi:record-rec"

    def __init__(self, client, device_id: str, token: str) -> None:
        super().__init__(client, device_id, "call_recording")
        self._token = token

    @property
    def is_on(self) -> bool | None:
        return self.client.settings.get("rec")

    async def async_turn_on(self, **kwargs: Any) -> None:
        await self._set(True)

    async def async_turn_off(self, **kwargs: Any) -> None:
        await self._set(False)

    async def _set(self, on: bool) -> None:
        try:
            self.client.settings["rec"] = await async_set_recording(
                async_get_clientsession(self.hass), self.client.host, self._token, on
            )
        except CodefonError as err:
            raise HomeAssistantError(f"A naplózó nem kapcsolta át a felvételt: {err}") from err
        self.async_write_ha_state()

    def handle_message(self, kind: str, msg: dict[str, Any]) -> None:
        if kind in ("settings", "hello"):
            self.async_write_ha_state()
