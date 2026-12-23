// ─── Aviso de nova versão ────────────────────────────────────────────────────
// O deploy publica version.json ({ "version": "AAAA-MM-DD HH:MM" }, a mesma APP_VERSION injetada em js/app.js).
// Aqui o app compara com a versão instalada: se diferir, mostra o aviso no topo; "Atualizar" limpa os caches do
// navegador e recarrega (não apaga dados do usuário: localStorage e login ficam). Sem rede/sem version.json = silêncio.
const UpdateCheck = {
    latest: null,      // última versão publicada (string) ou null se desconhecida
    state: 'idle',     // 'idle' | 'current' | 'outdated' | 'unknown'
    _timer: null,

    installed() { return typeof APP_VERSION === 'string' ? APP_VERSION : ''; },

    async fetchLatest() {
        const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        const v = j && typeof j.version === 'string' ? j.version.trim() : '';
        if (!v) throw new Error('sem versão');
        return v;
    },

    // Consulta o servidor e atualiza estado/aviso. Nunca lança.
    async check() {
        try {
            this.latest = await this.fetchLatest();
            this.state = this.latest === this.installed() ? 'current' : 'outdated';
        } catch (_) {
            this.latest = null;
            this.state = 'unknown';
        }
        this.render();
        return this.state;
    },

    render() {
        const $ = id => document.getElementById(id);
        $('update-banner')?.classList.toggle('hidden', this.state !== 'outdated');
        const inst = $('about-installed'), lat = $('about-latest'), st = $('about-status');
        if (inst) inst.textContent = 'v ' + this.installed();
        if (lat) lat.textContent = this.latest ? 'v ' + this.latest : '—';
        if (st) {
            st.textContent = this.state === 'current' ? '✔ em dia' : this.state === 'outdated' ? '⬆ há atualização'
                : this.state === 'unknown' ? 'não foi possível verificar' : '—';
            st.style.color = this.state === 'current' ? '#059669' : this.state === 'outdated' ? '#d97706' : '#64748b';
        }
        $('about-apply')?.classList.toggle('hidden', this.state !== 'outdated');
    },

    async apply() {
        const btns = ['update-banner-btn', 'about-apply'].map(id => document.getElementById(id));
        btns.forEach(b => { if (b) { b.disabled = true; b.textContent = 'Atualizando…'; } });
        try { if (typeof caches !== 'undefined') await Promise.all((await caches.keys()).map(k => caches.delete(k))); } catch (_) {}
        try {
            const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
            for (const r of regs) { await r.update().catch(() => {}); r.waiting?.postMessage({ type: 'SKIP_WAITING' }); }
        } catch (_) {}
        location.reload();
    },

    openAbout() { this.render(); document.getElementById('about-modal')?.classList.remove('hidden'); this.check(); },
    closeAbout() { document.getElementById('about-modal')?.classList.add('hidden'); },

    init() {
        const $ = id => document.getElementById(id);
        $('app-version-label')?.addEventListener('click', () => this.openAbout());
        $('about-close')?.addEventListener('click', () => this.closeAbout());
        $('about-check')?.addEventListener('click', async () => {
            const st = $('about-status'); if (st) st.textContent = 'verificando…';
            await this.check();
        });
        $('about-apply')?.addEventListener('click', () => this.apply());
        $('update-banner-btn')?.addEventListener('click', () => this.apply());
        $('about-modal')?.addEventListener('click', e => { if (e.target.id === 'about-modal') this.closeAbout(); });
        setTimeout(() => this.check(), 3000);
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.check(); });
        this._timer = setInterval(() => { if (document.visibilityState === 'visible') this.check(); }, 10 * 60 * 1000);
    },
};
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => UpdateCheck.init());
    else UpdateCheck.init();
}
