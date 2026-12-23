// ─── Alerta de orçamento ao lançar ──────────────────────────────────────────
// Antes de salvar uma despesa, compara com a meta da categoria no mês. Avisa a partir de 80% (e acima de 100%).
// Só avisa; quem decide é o usuário ("Lançar mesmo assim").
const Budget = {
    WARN_AT: 80,

    // goals: {categoria: limite}; monthTxns: lançamentos do mês da despesa; ignoreId: lançamento em edição.
    check({ goals, category, value, date, monthTxns, isExpense, ignoreId = null, today = new Date() }) {
        const limit = Number((goals || {})[category]) || 0;
        if (limit <= 0 || !(value > 0)) return null;
        let spent = 0;
        for (const t of monthTxns || []) {
            if (t.id === ignoreId || (t.category || '') !== category || !isExpense(t)) continue;
            spent += Number(t.value) || 0;
        }
        const after = Math.round((spent + value) * 100) / 100;
        const pct = (after / limit) * 100;
        if (pct < this.WARN_AT) return null;
        const [y, m] = String(date || '').split('-').map(Number);
        const dim = y && m ? new Date(y, m, 0).getDate() : 30;
        const isCurrent = y === today.getFullYear() && m === today.getMonth() + 1;
        const daysLeft = isCurrent ? Math.max(1, dim - today.getDate() + 1) : null;
        const remaining = Math.round((limit - after) * 100) / 100;
        return { level: pct > 100 ? 'danger' : 'warning', category, limit, spent, after, pct, remaining,
                 perDay: remaining > 0 && daysLeft ? remaining / daysLeft : null, daysLeft };
    },

    _brl(v) { return 'R$ ' + Math.round(v).toLocaleString('pt-BR'); },

    _esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); },

    message(r) {
        const cat = this._esc(r.category);
        const pct = Math.round(r.pct);
        const head = r.level === 'danger'
            ? `<b>${cat}</b>: com este lançamento você passa do limite do mês (${this._brl(r.after)} de ${this._brl(r.limit)}, ${pct}%).`
            : `<b>${cat}</b>: com este lançamento você chega a <b>${pct}%</b> do limite do mês (${this._brl(r.after)} de ${this._brl(r.limit)}).`;
        const tail = r.remaining <= 0 ? `Estoura em ${this._brl(-r.remaining)}.`
            : `Sobram ${this._brl(r.remaining)}${r.perDay ? ` · cerca de ${this._brl(r.perDay)}/dia` : ''}.`;
        return `${head} ${tail}`;
    },
};
if (typeof module !== 'undefined') module.exports = Budget;
