"""The calls' recordings in Home Assistant's media browser (Média → Codefon).

The device keeps them (firmware/callaudio.h, while switched on there); this
lists them over /api/recordings and plays them through recordings.py's view,
which fetches /api/rec with the integration's token, so the device password
never leaves Home Assistant.
"""

from __future__ import annotations

from homeassistant.components.media_player import MediaClass
from homeassistant.components.media_source import (
    BrowseMediaSource,
    MediaSource,
    MediaSourceItem,
    PlayMedia,
    Unresolvable,
)
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.util import dt as dt_util

from .api import CodefonError, async_get_recordings
from .const import CONF_TOKEN, DOMAIN
from .recordings import REC_URL, parse_name, rec_name

TITLE = "Codefon"


async def async_get_media_source(hass: HomeAssistant) -> MediaSource:
    return CodefonMediaSource(hass)


def _duration(seconds: float) -> str:
    s = int(round(seconds))
    return f"{s // 60}:{s % 60:02d}"


class CodefonMediaSource(MediaSource):
    name = TITLE

    def __init__(self, hass: HomeAssistant) -> None:
        super().__init__(DOMAIN)
        self.hass = hass

    def _entries(self):
        return [e for e in self.hass.config_entries.async_entries(DOMAIN) if e.state is ConfigEntryState.LOADED]

    def _entry(self, entry_id: str):
        for e in self._entries():
            if e.entry_id == entry_id:
                return e
        raise Unresolvable("Nincs ilyen Codefon naplózó")

    async def async_resolve_media(self, item: MediaSourceItem) -> PlayMedia:
        entry_id, _, name = (item.identifier or "").partition("/")
        self._entry(entry_id)
        if parse_name(name) is None:
            raise Unresolvable("Nincs ilyen felvétel")
        return PlayMedia(REC_URL.format(entry_id=entry_id, name=name), "audio/wav")

    async def async_browse_media(self, item: MediaSourceItem) -> BrowseMediaSource:
        identifier = item.identifier or ""
        entries = self._entries()
        if not identifier and len(entries) == 1:
            identifier = entries[0].entry_id
        if not identifier:
            return BrowseMediaSource(
                domain=DOMAIN, identifier=None, media_class=MediaClass.DIRECTORY, media_content_type="",
                title=TITLE, can_play=False, can_expand=True,
                children_media_class=MediaClass.DIRECTORY,
                children=[self._device_node(e) for e in entries],
            )
        if "/" in identifier:
            raise Unresolvable("Egy felvétel nem nyitható ki")
        return await self._recordings(self._entry(identifier), title_prefix=len(entries) > 1)

    def _device_node(self, entry) -> BrowseMediaSource:
        return BrowseMediaSource(
            domain=DOMAIN, identifier=entry.entry_id, media_class=MediaClass.DIRECTORY, media_content_type="",
            title=entry.title, can_play=False, can_expand=True,
        )

    async def _recordings(self, entry, title_prefix: bool) -> BrowseMediaSource:
        try:
            data = await async_get_recordings(
                async_get_clientsession(self.hass), entry.data["host"], entry.data[CONF_TOKEN]
            )
        except CodefonError as err:
            raise Unresolvable(f"A felvételek nem kérhetők le a naplózótól: {err}") from err
        hello = entry.runtime_data.client.hello or {}
        names = hello.get("names") or {}
        children = []
        for epoch, flat, seconds in reversed(data.get("recordings") or []):
            at = dt_util.as_local(dt_util.utc_from_timestamp(epoch)).strftime("%Y.%m.%d. %H:%M:%S")
            who = f"{flat}. lakás" + (f" ({names[str(flat)]})" if names.get(str(flat)) else "")
            children.append(BrowseMediaSource(
                domain=DOMAIN, identifier=f"{entry.entry_id}/{rec_name(epoch, flat)}",
                media_class=MediaClass.MUSIC, media_content_type="audio/wav",
                title=f"{at} · {who} · {_duration(seconds)}", can_play=True, can_expand=False,
            ))
        title = entry.title if title_prefix else TITLE
        if not children:
            title += " (nincs felvétel" + ("" if data.get("enabled") else "; a felvétel ki van kapcsolva a naplózón") + ")"
        return BrowseMediaSource(
            domain=DOMAIN, identifier=entry.entry_id, media_class=MediaClass.DIRECTORY, media_content_type="",
            title=title, can_play=False, can_expand=True,
            children_media_class=MediaClass.MUSIC, children=children,
        )
