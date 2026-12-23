// ─── Faturas futuras: parcelas que ainda vão cair mês a mês (aba Resumo) ─────
// Usa só lançamentos parcelados (installment_total > 0) com data depois de hoje. Tudo local.
const FutureBills = {
    MONTHS: 4,

    _ym(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; },

    // txns: lançamentos com data > hoje (já filtrados ou não); isExpense(t)->bool
    compute(txns, today, isExpense) {
        const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        const todayStr = `${this._ym(t0)}-${String(t0.getDate()).padStart(2, '0')}`;
        const months = [];
        for (let i = 0; i < this.MONTHS; i++) { const d = new Date(t0.getFullYear(), t0.getMonth() + i, 1); months.push({ ym: this._ym(d), total: 0 }); }
        const byGroup = {};
        for (const t of txns || []) {
            if (!t.installment_group_id || !(Number(t.installment_total) > 0) || !t.date || t.date <= todayStr || !isExpense(t)) continue;
            const m = months.find(x => x.ym === t.date.slice(0, 7));
            if (m) m.total += Number(t.value) || 0;
            const g = byGroup[t.installment_group_id] || (byGroup[t.installment_group_id] = { name: '', next: null, left: 0, value: 0, total: Number(t.installment_total) });
            g.left++; g.value = Number(t.value) || 0;
            if (!g.next || t.date < g.next.date) { g.next = t; }
        }
        months.forEach(m => { m.total = Math.round(m.total * 100) / 100; });
        const items = Object.values(byGroup).map(g => ({
            name: String(g.next.description || 'Parcelado').replace(/\s*\(\d+\/\d+\)\s*$/, ''), current: Number(g.next.installment_current) || 0,
            total: g.total, value: g.value, left: g.left, endsYm: null,
        })).sort((a, b) => b.value - a.value);
        const first = months.findIndex(m => m.total > 0);
        let drop = null;                                          // primeiro mês em que a fatura cai de verdade
        for (let i = first + 1; first >= 0 && i < months.length; i++) {
            if (months[i].total < months[first].total) { drop = { ym: months[i].ym, total: months[i].total, saves: Math.round((months[first].total - months[i].total) * 100) / 100 }; break; }
        }
        return { months, items, drop, any: months.some(m => m.total > 0) };
    },

    _brl(v) { return 'R$ ' + Math.round(v).toLocaleString('pt-BR'); },
    _esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); },
    _mon(ym) { return ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'][Number(ym.slice(5)) - 1]; },

    html(r) {
        if (!r.any) return '';
        const max = Math.max(...r.months.map(m => m.total), 1);
        const rows = r.months.map(m => `<div class="flex items-center gap-2 py-1 text-xs"><span class="w-8 text-gray-400">${this._mon(m.ym)}</span><div class="flex-1 bg-gray-100 rounded-full h-2"><div class="h-2 rounded-full bg-violet-500" style="width:${((m.total / max) * 100).toFixed(1)}%"></div></div><b class="w-20 text-right text-gray-700">${this._brl(m.total)}</b></div>`).join('');
        const items = r.items.slice(0, 4).map(i => `<div class="flex items-center justify-between text-xs py-1.5 border-b border-gray-50 last:border-0"><span class="truncate text-gray-700">${this._esc(i.name)} ${i.current}/${i.total}</span><b class="text-gray-800 flex-shrink-0 ml-2">${this._brl(i.value)}</b></div>`).join('');
        const tip = r.drop ? `<div class="mt-2 rounded-xl bg-emerald-50 border border-emerald-100 px-3 py-2 text-xs font-semibold text-emerald-700">Em ${this._mon(r.drop.ym)} as parcelas caem para ${this._brl(r.drop.total)}: sobram ${this._brl(r.drop.saves)} por mês.</div>` : '';
        return `<p class="text-sm font-semibold text-gray-700 mb-1">💳 Faturas futuras (parcelas)</p>${rows}${tip}<div class="mt-2">${items}</div>`;
    },
};
if (typeof module !== 'undefined') module.exports = FutureBills;
