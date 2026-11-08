"""The device's own web page inside Home Assistant (the "Codefon" panel), so
that it opens wherever Home Assistant does (Nabu Casa too), with no ingress
integration to set up and no device password to type.

/api/codefon/ui/<session>/<path> forwards to http://<device>/<path> with
the pairing token, and /api/codefon/ui/<session>/ws to the device's talk
socket. The page's own files and API paths are relative (./api/...), so it
works under this prefix as it is.

The page is in an iframe, and an iframe's requests carry no Home Assistant
token. So the panel asks for a session over Home Assistant's WebSocket
(codefon/ui_session, admin users only: the page changes every setting of the
device), for one device, and the session is the first part of the path: the
page's relative paths carry it on every request, the talk socket's too. A
cookie would do the same, but depends on the browser's cookie rules; this
does not. The panel renews the session while it is open.
"""

from __future__ import annotations

import asyncio
import logging
import secrets
import time
from typing import Any

import aiohttp
import voluptuous as vol
from aiohttp import WSMsgType, web

from homeassistant.components import websocket_api
from homeassistant.components.http import HomeAssistantView
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import CONF_HOST
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.http import KEY_HASS

from .const import CONF_TOKEN, CONF_WS_PORT, DOMAIN

_LOGGER = logging.getLogger(__name__)

UI_PREFIX = "/api/codefon/ui"
SESSION_S = 15 * 60  # the panel renews it every few minutes while open

# Not passed on in either direction.
_HOP = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer",
    "transfer-encoding", "upgrade", "host", "cookie", "authorization", "content-length",
}
# Not passed back to the browser: the device's login prompt and login cookie
# have no meaning here (the token logs in).
_DROP_BACK = _HOP | {"set-cookie", "www-authenticate"}


def _sessions(hass: HomeAssistant) -> dict[str, tuple[float, str]]:
    """session -> (valid until, entry id)"""
    return hass.data.setdefault(DOMAIN, {}).setdefault("ui_sessions", {})


def _session_entry(hass: HomeAssistant, session: str) -> str | None:
    sessions = _sessions(hass)
    now = time.monotonic()
    for key in [k for k, (until, _) in sessions.items() if until < now]:
        del sessions[key]
    found = sessions.get(session)
    return found[1] if found else None


@websocket_api.require_admin
@websocket_api.websocket_command(
    {vol.Required("type"): "codefon/ui_session", vol.Required("entry_id"): str, vol.Optional("session"): str}
)
@callback
def ws_ui_session(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """A session for the device's page: the given one renewed while it is
    still valid (the page keeps its address), else a new one."""
    entry_id = msg["entry_id"]
    if _entry(hass, entry_id) is None:
        connection.send_error(msg["id"], "not_found", "Nincs ilyen Codefon naplózó.")
        return
    old = msg.get("session")
    key = old if old and _session_entry(hass, old) == entry_id else secrets.token_urlsafe(32)
    _sessions(hass)[key] = (time.monotonic() + SESSION_S, entry_id)
    connection.send_result(msg["id"], {"session": key, "url": f"{UI_PREFIX}/{key}/"})


def _entry(hass: HomeAssistant, entry_id: str):
    entry = hass.config_entries.async_get_entry(entry_id)
    if entry is None or entry.domain != DOMAIN or entry.state is not ConfigEntryState.LOADED:
        return None
    return entry


class CodefonUiView(HomeAssistantView):
    url = UI_PREFIX + "/{session}/{path:.*}"
    name = "api:codefon:ui"
    requires_auth = False  # the iframe has no token; the session in the path is checked instead

    async def _handle(self, request: web.Request, session: str, path: str) -> web.StreamResponse:
        hass = request.app[KEY_HASS]
        entry_id = _session_entry(hass, session)
        if entry_id is None:
            _LOGGER.debug("Codefon UI: unknown or expired session for %s", path)
            return web.json_response(
                {"error": "unauthorized", "message": "A Codefon panel munkamenete lejárt: töltsd újra a panelt."},
                status=401,
            )
        entry = _entry(hass, entry_id)
        if entry is None:
            return web.Response(status=404)
        if path == "ws" and request.headers.get("Upgrade", "").lower() == "websocket":
            return await _socket(hass, request, entry)
        return await _forward(hass, request, entry, path)

    get = post = put = delete = _handle


class CodefonUiRootView(HomeAssistantView):
    """Without the closing slash the page's relative paths would miss the session."""

    url = UI_PREFIX + "/{session}"
    name = "api:codefon:ui:root"
    requires_auth = False

    async def get(self, request: web.Request, session: str) -> web.Response:
        raise web.HTTPFound(f"{UI_PREFIX}/{session}/")


async def _forward(hass: HomeAssistant, request: web.Request, entry, path: str) -> web.StreamResponse:
    url = f"http://{entry.data[CONF_HOST]}/{path}"
    headers = {k: v for k, v in request.headers.items() if k.lower() not in _HOP}
    headers["Authorization"] = f"Bearer {entry.data[CONF_TOKEN]}"
    data: Any = None
    if request.body_exists:
        # The device's web server takes no chunked body, so the length goes
        # with it, and the body is streamed (a firmware file is megabytes).
        if request.content_length is None:
            data = await request.read()
        else:
            headers["Content-Length"] = str(request.content_length)
            data = request.content
    session = async_get_clientsession(hass)
    try:
        async with session.request(
            request.method, url, params=request.query, headers=headers, data=data,
            allow_redirects=False, auto_decompress=False,
            timeout=aiohttp.ClientTimeout(total=None, connect=10, sock_read=120),
        ) as resp:
            out = web.StreamResponse(status=resp.status, reason=resp.reason)
            for k, v in resp.headers.items():
                if k.lower() not in _DROP_BACK:
                    out.headers.add(k, v)
            if resp.content_length is not None:
                out.content_length = resp.content_length
            await out.prepare(request)
            async for chunk in resp.content.iter_chunked(16384):
                await out.write(chunk)
            await out.write_eof()
            return out
    except (aiohttp.ClientError, asyncio.TimeoutError) as err:
        _LOGGER.debug("Codefon UI %s %s: %s", request.method, url, err)
        return web.Response(status=502, text=f"A naplózó nem érhető el: {err}")


async def _socket(hass: HomeAssistant, request: web.Request, entry) -> web.StreamResponse:
    """The Hívás page's talk socket, both ways, as it is."""
    port = entry.data.get(CONF_WS_PORT, 81)
    host = entry.data[CONF_HOST].rsplit(":", 1)[0]
    session = async_get_clientsession(hass)
    try:
        device = await session.ws_connect(
            f"ws://{host}:{port}/", params=request.query, heartbeat=15, max_msg_size=65536,
            timeout=aiohttp.ClientWSTimeout(ws_close=5),
        )
    except (aiohttp.ClientError, asyncio.TimeoutError) as err:
        return web.Response(status=502, text=f"A naplózó nem érhető el: {err}")
    browser = web.WebSocketResponse(heartbeat=15, max_msg_size=65536)
    await browser.prepare(request)

    async def pump(src, dst) -> None:
        async for m in src:
            if m.type == WSMsgType.TEXT:
                await dst.send_str(m.data)
            elif m.type == WSMsgType.BINARY:
                await dst.send_bytes(m.data)
            else:
                break

    tasks = [asyncio.ensure_future(pump(browser, device)), asyncio.ensure_future(pump(device, browser))]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await device.close()
        await browser.close()
    return browser


def async_setup_ui(hass: HomeAssistant) -> None:
    hass.http.register_view(CodefonUiView())
    hass.http.register_view(CodefonUiRootView())
    websocket_api.async_register_command(hass, ws_ui_session)
