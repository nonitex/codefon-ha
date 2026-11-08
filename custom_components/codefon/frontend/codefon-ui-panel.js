// The "Codefon" panel: the device's own web page (Események, Lakások,
// Beállítások, Hívás, Szerviz) in an iframe, through the integration's proxy
// (ui.py). The session it needs (the first part of the page's address) is
// asked for over Home Assistant's WebSocket and renewed while the panel is open.
const RENEW_MS = 5 * 60 * 1000;

class CodefonUiPanel extends HTMLElement {
  set hass(h) { this._hass = h; if (!this._built) this._build(); }
  get hass() { return this._hass; }
  set narrow(n) { this._narrow = n; if (this._built) this._bar(); }

  // The bar only when it is needed: the menu button on a phone, or more devices.
  _bar() {
    this.$('menu').hidden = !this._narrow;
    this.$('bar').hidden = !this._narrow && (this.count || 0) < 2;
  }

  _build() {
    this._built = true;
    const root = this.attachShadow({mode: 'open'});
    root.innerHTML = `<style>
      :host{display:flex;flex-direction:column;height:100vh;height:100dvh;background:var(--primary-background-color);color:var(--primary-text-color);font-family:var(--paper-font-body1_-_font-family,sans-serif)}
      header{display:flex;align-items:center;gap:8px;padding:0 8px;height:var(--header-height,56px);box-sizing:border-box;background:var(--app-header-background-color,var(--primary-color));color:var(--app-header-text-color,#fff)}
      header[hidden]{display:none}
      button{background:none;border:0;color:inherit;font-size:24px;cursor:pointer;padding:8px}
      select{font-size:16px}
      iframe{flex:1;border:0;width:100%}
      p{padding:16px}
    </style>
    <header id="bar" hidden><button id="menu" title="Menü" hidden>☰</button><span id="title">Codefon</span><select id="dev" hidden></select></header>
    <p id="msg" hidden></p><iframe id="frame" hidden></iframe>`;
    this.$ = id => root.getElementById(id);
    this._bar();
    this.$('menu').onclick = () => this.dispatchEvent(new Event('hass-toggle-menu', {bubbles: true, composed: true}));
    this._start();
  }

  _say(text) { this.$('msg').textContent = text; this.$('msg').hidden = false; this.$('frame').hidden = true; }

  // Renews the session of the open device; a new session (the old one ran
  // out, or another device) means a new address for the page.
  async _session() {
    const r = await this._hass.callWS({type: 'codefon/ui_session', entry_id: this.entryId,
      ...(this.session ? {session: this.session} : {})});
    if (r.session === this.session) return;
    this.session = r.session;
    this.$('msg').hidden = true;
    this.$('frame').hidden = false;
    this.$('frame').src = r.url;
  }

  async _start() {
    let devices;
    try {
      devices = (await this._hass.callWS({type: 'codefon/list'})).devices;
    } catch (e) {
      this._say(`A Codefon panel nem indult: ${e.message || e.code || e}`);
      return;
    }
    if (!devices.length) { this._say('Nincs beállított Codefon naplózó.'); return; }
    let pick = null;
    try { pick = localStorage.getItem('codefon.ui.device'); } catch (e) {}
    const device = devices.find(d => d.entry_id === pick) || devices[0];
    this.count = devices.length;
    this._bar();
    if (devices.length > 1) {
      const D = this.$('dev');
      devices.forEach(d => D.add(new Option(d.name, d.entry_id, false, d === device)));
      D.hidden = false;
      this.$('title').hidden = true;
      D.onchange = () => {
        try { localStorage.setItem('codefon.ui.device', D.value); } catch (e) {}
        this._open(D.value);
      };
    }
    this._open(device.entry_id);
  }

  async _open(entryId) {
    this.entryId = entryId;
    this.session = null;
    // The Hívás page needs the microphone, sound and the wake lock.
    this.$('frame').allow = 'microphone; autoplay; screen-wake-lock';
    try {
      await this._session();
    } catch (e) {
      this._say(`A Codefon panel nem indult: ${e.message || e.code || e}`);
      return;
    }
    this._renew();
  }

  _renew() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this._session().catch(() => {}), RENEW_MS);
  }

  disconnectedCallback() { clearInterval(this.timer); this.timer = null; }
  connectedCallback() {
    // The app keeps the panel and may bring it back after a long while: the
    // session may have run out, so a new one comes before the page asks.
    if (this._built && !this.timer && this.session) this._session().then(() => this._renew(), () => {});
  }
}

customElements.define('codefon-ui-panel', CodefonUiPanel);
