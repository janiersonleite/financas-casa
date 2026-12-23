// ─── Simulador de aporte (aba Investir) ─────────────────────────────────────
// Tudo local: juros compostos com aporte no fim de cada mês e taxa constante. É uma simulação, não recomendação.
const Simulator = {
    LIMITS: { monthly: [50, 5000, 50], months: [6, 120, 1], rate: [0.1, 2, 0.1] },   // [mín, máx, passo]
    DEFAULTS: { monthly: 500, months: 24, rate: 0.8, target: 20000 },

    // Valor acumulado após `months` meses (ratePct em % ao mês).
    project({ monthly, months, ratePct }) {
        const m = Math.max(0, Number(monthly) || 0), n = Math.max(0, Math.floor(Number(months) || 0)), r = (Number(ratePct) || 0) / 100;
        const invested = m * n;
        const total = r === 0 ? invested : m * ((Math.pow(1 + r, n) - 1) / r);
        return { total, invested, yield: total - invested };
    },

    // Meses até acumular `target` (arredonda para cima); null se não houver aporte ou passar de 100 anos.
    monthsToTarget({ monthly, ratePct, target }) {
        const m = Number(monthly) || 0, t = Number(target) || 0, r = (Number(ratePct) || 0) / 100;
        if (m <= 0 || t <= 0) return null;
        const n = r === 0 ? Math.ceil(t / m) : Math.ceil(Math.log(1 + (t * r) / m) / Math.log(1 + r));
        return Number.isFinite(n) && n <= 1200 ? n : null;
    },

    _clamp(v, [lo, hi]) { return Math.min(hi, Math.max(lo, Number(v) || lo)); },
    _brl(v, dec = 0) { return 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: dec, maximumFractionDigits: dec }); },
    _rateTxt(r) { return String(r).replace('.', ',') + '% ao mês'; },

    // HTML do cartão. `monthly` inicial = meta de aporte do usuário, se houver.
    html(initialMonthly = 0) {
        const d = this.DEFAULTS, L = this.LIMITS;
        const monthly = initialMonthly > 0 ? this._clamp(Math.round(initialMonthly / L.monthly[2]) * L.monthly[2], L.monthly) : d.monthly;
        const sl = (id, label, [lo, hi, st], val) => `
            <div class="mt-3">
                <div class="flex items-baseline justify-between"><span class="text-[11px] text-gray-400">${label}</span><span id="${id}-out" class="text-lg font-extrabold text-gray-800"></span></div>
                <input id="${id}" type="range" min="${lo}" max="${hi}" step="${st}" value="${val}" class="w-full accent-emerald-600">
            </div>`;
        return `
        <div id="sim-card" class="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
            <p class="text-sm font-semibold text-gray-700">🎯 Simulador de aporte</p>
            ${sl('sim-monthly', 'Aporte mensal', L.monthly, monthly)}
            ${sl('sim-months', 'Prazo', L.months, d.months)}
            ${sl('sim-rate', 'Rendimento esperado', L.rate, d.rate)}
            <div class="mt-4 rounded-xl bg-emerald-50 border border-emerald-100 p-3">
                <div class="text-[11px] text-emerald-700">Resultado em <b id="sim-n"></b></div>
                <div id="sim-total" class="text-2xl font-extrabold text-emerald-600"></div>
                <div class="flex h-3 rounded-full overflow-hidden my-2"><i id="sim-bar-in" style="background:#10b981"></i><i id="sim-bar-yield" style="background:#f59e0b"></i></div>
                <div class="text-[11px] text-gray-500"><b style="color:#10b981">■</b> você aporta <span id="sim-in"></span> &nbsp; <b style="color:#f59e0b">■</b> rendimento ≈ <span id="sim-yield"></span></div>
            </div>
            <div class="flex items-center justify-between gap-2 mt-3 text-sm">
                <label for="sim-target" class="text-gray-600">Para chegar a</label>
                <input id="sim-target" type="number" inputmode="numeric" min="0" step="500" value="${d.target}" class="w-28 border border-gray-200 rounded-xl px-2 py-1.5 text-sm text-right focus:outline-none focus:ring-2 focus:ring-emerald-300">
                <b id="sim-target-months" class="text-gray-800 whitespace-nowrap"></b>
            </div>
            <p class="text-[10px] text-gray-400 mt-3 leading-snug">Simulação com taxa constante e aporte no fim de cada mês; não é recomendação de investimento.</p>
            <button id="sim-make-cofrinho" type="button" class="mt-3 w-full py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-bold">Criar cofrinho com essa meta</button>
        </div>`;
    },

    // Lê os campos, recalcula e escreve o resultado. Devolve os valores (usados pelo botão do cofrinho).
    update(root = document) {
        const g = id => root.getElementById ? root.getElementById(id) : root.querySelector('#' + id);
        if (!g('sim-card')) return null;
        const L = this.LIMITS;
        const monthly = this._clamp(g('sim-monthly').value, L.monthly), months = this._clamp(g('sim-months').value, L.months), rate = this._clamp(g('sim-rate').value, L.rate);
        const target = Math.max(0, Number(g('sim-target').value) || 0);
        const p = this.project({ monthly, months, ratePct: rate });
        const need = this.monthsToTarget({ monthly, ratePct: rate, target });
        g('sim-monthly-out').textContent = this._brl(monthly);
        g('sim-months-out').textContent = months + ' meses';
        g('sim-rate-out').textContent = this._rateTxt(rate);
        g('sim-n').textContent = months + ' meses';
        g('sim-total').textContent = this._brl(p.total);
        g('sim-in').textContent = this._brl(p.invested);
        g('sim-yield').textContent = this._brl(p.yield);
        const pctIn = p.total > 0 ? (p.invested / p.total) * 100 : 100;
        g('sim-bar-in').style.width = pctIn.toFixed(1) + '%'; g('sim-bar-yield').style.width = (100 - pctIn).toFixed(1) + '%';
        g('sim-target-months').textContent = need == null ? '—' : '≈ ' + need + (need === 1 ? ' mês' : ' meses');
        return { monthly, months, rate, target, ...p, need };
    },

    bind(root = document) {
        const card = root.getElementById ? root.getElementById('sim-card') : root.querySelector('#sim-card');
        if (!card) return;
        card.addEventListener('input', () => this.update(root));
        this.update(root);
    },
};
if (typeof module !== 'undefined') module.exports = Simulator;
