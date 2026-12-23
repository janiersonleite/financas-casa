// ─── Tema: Automático (segue o aparelho) | Claro | Escuro ───────────────────
// Carregado no <head> para aplicar antes da primeira pintura. A escolha fica só neste aparelho (localStorage).
const Theme = {
    KEY: 'app_theme',
    MODES: ['auto', 'light', 'dark'],
    LABELS: { auto: 'Automático', light: 'Claro', dark: 'Escuro' },

    get() { try { const v = localStorage.getItem(this.KEY); return this.MODES.includes(v) ? v : 'auto'; } catch { return 'auto'; } },
    set(mode) { try { localStorage.setItem(this.KEY, this.MODES.includes(mode) ? mode : 'auto'); } catch {} this.apply(); },
    prefersDark() { return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches; },
    resolved(mode = this.get()) { return mode === 'dark' || (mode === 'auto' && this.prefersDark()) ? 'dark' : 'light'; },

    apply() {
        const r = this.resolved();
        document.documentElement.dataset.theme = r;
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', r === 'dark' ? '#0b1f17' : '#065f46');
        if (typeof Chart !== 'undefined' && Chart.defaults) Chart.defaults.color = r === 'dark' ? '#cbd5e1' : '#666';
        document.querySelectorAll('[data-theme-opt]').forEach(b => {
            const on = b.dataset.themeOpt === this.get();
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
            b.classList.toggle('theme-opt-on', on);
        });
    },

    init() {
        this.apply();
        try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (this.get() === 'auto') this.apply(); }); } catch {}
        document.addEventListener('DOMContentLoaded', () => {
            document.querySelectorAll('[data-theme-opt]').forEach(b => b.addEventListener('click', () => this.set(b.dataset.themeOpt)));
            this.apply();
        });
    },
};
if (typeof module !== 'undefined') module.exports = Theme;
if (typeof document !== 'undefined') Theme.init();
