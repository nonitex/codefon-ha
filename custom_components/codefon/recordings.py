"""A call's recording for Home Assistant's player: /api/codefon/rec/<entry>/<epoch>_<flat>.wav.

Needs a Home Assistant login (the media browser hands out a signed link) and
an admin, as residents' calls are in it; fetched from the device with the
integration's token and passed on as it comes.
"""

from __future__ import annotations

import asyncio
import re

import aiohttp
from aiohttp import web

from homeassistant.components.http import HomeAssistantView
from homeassistant.components.http.const import KEY_HASS_USER
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.http import KEY_HASS
from homeassistant.util import dt as dt_util

from .api import recording_request
from .const import CONF_TOKEN, DOMAIN

REC_URL = "/api/codefon/rec/{entry_id}/{name}"
_NAME = re.compile(r"^(\d{1,10})_(\d{1,3})\.wav$")


def rec_name(epoch: int, flat: int) -> str:
    return f"{epoch}_{flat}.wav"


def parse_name(name: str) -> tuple[int, int] | None:
    m = _NAME.match(name)
    return (int(m.group(1)), int(m.group(2))) if m else None


class CodefonRecordingView(HomeAssistantView):
    url = REC_URL
    name = "api:codefon:rec"
    requires_auth = True

    async def get(self, request: web.Request, entry_id: str, name: str) -> web.StreamResponse:
        hass = request.app[KEY_HASS]
        user = request.get(KEY_HASS_USER)
        if user is None or not user.is_admin:
            return web.Response(status=403, text="Csak rendszergazda hallgathatja a felvételeket.")
        entry = hass.config_entries.async_get_entry(entry_id)
        parsed = parse_name(name)
        if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED or parsed is None:
            return web.Response(status=404)
        epoch, flat = parsed
        session = async_get_clientsession(hass)
        try:
            async with recording_request(session, entry.data["host"], entry.data[CONF_TOKEN], epoch, flat) as src:
                if src.status != 200:
                    return web.Response(status=404 if src.status == 404 else 502, text=f"naplózó: HTTP {src.status}")
                at = dt_util.as_local(dt_util.utc_from_timestamp(epoch)).strftime("%Y-%m-%d_%H%M%S")
                resp = web.StreamResponse(headers={
                    "Content-Type": "audio/wav",
                    "Content-Disposition": f'inline; filename="{at}_lakas{flat}.wav"',
                    "Cache-Control": "private, max-age=3600",
                })
                if src.content_length is not None:
                    resp.content_length = src.content_length
                await resp.prepare(request)
                async for chunk in src.content.iter_chunked(16384):
                    await resp.write(chunk)
                await resp.write_eof()
                return resp
        except (aiohttp.ClientError, asyncio.TimeoutError) as err:
            return web.Response(status=502, text=f"A naplózó nem érhető el: {err}")


def async_setup_recordings(hass: HomeAssistant) -> None:
    """Once per Home Assistant run."""
    data = hass.data.setdefault(DOMAIN, {})
    if not data.get("rec_view"):
        hass.http.register_view(CodefonRecordingView())
        data["rec_view"] = True
