// ─── Importar sem duplicar (restauração de backup / planilha) ───────────────
// Compara os lançamentos da planilha com os que já existem na carteira de destino (data + valor + descrição).
// Contagem um-para-um: se a planilha tem 2 compras idênticas e a carteira 1, importa 1.
const Restore = {
    _norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim(); },
    sig(t) { return `${String(t.date || '').slice(0, 10)}|${Math.round(Math.abs(Number(t.value) || 0) * 100)}|${this._norm(t.description)}`; },

    split(parsed, existing) {
        const have = {};
        for (const t of existing || []) { const k = this.sig(t); have[k] = (have[k] || 0) + 1; }
        const fresh = [], dup = [];
        for (const t of parsed || []) {
            const k = this.sig(t);
            if (have[k] > 0) { have[k]--; dup.push(t); } else fresh.push(t);
        }
        return { fresh, dup };
    },

    message(total, r, destino) {
        return `Confirmar importação?\n\n📥 ${r.fresh.length} lançamento${r.fresh.length !== 1 ? 's' : ''} novo${r.fresh.length !== 1 ? 's' : ''} em:\n${destino}\n\n`
            + (r.dup.length ? `♻️ ${r.dup.length} já existe${r.dup.length !== 1 ? 'm' : ''} nessa carteira e será${r.dup.length !== 1 ? 'ão' : ''} ignorado${r.dup.length !== 1 ? 's' : ''} (de ${total} na planilha).\n\n` : '')
            + 'Essa ação não pode ser desfeita em massa.';
    },
};
if (typeof module !== 'undefined') module.exports = Restore;
