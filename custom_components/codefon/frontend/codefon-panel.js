// The Kaputelefon panel of the Codefon integration: talk with the gate
// caller from any device Home Assistant opens on (Nabu Casa too). The audio
// worklet (line cleaner, resampling, push-to-talk) is the one of the logger's
// Hívás page (firmware/web/app/hivas-worklet.js); keep the two alike.
const WORKLET = `// Line audio cleaner at 8333 Sa/s: notches on the steady tones from the gate
// side (1 kHz and 1250 Hz families), then a Wiener noise suppressor
// (256-point STFT, decision-directed SNR, noise from minimum tracking).
class Clean{constructor(){const fs=8333.333;this.bq=[];
for(const f0 of [1000,1250,2000,2500,3000,3750,4000]){const q=f0==1250?12:25,w=2*Math.PI*f0/fs,al=Math.sin(w)/(2*q),c=Math.cos(w),a0=1+al;
this.bq.push([1/a0,-2*c/a0,1/a0,-2*c/a0,(1-al)/a0,0,0,0,0])}
const N=256;this.N=N;this.h=N/2;this.w=new Float32Array(N);for(let i=0;i<N;i++)this.w[i]=Math.sqrt(0.5-0.5*Math.cos(2*Math.PI*i/N));
this.inb=new Float32Array(N);this.ob=new Float32Array(N);this.oq=new Float32Array(N/2);this.fill=0;this.re=new Float32Array(N);this.im=new Float32Array(N);
const K=N/2+1;this.ps=new Float32Array(K);this.nz=new Float32Array(K).fill(1e9);this.pg=new Float32Array(K).fill(1);this.pp=new Float32Array(K);
this.fr=0;this.on=true}
fft(re,im,inv){const n=re.length;for(let i=1,j=0;i<n;i++){let b=n>>1;for(;j&b;b>>=1)j^=b;j^=b;
if(i<j){let t=re[i];re[i]=re[j];re[j]=t;t=im[i];im[i]=im[j];im[j]=t}}
for(let l=2;l<=n;l<<=1){const a=(inv?2:-2)*Math.PI/l,wr=Math.cos(a),wi=Math.sin(a);
for(let i=0;i<n;i+=l){let cr=1,ci=0;for(let k=0;k<l/2;k++){const p=i+k,q=p+l/2,tr=re[q]*cr-im[q]*ci,ti=re[q]*ci+im[q]*cr;
re[q]=re[p]-tr;im[q]=im[p]-ti;re[p]+=tr;im[p]+=ti;const t=cr*wr-ci*wi;ci=cr*wi+ci*wr;cr=t}}}}
frame(){const N=this.N,K=N/2+1,re=this.re,im=this.im;for(let i=0;i<N;i++){re[i]=this.inb[i]*this.w[i];im[i]=0}
this.fft(re,im,false);this.fr++;
for(let k=0;k<K;k++){const p=re[k]*re[k]+im[k]*im[k];this.ps[k]=this.fr==1?p:0.7*this.ps[k]+0.3*p;
const s=this.ps[k];this.nz[k]=s<this.nz[k]?s:this.nz[k]*1.003;const nb=1.6*this.nz[k]+1e-12;
const post=p/nb,prio=0.97*this.pg[k]*this.pg[k]*this.pp[k]/nb+0.03*Math.max(post-1,0);
let g=prio/(1+prio);if(g<0.12)g=0.12;if(!this.on)g=1;this.pg[k]=g;this.pp[k]=p;
re[k]*=g;im[k]*=g;if(k>0&&k<N/2){re[N-k]=re[k];im[N-k]=-im[k]}}
this.fft(re,im,true);for(let i=0;i<N;i++)this.ob[i]+=re[i]/N*this.w[i]}
// One sample in, one out (N samples later).
step(x){for(const b of this.bq){const y=b[0]*x+b[1]*b[5]+b[2]*b[6]-b[3]*b[7]-b[4]*b[8];b[6]=b[5];b[5]=x;b[8]=b[7];b[7]=y;x=y}
const h=this.h,out=this.oq[this.fill];this.inb[h+this.fill]=x;
if(++this.fill==h){this.frame();this.oq.set(this.ob.subarray(0,h));this.inb.copyWithin(0,h);this.ob.copyWithin(0,h);this.ob.fill(0,h);this.fill=0}
return out}}
// Linear up to 0.7, above it bends towards full scale instead of clipping.
const sc=y=>{const a=Math.abs(y);return a<=0.7?y:Math.sign(y)*(0.7+0.3*Math.tanh((a-0.7)/0.3))};
class V extends AudioWorkletProcessor{constructor(){super();this.cl=new Clean();this.ptt=false;this.st=8333.333/sampleRate;
this.ip=0;this.prev=0;this.b=new Int16Array(160);this.n=0;this.q=new Float32Array(16384);this.qr=0;this.qw=0;
this.pr=false;this.op=0;this.a=0;this.c=0;this.env=0.001;this.es=0;this.nf=0.01;this.gt=1;this.vol=0.5;this.pt=0;this.pk=0;this.k=0;
this.dup=false;this.port.onmessage=e=>{const d=e.data;if('ptt' in d){this.ptt=d.ptt;this.n=0}if('dup' in d)this.dup=d.dup;if('vol' in d)this.vol=d.vol;if('ns' in d)this.cl.on=d.ns;
if(d.rx){const a=d.rx;for(let i=0;i<a.length;i++){this.q[this.qw&16383]=this.cl.step(a[i]/32768);this.qw++}
if(this.qw-this.qr>6000)this.qr=this.qw-1600}}}
process(I,O){const x=I[0]&&I[0][0],o=O[0][0];
if(this.ptt&&x){for(let i=0;i<x.length;i++){this.ip+=this.st;if(this.ip>=1){this.ip-=1;
const y=this.prev+(x[i]-this.prev)*(1-this.ip/this.st);const v=sc(y);
this.pt=Math.max(this.pt,Math.abs(v));this.b[this.n++]=v*32767;if(this.n==160){this.port.postMessage({tx:this.b.slice()});this.n=0}}
this.prev=x[i]}}
for(let i=0;i<o.length;i++){if(this.ptt&&!this.dup){o[i]=0;continue}this.op+=this.st;if(this.op>=1){this.op-=1;this.a=this.c;
if(!this.pr&&this.qw-this.qr>=1600)this.pr=true;if(this.pr&&this.qr<this.qw){this.c=this.q[this.qr&16383];this.qr++}
else{this.pr=false;this.c*=0.9}const m=Math.abs(this.c);this.env=Math.max(m,this.env*0.9997);
this.es+=(m-this.es)*0.01;this.nf=Math.min(Math.max(this.es,1e-5),this.nf*1.00005);
const open=this.es>3*this.nf;this.gt+=((open?1:0.2)-this.gt)*(open?0.02:0.0005)}
const g=Math.min(320,0.8/(this.env+1e-6))*this.vol*this.gt;const v=sc((this.a+(this.c-this.a)*this.op)*g);
o[i]=v;this.pk=Math.max(this.pk,Math.abs(v))}
if(++this.k>=12){this.k=0;this.port.postMessage({mt:this.pt,mr:this.pk});this.pt=0;this.pk=0}return true}}
registerProcessor('v',V)`;

const CSS = `
:host{display:block;padding:16px;max-width:640px;margin:0 auto;color:var(--primary-text-color);font-family:var(--paper-font-body1_-_font-family,sans-serif)}
.card{background:var(--card-background-color,#fff);border-radius:12px;padding:16px;margin-bottom:12px;box-shadow:var(--ha-card-box-shadow,0 1px 3px rgba(0,0,0,.2))}
h1{font-size:1.4rem;margin:0 0 8px}
.st{color:var(--secondary-text-color)}.st.bad{color:var(--error-color,#c00)}
.call{font-size:1.3rem;font-weight:bold;margin:8px 0}.call.ring{color:var(--warning-color,#e65100);animation:b 1s infinite}
@keyframes b{50%{opacity:.4}}
button{font:inherit;border:0;border-radius:10px;padding:12px 16px;margin:4px 4px 4px 0;background:var(--primary-color,#03a9f4);color:var(--text-primary-color,#fff);cursor:pointer}
button:disabled{opacity:.35;cursor:default}
#go,#up{width:100%;font-size:1.3rem;padding:18px 16px}
#up,#join{background:var(--success-color,#2e7d32)}
#join{width:100%;font-size:1.3rem;padding:18px 16px}
#ptt{width:100%;height:9rem;font-size:1.5rem;margin-top:8px;touch-action:none;user-select:none;-webkit-user-select:none}
#ptt.on{background:var(--error-color,#c62828)}
#tst.on,#tsmp.on,#trec.on{background:var(--error-color,#c62828)}
#trec{touch-action:none;user-select:none;-webkit-user-select:none}
.tr label{display:inline;margin-left:8px}
#door{background:var(--warning-color,#ef6c00)}
.m{height:8px;background:var(--divider-color,#ddd);border-radius:4px;overflow:hidden;margin:4px 0 10px}.m div{height:100%;width:0;background:var(--primary-color,#03a9f4)}
label{display:block;margin:8px 0}input[type=range]{width:100%}
.msg{min-height:1.2em;color:var(--secondary-text-color)}
a{color:var(--primary-color)}
`;

const HTML = `
<div class="card"><h1>Kaputelefon</h1>
<label id="devl" hidden>Naplózó: <select id="dev"></select></label>
<div class="st" id="st">Kapcsolódás…</div>
<div id="secure"></div>
<div class="call" id="call"></div>
<div class="st" id="tm"></div>
<button id="up" hidden>Felvétel</button>
<button id="join" hidden>Becsatlakozás</button>
<button id="go" hidden>Hang bekapcsolása</button>
<div><button id="down" disabled>Letevés</button><button id="door" disabled>Ajtónyitás</button></div>
<div class="msg" id="msg"></div>
<button id="ptt" disabled>Nyomd és beszélj</button>
<div class="tr"><button id="tst" disabled>Tesztjel</button><button id="tsmp" disabled>Beszédminta</button>
<label><input id="tl" type="checkbox"> ismétlés</label></div>
<div class="tr"><label>Automatikus teszt: <select id="ta"><option value="">ki</option><option value="tst">tesztjel</option><option value="tsmp">beszédminta</option></select></label></div>
<div class="st" id="tainfo" hidden>Automatikus teszt: a csengetést ezen a telefonon felveszi, és lejátssza (ismétlés bekapcsolva újra és újra). Nyitva kell hagyni a panelt.</div>
</div>
<div class="card">
<div>Beszédminta a teszthez: tartsd nyomva és mondd bele, vagy válassz egy hangfájlt. Ezen a telefonon megmarad, hívásban a Beszédminta gomb küldi.</div>
<div><button id="trec">Felvétel (tartsd nyomva)</button><button id="tfile">Fájlból…</button><input id="tf" type="file" accept="audio/*" hidden></div>
<div class="st" id="tinfo">Nincs minta.</div>
</div>
<div class="card">
<div>Kimenő hang</div><div class="m"><div id="mt"></div></div>
<div>A vonal (a hívó)</div><div class="m"><div id="mr"></div></div>
<label>Hallgatás hangereje<input id="rv" type="range" min="0" max="160" value="70"></label>
<label>Adás erőssége<input id="tv" type="range" min="0" max="160" value="50"></label>
<label><input id="ns" type="checkbox" checked> Zajszűrés (alapzaj és csipogás)</label>
<label id="dxl" hidden><input id="dx" type="checkbox"> Egyszerre beszéd: a felvett hívásban a mikrofon végig megy, közben a hívót is hallod; a nagy gomb ilyenkor némít (fülhallgatóval a legjobb)</label>
<label><input id="au" type="checkbox" checked> Az értesítésre koppintva rögtön felveszi (ezen a telefonon; az értesítés Felvétel gombja mindig felveszi)</label>
</div>`;

const ERR_TEXT = {busy: 'Foglalt.', unreachable: 'A naplózó nem érhető el.'};

// This panel's id for the integration (the call's part survives a reconnect).
function clientId() {
  try { const v = sessionStorage.getItem('codefon.client'); if (v) return v; } catch (e) {}
  const v = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + String(Date.now()));
  try { sessionStorage.setItem('codefon.client', v); } catch (e) {}
  return v;
}

class CodefonPanel extends HTMLElement {
  set hass(h) { this._hass = h; if (!this._built) this._build(); }
  get hass() { return this._hass; }

  _build() {
    this._built = true;
    const root = this.attachShadow({mode: 'open'});
    root.innerHTML = `<style>${CSS}</style>${HTML}`;
    this.$ = id => root.getElementById(id);
    this.ws = null; this.ctx = null; this.node = null; this.txg = null;
    this.down = false; this.may = false; this.ring = false; this.talk = false;
    this.hello = null; this.state = {state: 'idle'}; this.cid = 0; this.seq = 0; this.lastBeep = 0;
    this.tries = 0; this.listening = false; this.upUntil = 0; this.client = clientId();
    this._load();
    // No sound before the call is picked up, and none after it: sound and
    // the microphone start with the pick-up and stop when the call ends
    // (the app keeps this panel alive in the background between calls).
    // The browser gives them only after a tap; Felvétel is that tap.
    this.$('up').onclick = async () => { await this._audio(); this._cmd('up'); };
    this.$('go').onclick = () => this._audio().then(() => this._show());
    this.$('join').onclick = async () => { await this._audio(); this._cmd('join'); };
    // Opened from the ring notification (?hivas=1, its Felvétel button adds
    // fel=1): pick up at once if it still rings, when this phone's setting
    // or fel=1 says so. The mark is consumed, so a later ring never picks
    // up by itself; the app may reuse this panel, hence the location check.
    this._hivas();
    window.addEventListener('location-changed', () => this._hivas());
    this.$('down').onclick = () => this._cmd('down');
    this.$('door').onclick = () => this._cmd('door');
    const P = this.$('ptt');
    P.addEventListener('pointerdown', async e => {
      e.preventDefault(); P.setPointerCapture(e.pointerId); this.held = true;
      if (!this.node && !(await this._audio())) return;
      // Duplex: a tap mutes or unmutes; the talk itself starts by itself.
      if (this._dx()) { this.muted = !this.muted; if (this.muted) this._ptt(false); else this._autoTalk(); this._label(); return; }
      if (this.held) this._ptt(true);
    });
    ['pointerup', 'pointercancel'].forEach(t => P.addEventListener(t, () => { this.held = false; if (!this._dx()) this._ptt(false); }));
    try { this.$('dx').checked = localStorage.getItem('codefon.duplex') === '1'; } catch (e) {}
    this.$('dx').onchange = () => {
      try { localStorage.setItem('codefon.duplex', this.$('dx').checked ? '1' : '0'); } catch (e) {}
      this.muted = false; if (!this.testSrc) this._ptt(false); this._autoTalk(); this._label();
    };
    P.addEventListener('contextmenu', e => e.preventDefault());
    // Test signal instead of the microphone: a known sound at a fixed level,
    // sent like a held PTT until it ends (or loops until a second tap).
    this.$('tst').onclick = () => { if (this.testSrc) this._testStop(); else this._testStart('tst'); };
    this.$('tsmp').onclick = () => { if (this.testSrc) this._testStop(); else this._testStart('tsmp'); };
    // Automatic test, for testing at the gate alone: a ring is picked up here
    // and the chosen sound sent (looped if ismétlés is on). Kept per phone.
    ['ta', 'tl'].forEach(i => {
      const E = this.$(i), k = 'codefon.' + (i === 'ta' ? 'autotest' : 'testloop'), val = i === 'ta' ? 'value' : 'checked';
      try { const v = localStorage.getItem(k); if (v !== null) E[val] = i === 'ta' ? v : v === '1'; } catch (e) {}
      E.onchange = () => {
        try { localStorage.setItem(k, i === 'ta' ? E.value : (E.checked ? '1' : '0')); } catch (e) {}
        this.$('tainfo').hidden = !this.$('ta').value;
      };
    });
    this.$('tainfo').hidden = !this.$('ta').value;
    // The picker may make the HA app reload the panel when it comes back, so
    // a picked file is only stored here, never played at once.
    this.$('tfile').onclick = () => { this.$('tf').value = ''; this.$('tf').click(); };
    this.$('tf').onchange = () => {
      const f = this.$('tf').files[0];
      if (f) this._sampleSet(f, f.name);
    };
    const R = this.$('trec');
    R.addEventListener('pointerdown', e => { e.preventDefault(); R.setPointerCapture(e.pointerId); this._recStart(); });
    ['pointerup', 'pointercancel'].forEach(t => R.addEventListener(t, () => this._recStop()));
    R.addEventListener('contextmenu', e => e.preventDefault());
    this._sampleInfo();
    ['rv', 'tv'].forEach(i => {
      try { const v = localStorage.getItem('codefon.' + i); if (v !== null) this.$(i).value = v; } catch (e) {}
      this.$(i).oninput = () => { this._vol(); try { localStorage.setItem('codefon.' + i, this.$(i).value); } catch (e) {} };
    });
    try { this.$('ns').checked = localStorage.getItem('codefon.ns') !== '0'; } catch (e) {}
    this.$('ns').onchange = () => { this._vol(); try { localStorage.setItem('codefon.ns', this.$('ns').checked ? '1' : '0'); } catch (e) {} };
    try { this.$('au').checked = localStorage.getItem('codefon.autoup') !== '0'; } catch (e) {}
    this.$('au').onchange = () => { try { localStorage.setItem('codefon.autoup', this.$('au').checked ? '1' : '0'); } catch (e) {} };
    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState !== 'visible') return;
      this._hivas();
      if (!this.ws && this.device) { clearTimeout(this.retry); this._connect(); }
      if (!this.ctx) return;
      try { this.lock = await navigator.wakeLock.request('screen'); } catch (e) {}
      if (this.ctx.state !== 'running') this.ctx.resume();
    });
  }

  _hivas() {
    if (!/[?&]hivas=1/.test(location.search)) return;
    if (/[?&]fel=1/.test(location.search) || this.$('au').checked) this.upUntil = Date.now() + 20000;
    try { history.replaceState(history.state, '', location.pathname); } catch (e) {}
    this._show();
  }

  async _load() {
    try {
      const r = await this._hass.callWS({type: 'codefon/list'});
      this.devices = r.devices;
      this.secureUrl = r.secure_url;
      if (!r.devices.length) { this._status('Nincs beállított Codefon naplózó.', true); this.$('go').disabled = true; return; }
      // More than one: the one picked on this phone, else the first that can talk.
      let pick = null;
      try { pick = localStorage.getItem('codefon.device'); } catch (e) {}
      this.device = r.devices.find(d => d.entry_id === pick) || r.devices.find(d => (d.caps || {}).talk) || r.devices[0];
      if (r.devices.length > 1) {
        const D = this.$('dev');
        r.devices.forEach(d => D.add(new Option(d.name, d.entry_id, false, d === this.device)));
        this.$('devl').hidden = false;
        D.onchange = () => {
          try { localStorage.setItem('codefon.device', D.value); } catch (e) {}
          this.device = r.devices.find(d => d.entry_id === D.value);
          this.hello = null; this.state = {state: 'idle'};
          if (this.ws) { this.ws.onclose = this.ws.onmessage = null; try { this.ws.close(); } catch (e) {} this.ws = null; }
          this.tries = 0; this._stopAudio(); this._show(); this._connect();
        };
      }
    } catch (e) { this._status('A Codefon integráció nem válaszol: ' + e.message, true); return; }
    this._connect();
    if (!window.isSecureContext) {
      this.insecure = true;
      if (this.secureUrl) {
        const u = this.secureUrl.replace(/\/$/, '') + '/kaputelefon' + (this.upUntil > Date.now() ? '?hivas=1' : '');
        this.$('secure').innerHTML = `<p><a href="${u}">Megnyitás a HTTPS címen</a></p>`;
      } else {
        this.$('secure').innerHTML = '<p>A Home Assistantnak nincs HTTPS címe (Nabu Casa vagy saját domain).</p>';
      }
    }
  }

  _okText() {
    return this.insecure ? 'Kapcsolat megvan. Hang csak HTTPS címen van, a gombok így is működnek.'
      : 'Kapcsolat megvan.';
  }

  _status(t, bad) { const s = this.$('st'); s.textContent = t; s.classList.toggle('bad', !!bad); }

  // A line for the integration's debug log (logger custom_components.codefon).
  _log(msg) {
    try { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({t: 'log', msg: String(msg)})); } catch (e) {}
  }

  _micText() {
    const t = this.mic && this.mic.getAudioTracks()[0];
    return t ? `mic ${t.readyState}${t.muted ? ' muted' : ''}${t.enabled ? '' : ' disabled'}` : 'no mic';
  }

  // Starts sound and the microphone (needs a tap); true once they run.
  async _audio() {
    if (this.node) return true;
    if (this.starting) return this.starting;
    this.starting = this._startAudio();
    const ok = await this.starting;
    this.starting = null;
    return ok;
  }

  // Stops sound and the microphone (the call has ended).
  _stopAudio() {
    if (this.down) this._ptt(false);
    if (this.mic) this.mic.getTracks().forEach(t => t.stop());
    if (this.ctx) this.ctx.close().catch(() => {});
    if (this.lock) { this.lock.release().catch(() => {}); this.lock = null; }
    this.mic = this.ctx = this.node = this.txg = null;
    this.$('mt').style.width = this.$('mr').style.width = '0%';
  }

  async _startAudio(quiet = false) {
    if (this.insecure) { if (!quiet) this.$('msg').textContent = 'Hang csak HTTPS címen van (lásd fent).'; return false; }
    this.$('go').disabled = this.$('up').disabled = true;
    try {
      this.ctx = new AudioContext({latencyHint: 'interactive'});
      await this.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], {type: 'text/javascript'})));
      const mic = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true}});
      this.mic = mic;
      const c = this.ctx, src = c.createMediaStreamSource(mic);
      const hp = new BiquadFilterNode(c, {type: 'highpass', frequency: 300});
      const l1 = new BiquadFilterNode(c, {type: 'lowpass', frequency: 3300}), l2 = new BiquadFilterNode(c, {type: 'lowpass', frequency: 3300});
      const cp = new DynamicsCompressorNode(c, {threshold: -40, knee: 10, ratio: 8, attack: 0.003, release: 0.25});
      this.txg = new GainNode(c);
      this.node = new AudioWorkletNode(c, 'v', {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1]});
      src.connect(hp).connect(l1).connect(l2).connect(cp).connect(this.txg).connect(this.node);
      this.node.connect(new BiquadFilterNode(c, {type: 'highpass', frequency: 200}))
        .connect(new BiquadFilterNode(c, {type: 'lowpass', frequency: 3400}))
        .connect(new BiquadFilterNode(c, {type: 'lowpass', frequency: 3400})).connect(c.destination);
      this.node.port.onmessage = e => {
        const d = e.data;
        if (d.tx) { if (this.down) this._sendTx(d.tx); }
        else { this.$('mt').style.width = Math.min(100, d.mt * 100) + '%'; this.$('mr').style.width = Math.min(100, d.mr * 100) + '%'; }
      };
      this._vol();
      // Without a tap the browser may leave it suspended for good.
      await Promise.race([c.resume(), new Promise(r => setTimeout(r, 1500))]);
      if (c.state !== 'running') throw new Error('koppintás kell hozzá');
      this._log(`audio started: ${c.sampleRate} Hz, ${this._micText()}`);
      this._status(this._okText());
      try { this.lock = await navigator.wakeLock.request('screen'); } catch (e) {}
      return true;
    } catch (e) {
      this._stopAudio();
      this._log('audio failed: ' + e.message);
      if (!quiet) this.$('msg').textContent = 'A hang nem indult: ' + e.message;
      return false;
    } finally {
      this.$('go').disabled = this.$('up').disabled = false;
    }
  }

  _vol() {
    if (this.node) this.node.port.postMessage({vol: Math.pow(this.$('rv').value / 100, 2), ns: this.$('ns').checked});
    if (this.txg) this.txg.gain.value = this.$('tv').value / 25;
  }

  async _connect() {
    clearTimeout(this.retry);
    this._status(this.tries ? `Újrakapcsolódás (${this.tries}. próba)…` : 'Kapcsolódás…');
    let path;
    try {
      path = (await this._hass.callWS({type: 'auth/sign_path', path: `/api/codefon/ws/${this.device.entry_id}`, expires: 30})).path;
    } catch (e) { this._drop(); return; }
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + path);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => { this.tries = 0; ws.send(JSON.stringify({t: 'client', id: this.client})); this._status(this._okText()); };
    ws.onclose = () => { if (this.ws === ws) this._drop(); };
    ws.onmessage = e => {
      if (typeof e.data !== 'string') {
        if (this.node) this.node.port.postMessage({rx: new Int16Array(e.data, 4)});
        return;
      }
      const j = JSON.parse(e.data);
      if (j.t === 'hello') { this.hello = j; this.$('dxl').hidden = !this._canDx(); this._show(); }
      else if (j.t === 'state') { this.state = j; this._log(`state ${j.state} by ${j.by} you ${j.you}`); this._show(); }
      else if (j.t === 'connection') { if (!j.connected) this._status('A naplózó nem érhető el, a Home Assistant újrakapcsolódik…', true); else this._status(this._okText()); }
      else if (j.t === 'audio') {
        if (!j.talk && this.down) { this._ptt(false, true); this.$('msg').textContent = 'Az adás véget ért.'; setTimeout(() => this._autoTalk(), 500); }
        if (!j.listen) this.listening = false;
      }
      else if (j.t === 'reply') this._reply(j);
      else if (j.t === 'event') this._event(j);
    };
  }

  _drop() {
    if (this.ws) { this.ws.onclose = this.ws.onmessage = null; try { this.ws.close(); } catch (e) {} this.ws = null; }
    if (this.down) this._ptt(false);
    this.listening = false; this.may = false; this.ring = this.talk = false;
    ['up', 'down', 'door', 'ptt', 'tst', 'tsmp'].forEach(b => this.$(b).disabled = true);
    this._status('A kapcsolat megszakadt, újra…', true);
    this.tries++;
    this.retry = setTimeout(() => this._connect(), 2000);
  }

  _flatOk(f) { return !!f && !!this.hello && (this.hello.allowed || []).includes(f); }

  _show() {
    const s = this.state, f = s.flat, own = this._flatOk(f);
    const names = (this.hello && this.hello.names) || {};
    const who = f ? `${f}. lakás${names[f] ? ' (' + names[f] + ')' : ''}` : '';
    this.ring = s.state === 'ringing' && own;
    // Our talk: this phone picked it up or joined it. Someone else's (the
    // flat's handset or another phone): silent here until one joins.
    const talking = s.state === 'talking' && own;
    this.talk = talking && (s.you === 'owner' || s.you === 'joined');
    const handset = talking && s.by === 'handset';
    const other = talking && !this.talk && !handset;
    const C = this.$('call');
    C.textContent = this.ring ? 'Csönget: ' + who : this.talk ? 'Beszélgetés: ' + who
      : handset ? 'A lakástelefonon felvették: ' + who : other ? 'Más telefon vette fel: ' + who
      : s.state === 'ringing' || s.state === 'talking' ? `Hívás más lakásra (${f}.)` : s.state === 'line_down' ? 'Nincs vonal' : 'Nincs hívás';
    C.classList.toggle('ring', this.ring);
    if (talking) {
      if (!this.t0) {
        const t = Date.parse(s.since || '');
        this.t0 = t && Math.abs(Date.now() - t) < 600000 ? Math.min(t, Date.now()) : Date.now();
      }
      if (!this.tick) this.tick = setInterval(() => this._tick(), 1000);
    } else { this.t0 = 0; clearInterval(this.tick); this.tick = null; }
    this._tick();
    this.may = this.talk;
    this.$('up').hidden = !this.ring;
    this.$('join').hidden = !(other || handset);
    this.$('go').hidden = !(this.talk && !this.node && !this.insecure);
    this.$('down').disabled = this.$('door').disabled = this.$('ptt').disabled =
      this.$('tst').disabled = this.$('tsmp').disabled = !this.may;
    if (!this.may && this.down) this._ptt(false);
    if (!this.talk) this.muted = false;
    this._autoTalk();
    this._label();
    // The line is heard only in our own talk, never while it rings.
    if (this.talk && !this.listening && this.ws && this.ws.readyState === 1) {
      this.listening = true;
      this._cmd('listen', {on: true}, true);
    }
    if (!this.talk) this.listening = false;
    if (!(this.ring || this.talk || this.starting) && (this.ctx || this.mic)) this._stopAudio();
    const auto = this.$('ta').value;
    if (!this.ring && !this.talk) this.autoCall = this.autoPlayed = false;
    if (this.ring && (this.upUntil > Date.now() || (auto && !this.autoCall)) && !this.autoTrying) {
      this.upUntil = 0; this.autoTrying = true;
      if (auto) { this.autoCall = true; this._log(`auto test: picking up ${f}`); }
      this._audio().then(ok => {
        this.autoTrying = false;
        if (ok && this.ring) this._cmd('up');
        else if (!ok) this.$('msg').textContent = 'Koppints a Felvétel gombra.';
      });
    }
    // Picked up by the automatic test: its sound goes once the talk is ours.
    if (this.talk && this.autoCall && auto && !this.autoPlayed && this.node && !this.testSrc) {
      this.autoPlayed = true;
      setTimeout(() => { if (this.talk && !this.testSrc) this._testStart(auto); }, 500);
    }
    if (this.ring && Date.now() - this.lastBeep > 2500) {
      this.lastBeep = Date.now();
      if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
    }
  }

  // Seconds since the call was picked up.
  _tick() {
    this.$('tm').textContent = this.t0 ? `Felvéve: ${Math.max(0, Math.round((Date.now() - this.t0) / 1000))} s` : '';
  }

  _event(j) {
    const t = {door: 'Ajtónyitás.', talk_ended: 'A hívás véget ért.', unanswered: 'Nem vették fel.', canceled: 'A hívó bontott.'}[j.event_type];
    if (j.event_type === 'answered' && j.by === 'handset' && this._flatOk(j.flat)) { this.$('msg').textContent = 'A lakástelefonon vették fel.'; return; }
    if (t && this._flatOk(j.flat)) this.$('msg').textContent = t;
  }

  _cmd(cmd, extra = {}, quiet = false) {
    if (!this.ws || this.ws.readyState !== 1) return;
    const id = ++this.cid;
    this.pending = this.pending || {};
    this.pending[id] = {cmd, quiet};
    if (!quiet) this.$('msg').textContent = '…';
    this.ws.send(JSON.stringify({t: 'cmd', id, cmd, flat: this.state.flat || 0, ...extra}));
  }

  _reply(j) {
    const p = (this.pending || {})[j.id] || {}; delete (this.pending || {})[j.id];
    if (!j.ok) {
      if (p.cmd === 'listen') this.listening = false;
      if (p.cmd === 'talk' && this.down) this._ptt(false, true);
      this.$('msg').textContent = j.msg || ERR_TEXT[j.error] || j.error;
      this._log(`${p.cmd} refused: ${j.error} ${j.msg || ''}`);
      if (p.cmd === 'up' || p.cmd === 'join') this._show();  // the sound started for nothing stops
      return;
    }
    const done = {up: 'Felvétel elküldve.', down: 'Letevés elküldve.', door: 'Ajtónyitás elküldve.', join: 'Becsatlakoztál.'}[p.cmd];
    if (done) this.$('msg').textContent = done;
  }

  // Duplex is offered only by a device whose hello says it can (an echo
  // canceller on it, docs/INTEGRACIO_PROTOKOLL.md).
  _canDx() { return !!(this.hello && this.hello.caps && this.hello.caps.duplex); }
  _dx() { return this._canDx() && this.$('dx').checked; }

  // Duplex: our own answered talk with sound on and not muted keeps the
  // talk going.
  _autoTalk() {
    if (this._dx() && this.talk && this.node && !this.muted && !this.down && !this.testSrc) this._ptt(true);
  }

  _label() {
    if (this.testSrc) return;
    const P = this.$('ptt');
    P.textContent = !this._dx() ? (this.down ? 'Beszélsz…' : 'Nyomd és beszélj')
      : this.muted ? 'Némítva (koppints a beszédhez)' : this.down ? 'Beszélsz · koppints a némításhoz'
      : this.node ? 'Egyszerre beszéd: hívásra vár' : 'Egyszerre beszéd (koppints a hang bekapcsolásához)';
  }

  _ptt(on, local = false) {
    if (on && !this.down && (!this.may || !this.ws || this.ws.readyState !== 1)) {
      this._log(`ptt not started: may ${this.may}, ws ${this.ws ? this.ws.readyState : 'none'}, you ${this.state.you}`);
    }
    if (on === this.down || (on && (!this.may || !this.ws || this.ws.readyState !== 1))) return;
    this.down = on;
    if (!on && this.testSrc) this._testStop();
    if (on) { this.txSent = 0; this._log(`ptt down: ${this._micText()}, ctx ${this.ctx ? this.ctx.state : 'none'}, you ${this.state.you}`); }
    else this._log(`ptt up: ${this.txSent || 0} frames sent${local ? ' (ended by the other side)' : ''}`);
    const P = this.$('ptt');
    P.classList.toggle('on', on);
    const dup = on && this._dx();
    this._label();
    if (!local) this._cmd('talk', dup ? {on, duplex: true} : {on}, true);
    if (this.node) this.node.port.postMessage({ptt: on, dup});
    if (navigator.vibrate) navigator.vibrate(30);
  }

  // The built-in test signal, 13 s at -6 dBFS (0.5 of full scale, inside the
  // limiter's linear range): 1 kHz for 3 s, a log sweep 300..3300 Hz over
  // 5 s, 400 Hz for 3 s, with short gaps; 10 ms ramps, so nothing clicks.
  _testTone() {
    const r = this.ctx.sampleRate, A = 0.5;
    const parts = [[3, 1000], [0.5, 0], [5, -1], [0.5, 0], [3, 400], [1, 0]];
    const n = Math.round(parts.reduce((a, p) => a + p[0], 0) * r);
    const b = this.ctx.createBuffer(1, n, r), d = b.getChannelData(0);
    let i = 0;
    for (const [sec, hz] of parts) {
      const m = Math.round(sec * r), ramp = 0.01 * r;
      let ph = 0;
      for (let k = 0; k < m; k++, i++) {
        if (!hz) continue;
        const f = hz > 0 ? hz : 300 * Math.pow(11, k / m);
        ph += 2 * Math.PI * f / r;
        d[i] = A * Math.sin(ph) * Math.min(1, k / ramp, (m - k) / ramp);
      }
    }
    return b;
  }

  // A file of the user's (a recorded sentence, say): mixed to mono and its
  // peak brought to 0.7, the top of the limiter's linear range.
  _testFile(src) {
    const n = src.length, b = this.ctx.createBuffer(1, n, src.sampleRate), d = b.getChannelData(0);
    for (let c = 0; c < src.numberOfChannels; c++) {
      const s = src.getChannelData(c);
      for (let i = 0; i < n; i++) d[i] += s[i] / src.numberOfChannels;
    }
    let pk = 0;
    for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(d[i]));
    if (pk > 0) for (let i = 0; i < n; i++) d[i] *= 0.7 / pk;
    return b;
  }

  // The test signal (tst) or the stored speech sample (tsmp), from a button or
  // the automatic test.
  async _testStart(btn) {
    if (!this.node && !(await this._audio())) return;
    if (this.ctx.state !== 'running') {
      try { await this.ctx.resume(); } catch (e) {}
      if (this.ctx.state !== 'running') this._log(`test signal: audio ${this.ctx.state} (needs a tap on the page first)`);
    }
    if (btn === 'tst') { this._test(this._testTone(), 'tst', 'beépített tesztjel'); return; }
    const v = await this._sampleGet();
    if (!v) { this.$('msg').textContent = 'Nincs beszédminta (lent veheted fel).'; return; }
    try {
      this._test(this._testFile(await this.ctx.decodeAudioData(await v.blob.arrayBuffer())), 'tsmp', 'beszédminta: ' + v.name);
    } catch (e) { this.$('msg').textContent = 'A minta nem játszható le: ' + e.message; }
  }

  // Sends a buffer in place of the microphone: the mic chain is taken off the
  // sender for the time, the PTT goes down (so the line is not heard either),
  // and the end of the sound, a second tap or the PTT's release ends it.
  _test(buf, btn, what) {
    if (!this.node || this.testSrc) return;
    this._ptt(true);
    if (!this.down) { this.$('msg').textContent = 'A tesztjel csak felvett hívásban küldhető.'; return; }
    const c = this.ctx, loop = this.$('tl').checked;
    const src = new AudioBufferSourceNode(c, {buffer: buf, loop});
    this.txg.disconnect(this.node);
    src.connect(new BiquadFilterNode(c, {type: 'lowpass', frequency: 3400}))
      .connect(new BiquadFilterNode(c, {type: 'lowpass', frequency: 3400})).connect(this.node);
    src.onended = () => this._testStop();
    this.testSrc = src; this.testBtn = btn;
    this.$(btn).classList.add('on'); this.$(btn).textContent = 'Leállítás';
    this.$('ptt').textContent = 'Tesztjel megy…';
    this._log(`test signal: ${what}, ${buf.duration.toFixed(1)} s${loop ? ', looped' : ''}`);
    src.start();
  }

  _testStop() {
    const src = this.testSrc;
    if (!src) return;
    this.testSrc = null;
    src.onended = null;
    try { src.stop(); } catch (e) {}
    src.disconnect();
    if (this.txg && this.node) this.txg.connect(this.node);
    const B = this.$(this.testBtn);
    B.classList.remove('on'); B.textContent = this.testBtn === 'tst' ? 'Tesztjel' : 'Beszédminta';
    this._ptt(false);
    this._autoTalk();
  }

  // The speech sample: one Blob in IndexedDB (codefon/sample), kept on this
  // phone across calls and reloads.
  _db() {
    return new Promise((ok, no) => {
      const r = indexedDB.open('codefon', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('sample');
      r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
    });
  }

  async _sampleGet() {
    try {
      const db = await this._db();
      return await new Promise((ok, no) => {
        const r = db.transaction('sample').objectStore('sample').get('minta');
        r.onsuccess = () => ok(r.result || null); r.onerror = () => no(r.error);
      });
    } catch (e) { return null; }
  }

  async _sampleSet(blob, name) {
    try {
      const db = await this._db();
      await new Promise((ok, no) => {
        const t = db.transaction('sample', 'readwrite');
        t.objectStore('sample').put({blob, name, at: Date.now()}, 'minta');
        t.oncomplete = ok; t.onerror = () => no(t.error);
      });
    } catch (e) { this.$('tinfo').textContent = 'A minta nem menthető: ' + e.message; return; }
    this._log(`sample stored: ${name}, ${blob.size} bytes`);
    this._sampleInfo();
  }

  async _sampleInfo() {
    const v = await this._sampleGet();
    const I = this.$('tinfo');
    if (!v) { I.textContent = 'Nincs minta.'; return; }
    let len = '';
    try {
      const c = new OfflineAudioContext(1, 1, 8000);
      len = `, ${(await c.decodeAudioData(await v.blob.arrayBuffer())).duration.toFixed(1)} s`;
    } catch (e) { len = ' (nem olvasható)'; }
    I.textContent = `Minta: ${v.name}${len}, ${new Date(v.at).toLocaleString('hu-HU')}`;
  }

  // Hold to record (30 s at most), straight from the microphone: no echo
  // canceller, noise suppressor or gain control, so it is the voice as it is.
  async _recStart() {
    if (this.rec) return;
    this.recHeld = true;
    let mic;
    try {
      mic = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false}});
    } catch (e) { this.$('tinfo').textContent = 'A mikrofon nem indult: ' + e.message; return; }
    if (!this.recHeld) { mic.getTracks().forEach(t => t.stop()); return; }
    const r = new MediaRecorder(mic), parts = [];
    r.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
    r.onstop = () => {
      mic.getTracks().forEach(t => t.stop());
      const B = this.$('trec'); B.classList.remove('on'); B.textContent = 'Felvétel (tartsd nyomva)';
      if (Date.now() - this.recT0 < 700) { this.$('tinfo').textContent = 'Túl rövid, tartsd nyomva, amíg beszélsz.'; return; }
      this._sampleSet(new Blob(parts, {type: r.mimeType}), 'felvétel');
    };
    this.rec = r; this.recT0 = Date.now();
    this.recTimer = setTimeout(() => this._recStop(), 30000);
    r.start();
    const B = this.$('trec'); B.classList.add('on'); B.textContent = 'Felvétel… (engedd el a végén)';
  }

  _recStop() {
    this.recHeld = false;
    clearTimeout(this.recTimer);
    const r = this.rec;
    this.rec = null;
    if (r && r.state !== 'inactive') r.stop();
  }

  _sendTx(pcm) {
    if (!this.ws || this.ws.readyState !== 1) return;
    const f = new Uint8Array(4 + pcm.byteLength);
    f[0] = 2; f[1] = 0; f[2] = this.seq & 255; f[3] = (this.seq >> 8) & 255;
    this.seq = (this.seq + 1) & 0xffff;
    f.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 4);
    this.ws.send(f.buffer);
    this.txSent = (this.txSent || 0) + 1;
  }
}

customElements.define('codefon-panel', CodefonPanel);
