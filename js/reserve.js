// ─── Reserva de emergência (aba Resumo) ─────────────────────────────────────
// Meta = 6 meses de despesas fixas (ou do total de despesas, se não houver fixas). O guardado vem de um cofrinho
// cujo nome contém "reserva". Tudo local.
const Reserve = {
    MONTHS: 6,

    compute({ monthlyCost, saved }) {
        const cost = Math.max(0, Number(monthlyCost) || 0), have = Math.max(0, Number(saved) || 0);
        const target = Math.round(cost * this.MONTHS * 100) / 100;
        const remaining = Math.max(0, Math.round((target - have) * 100) / 100);
        return {
            cost, saved: have, target, remaining,
            coverage: cost > 0 ? have / cost : null,                       // meses cobertos
            pct: target > 0 ? Math.min(100, (have / target) * 100) : 0,
            monthlyFor12: remaining > 0 ? Math.ceil(remaining / 12 / 10) * 10 : 0,   // sugestão: quitar em 12 meses
            done: target > 0 && have >= target,
        };
    },

    // Procura o cofrinho da reserva e soma o guardado (via _stats do módulo de cofrinhos).
    findSaved(cofrinhos, statsOf) {
        const c = (cofrinhos || []).find(x => /reserva/i.test(x.name || ''));
        return c ? { found: true, saved: statsOf(c).saved } : { found: false, saved: 0 };
    },

    _brl(v) { return 'R$ ' + Math.round(v).toLocaleString('pt-BR'); },

    html(r, found) {
        if (r.cost <= 0) return '';
        const cov = r.coverage == null ? '—' : r.coverage.toFixed(1).replace('.', ',') + ' meses';
        return `
            <p class="text-sm font-semibold text-gray-700 mb-1">🛟 Reserva de emergência</p>
            <p class="text-[11px] text-gray-400">Meta: ${this.MONTHS} meses de despesas fixas</p>
            <div class="mt-1"><span class="text-2xl font-extrabold ${r.done ? 'text-emerald-600' : 'text-gray-800'}">${this._brl(r.saved)}</span> <span class="text-xs text-gray-400">de ${this._brl(r.target)}</span></div>
            <div class="w-full bg-gray-100 rounded-full h-2 mt-1"><div class="bg-emerald-500 h-2 rounded-full" style="width:${r.pct.toFixed(1)}%"></div></div>
            <div class="flex justify-between text-xs py-1 mt-2"><span class="text-gray-500">Despesas fixas por mês</span><span class="font-semibold text-gray-700">${this._brl(r.cost)}</span></div>
            <div class="flex justify-between text-xs py-1 border-t border-gray-50"><span class="text-gray-500">Cobertura atual</span><span class="font-semibold text-gray-700">${cov}</span></div>
            ${r.done ? '<div class="mt-2 rounded-xl bg-emerald-50 border border-emerald-100 px-3 py-2 text-xs font-semibold text-emerald-700">✔ Reserva completa. Parabéns!</div>'
              : `<div class="mt-2 rounded-xl bg-emerald-50 border border-emerald-100 px-3 py-2 text-xs font-semibold text-emerald-700">Faltam ${this._brl(r.remaining)} · com ${this._brl(r.monthlyFor12)}/mês, em 12 meses</div>`}
            ${found ? '' : '<button id="reserve-create" type="button" class="mt-2 w-full py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-bold">Criar cofrinho "Reserva"</button>'}`;
    },
};
if (typeof module !== 'undefined') module.exports = Reserve;
