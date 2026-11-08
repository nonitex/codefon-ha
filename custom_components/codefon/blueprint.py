"""The ring notification blueprint (blueprints/csengetes_ertesites.yaml),
put where Home Assistant looks for blueprints, so that it is in the list
(Settings → Automations → Blueprints) without importing it. A newer version
of the integration replaces the file; automations made from it follow."""

from __future__ import annotations

import logging
from pathlib import Path

from homeassistant.core import HomeAssistant

_LOGGER = logging.getLogger(__name__)

SOURCE = Path(__file__).parent / "blueprints" / "csengetes_ertesites.yaml"


def _install(target: Path) -> bool:
    text = SOURCE.read_text(encoding="utf-8")
    if target.exists() and target.read_text(encoding="utf-8") == text:
        return False
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")
    return True


async def async_install_blueprint(hass: HomeAssistant) -> None:
    target = Path(hass.config.path("blueprints", "automation", "codefon", SOURCE.name))
    try:
        if await hass.async_add_executor_job(_install, target):
            _LOGGER.info("Codefon: blueprint installed at %s", target)
    except OSError as err:
        _LOGGER.warning("Codefon: the blueprint could not be installed: %s", err)
