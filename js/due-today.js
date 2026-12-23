// ─── Contas do dia: lançar várias de uma vez ────────────────────────────────
// Lista os lembretes (com valor) que vencem hoje ou já venceram e ainda não foram lançados; o usuário marca e lança.
const DueToday = {
    MIN_ITEMS: 2,           // com uma só conta o cartão do próprio lembrete já tem o botão

    pick(unpaid, refDay) {
        return (unpaid || []).filter(r => Number(r.amount) > 0 && Number(r.day) <= refDay).sort((a, b) => a.day - b.day);
    },
    sum(list, checkedIds) {
        const ids = new Set(checkedIds);
        return Math.round(list.filter(r => ids.has(r.id)).reduce((s, r) => s + Number(r.amount), 0) * 100) / 100;
    },
    _brl(v) { return 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); },
    _esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); },

    html(list, refDay) {
        if (list.length < this.MIN_ITEMS) return '';
        const rows = list.map(r => `
            <label class="flex items-center gap-2 py-2 border-b border-orange-100 last:border-0 text-sm cursor-pointer">
                <input type="checkbox" class="due-chk accent-emerald-600" data-id="${this._esc(r.id)}" checked>
                <span class="flex-1 min-w-0 truncate text-gray-800">${this._esc(r.name)}</span>
                <span class="text-[10px] ${r.day < refDay ? 'text-red-500' : 'text-orange-500'}">${r.day < refDay ? 'venceu dia ' + r.day : 'hoje'}</span>
                <b class="text-gray-800">${this._brl(r.amount)}</b>
            </label>`).join('');
        return `
            <p class="text-sm font-bold text-orange-800">📅 ${list.length} contas para lançar</p>
            <p class="text-[11px] text-orange-700 mb-1">Vencem hoje ou já venceram. Desmarque o que não pagou.</p>
            ${rows}
            <button id="due-today-go" type="button" class="mt-2 w-full py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-bold">Lançar selecionadas</button>`;
    },
};
if (typeof module !== 'undefined') module.exports = DueToday;
