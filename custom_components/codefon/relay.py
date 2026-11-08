"""Between the Kaputelefon panel's browsers and the device's one socket.

Any number of browsers can watch the state. The call belongs to whoever
picked it up: the browser whose pick-up the device took (its owner) and the
ones that joined it afterwards; only they hear the line, talk, hang up and
open the door. A call the flat's own handset picked up ("by":"handset") has
no owner: no phone hears it until someone joins it with a tap. A browser is
known by the client id its panel sends ({"t":"client","id":...}), so a
reconnect keeps its part.
The device's listening is shared (on while any of them listens), its talk
sender belongs to one browser at a time. A browser that goes away leaves
nothing switched on behind it.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
from typing import Any

from aiohttp import web

from .api import CodefonClient, CodefonCommandError, CodefonError

_LOGGER = logging.getLogger(__name__)

# What a browser may send: the rest of the device's commands (set, allow,
# ring) are for Home Assistant itself.
BROWSER_COMMANDS = ("up", "down", "door", "listen", "talk", "join")
# Need a part in the call.
CALL_COMMANDS = ("down", "door", "listen", "talk")
FRAME_LINE = 1
FRAME_TALK = 2
# A pick-up the central has not answered in this long is given up (another
# one may go); a closer one is refused, as the same signal hangs up.
UP_ANSWER_S = 5
QUEUE_MAX = 400  # about 8 s of line audio; a browser that cannot keep up loses frames


class Browser:
    def __init__(self, ws: web.WebSocketResponse, user_name: str | None) -> None:
        self.ws = ws
        self.user_name = user_name
        self.client_id: str = str(id(self))
        self.listening = False
        # Talk frames this browser sent since its last talk on: all, and
        # those that went on to the device (only the talker's do).
        self.tx_in = 0
        self.tx_out = 0
        self._queue: asyncio.Queue[str | bytes] = asyncio.Queue(QUEUE_MAX)

    @property
    def who(self) -> str:
        return f"{self.user_name or '?'}/{self.client_id[:8]}"

    def put(self, item: str | bytes) -> None:
        with contextlib.suppress(asyncio.QueueFull):
            self._queue.put_nowait(item)

    async def writer(self) -> None:
        while True:
            item = await self._queue.get()
            if isinstance(item, bytes):
                await self.ws.send_bytes(item)
            else:
                await self.ws.send_str(item)


class Relay:
    def __init__(self, client: CodefonClient) -> None:
        self.client = client
        self.browsers: set[Browser] = set()
        self.talker: Browser | None = None
        self.owner: str | None = None  # the client id whose pick-up the device took
        self.joined: set[str] = set()
        self._up_at = 0.0
        self._up_lock = asyncio.Lock()
        self._listen_flat: int | None = None
        self._resync: asyncio.Future | None = None
        self._unsubs = [client.add_listener(self._on_message), client.add_audio_listener(self._on_audio)]

    def close(self) -> None:
        for unsub in self._unsubs:
            unsub()

    # ---- who has a part in the call ----

    def role(self, b: Browser) -> str | None:
        """"owner", "joined" or None: what b has in the call being talked."""
        if self.client.state.get("state") != "talking":
            return None
        if self.owner == b.client_id:
            return "owner"
        if b.client_id in self.joined:
            return "joined"
        return None

    def _state_for(self, b: Browser) -> str:
        return json.dumps({**self.client.state, "you": self.role(b)})

    def _call_over(self) -> None:
        self.owner = None
        self.joined.clear()

    # ---- from the device ----

    def _on_message(self, kind: str, msg: dict[str, Any]) -> None:
        if kind == "state":
            if msg.get("state") != "talking":
                self._call_over()
            elif msg.get("by") == "handset":
                self.owner = None  # a pick-up of ours the central did not take
            for b in self.browsers:
                b.put(self._state_for(b))
            return
        if kind == "audio":
            if not msg.get("listen"):
                self._listen_flat = None
                for b in self.browsers:
                    b.listening = False
            if not msg.get("talk"):
                self.talker = None
        if kind == "connection":
            # A new socket to the device starts with nothing on: listening is
            # asked for again, and a talk that was going on has ended.
            if self.talker is not None:
                self.talker = None
                for b in self.browsers:
                    b.put(json.dumps({"t": "audio", "listen": b.listening, "talk": False}))
            self._listen_flat = None
            if msg.get("connected") and any(b.listening for b in self.browsers):
                self._resync = asyncio.ensure_future(self._listen_again())
            msg = {"t": "connection", "connected": msg.get("connected", False)}
        text = json.dumps(msg)
        for b in self.browsers:
            b.put(text)

    async def _listen_again(self) -> None:
        flat = self.client.state.get("flat")
        if not flat:
            return
        try:
            await self.client.async_command("listen", flat=flat, on=True)
            self._listen_flat = flat
        except CodefonError as err:
            _LOGGER.debug("Codefon: listening not resumed: %s", err)
            for b in self.browsers:
                b.listening = False
                b.put(json.dumps({"t": "audio", "listen": False, "talk": False}))

    def _on_audio(self, frame: bytes) -> None:
        if not frame or frame[0] != FRAME_LINE:
            return
        for b in self.browsers:
            if b.listening and self.role(b) is not None:
                b.put(frame)

    # ---- from the browsers ----

    def attach(self, b: Browser) -> None:
        self.browsers.add(b)
        b.put(json.dumps({"t": "connection", "connected": self.client.connected}))
        if self.client.hello is not None:
            b.put(json.dumps(self.client.hello))
        b.put(self._state_for(b))

    def identify(self, b: Browser, client_id: Any) -> None:
        """The panel's {"t":"client","id":...}: from now on b is that client."""
        if isinstance(client_id, str) and 8 <= len(client_id) <= 64:
            b.client_id = client_id
            _LOGGER.debug("Codefon panel %s connected, role %s", b.who, self.role(b))
            b.put(self._state_for(b))

    def panel_log(self, b: Browser, msg: Any) -> None:
        """The panel's {"t":"log","msg":...}: what it saw (PTT, microphone, refusals)."""
        if isinstance(msg, str):
            _LOGGER.debug("Codefon panel %s: %s", b.who, msg[:300])

    async def detach(self, b: Browser) -> None:
        self.browsers.discard(b)
        _LOGGER.debug("Codefon panel %s gone (talker %s, listening %s)", b.who, self.talker is b, b.listening)
        with contextlib.suppress(CodefonError):
            if self.talker is b:
                self.talker = None
                await self.client.async_command("talk", flat=self.client.state.get("flat") or 0, on=False)
            if b.listening and self._listen_flat is not None and not any(x.listening for x in self.browsers):
                flat, self._listen_flat = self._listen_flat, None
                await self.client.async_command("listen", flat=flat, on=False)

    async def command(self, b: Browser, msg: dict[str, Any]) -> dict[str, Any]:
        """A browser's {"t":"cmd","id":..,"cmd":..,"flat":..,"on":..}; returns the reply for it."""
        rid = msg.get("id")
        cmd = msg.get("cmd")
        flat = msg.get("flat")
        on = bool(msg.get("on"))
        duplex = bool(msg.get("duplex"))
        reply = self._command(b, rid, cmd, flat, on, duplex)
        result = await reply
        _LOGGER.debug(
            "Codefon panel %s: %s%s flat %s, role %s, talker %s -> %s",
            b.who, cmd, f" on={on}" if cmd in ("listen", "talk") else "", flat, self.role(b),
            self.talker.who if self.talker else None,
            "ok" if result.get("ok") else f"{result.get('error')} ({result.get('msg')})",
        )
        return result

    async def _command(
        self, b: Browser, rid: Any, cmd: Any, flat: Any, on: bool, duplex: bool = False
    ) -> dict[str, Any]:
        try:
            if cmd not in BROWSER_COMMANDS or not isinstance(flat, int):
                raise CodefonCommandError("bad_request", "ismeretlen parancs vagy hiányzó lakás")
            if cmd in CALL_COMMANDS and (on or cmd in ("down", "door")) and self.role(b) is None:
                raise CodefonCommandError("not_yours", self._not_yours_text())
            if cmd == "up":
                # One pick-up at a time: the same signal hangs up.
                async with self._up_lock:
                    ringing = self.client.state.get("state") == "ringing"
                    if not ringing or (self.owner is not None and time.monotonic() - self._up_at < UP_ANSWER_S):
                        raise CodefonCommandError("not_ringing", "a hívást már felvették")
                    await self.client.async_command("up", flat=flat)
                    self.owner = b.client_id
                    self._up_at = time.monotonic()
                    self.joined.clear()
                _LOGGER.info("Codefon: up for flat %s from %s", flat, b.user_name or "?")
            elif cmd == "join":
                if self.client.state.get("state") != "talking":
                    raise CodefonCommandError("not_yours", self._not_yours_text())
                if self.role(b) is None:
                    self.joined.add(b.client_id)
                _LOGGER.info("Codefon: %s joined the call of flat %s", b.user_name or "?", flat)
                b.put(self._state_for(b))
            elif cmd == "listen":
                if on:
                    if self._listen_flat != flat:
                        await self.client.async_command("listen", flat=flat, on=True)
                        self._listen_flat = flat
                    b.listening = True
                else:
                    b.listening = False
                    if self._listen_flat is not None and not any(x.listening for x in self.browsers):
                        self._listen_flat = None
                        await self.client.async_command("listen", flat=flat, on=False)
            elif cmd == "talk":
                if on:
                    if self.talker not in (None, b):
                        raise CodefonCommandError("busy", "most valaki más beszél")
                    # Duplex (both talk at once, no 60 s limit) only where the
                    # device has the echo canceller for it.
                    caps = (self.client.hello or {}).get("caps", {})
                    if duplex and caps.get("duplex"):
                        await self.client.async_command("talk", flat=flat, on=True, duplex=True)
                    else:
                        await self.client.async_command("talk", flat=flat, on=True)
                    self.talker = b
                    b.tx_in = b.tx_out = 0
                else:
                    _LOGGER.debug(
                        "Codefon panel %s talk off: %d frames in, %d to the device (talker %s)",
                        b.who, b.tx_in, b.tx_out, self.talker is b,
                    )
                    if self.talker is b:
                        self.talker = None
                        await self.client.async_command("talk", flat=flat, on=False)
            else:
                await self.client.async_command(cmd, flat=flat)
                _LOGGER.info("Codefon: %s for flat %s from %s", cmd, flat, b.user_name or "?")
        except CodefonCommandError as err:
            return {"t": "reply", "id": rid, "ok": False, "error": err.code, "msg": err.message}
        except CodefonError as err:
            return {"t": "reply", "id": rid, "ok": False, "error": "unreachable", "msg": f"a naplózó nem érhető el ({err})"}
        return {"t": "reply", "id": rid, "ok": True}

    def _not_yours_text(self) -> str:
        s = self.client.state
        if s.get("state") != "talking":
            return "nincs felvett hívás"
        if s.get("by") == "handset":
            return "a lakástelefonon vették fel; becsatlakozhatsz"
        return "a hívást más vette fel; becsatlakozhatsz"

    def audio_in(self, b: Browser, data: bytes) -> asyncio.Future | None:
        """A browser's talk frame; only the talker's goes to the device."""
        b.tx_in += 1
        if self.talker is not b or not data or data[0] != FRAME_TALK:
            return None
        b.tx_out += 1
        return asyncio.ensure_future(self.client.async_send_audio(data))
