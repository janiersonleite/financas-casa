// ─── Demonstrativo mensal + taxa de poupança (aba Resumo) ───────────────────
// Entradas − despesas fixas (lançadas a partir de lembretes) − despesas variáveis − investimentos = sobra.
// Taxa de poupança = (investimentos + sobra) ÷ entradas. Resgates de investimento não contam como entrada.
const Statement = {
    // deps: { behaviorOf(type), roleOf(type)->'aporte'|'resgate'|null }
    compute(txns, { behaviorOf, roleOf }) {
        const c = v => Math.round((Number(v) + Number.EPSILON) * 100);
        let income = 0, fixed = 0, variable = 0, invest = 0;
        for (const t of txns || []) {
            const role = roleOf(t.type), beh = behaviorOf(t.type), v = c(t.value);
            if (role === 'aporte') { invest += v; continue; }
            if (role === 'resgate') continue;
            if (beh === 'soma') income += v;
            else if (beh === 'subtrai') { if (t.reminder_id) fixed += v; else variable += v; }
        }
        const r = n => n / 100, left = income - fixed - variable - invest;
        return { income: r(income), fixed: r(fixed), variable: r(variable), invest: r(invest), left: r(left),
                 rate: income > 0 ? ((invest + left) / income) * 100 : null };
    },

    // Dica: quanto sobraria se as variáveis voltassem ao nível do mês anterior (só se subiram).
    tip(cur, prev) {
        if (!prev || !(cur.variable > prev.variable)) return null;
        return Math.round((cur.variable - prev.variable) * 100) / 100;
    },

    _brl(v) { const n = Math.round(v); return (n < 0 ? '−' : '') + 'R$ ' + Math.abs(n).toLocaleString('pt-BR'); },
    _pct(v) { return v == null ? '—' : v.toFixed(0) + '%'; },

    html(cur, history = [], monthLabel = '') {      // history: [{label, rate}] meses anteriores (mais antigo primeiro)
        const tot = Math.max(cur.income, cur.fixed + cur.variable + cur.invest + Math.max(cur.left, 0), 1);
        const seg = (v, col) => v > 0 ? `<i style="width:${((v / tot) * 100).toFixed(1)}%;background:${col}"></i>` : '';
        const row = (label, v, col, sign) => `<div class="flex justify-between text-xs py-1"><span class="text-gray-500"><b style="color:${col}">■</b> ${label}</span><span class="font-semibold text-gray-700">${sign}${this._brl(Math.abs(v))}</span></div>`;
        const prev = history.length ? history[history.length - 1] : null;
        const bars = history.concat([{ label: 'Este mês', rate: cur.rate, now: true }]).map(h => {
            const r = Math.max(0, Math.min(100, h.rate || 0));
            return `<div class="flex-1 text-center"><div class="h-14 flex items-end justify-center"><div style="width:70%;height:${Math.max(r, 3)}%;background:${h.now ? '#10b981' : '#a7f3d0'};border-radius:4px 4px 0 0"></div></div><div class="text-[10px] ${h.now ? 'font-bold text-emerald-700' : 'text-gray-400'}">${this._pct(h.rate)}</div><div class="text-[9px] text-gray-400">${h.label}</div></div>`;
        }).join('');
        const tipV = prev && prev.cur ? this.tip(cur, prev.cur) : null;
        return `
            <div class="flex items-center justify-between mb-2"><p class="text-sm font-semibold text-gray-700">🧾 Demonstrativo do mês</p><button id="statement-pdf" type="button" class="text-[11px] text-emerald-600 font-semibold">📄 PDF</button></div>
            <div class="flex items-baseline justify-between"><span class="text-[11px] text-gray-400">Sobrou${monthLabel ? ' em ' + monthLabel : ''}</span><span class="text-2xl font-extrabold ${cur.left >= 0 ? 'text-emerald-600' : 'text-red-600'}">${this._brl(cur.left)}</span></div>
            <div class="flex h-3 rounded-full overflow-hidden bg-gray-100 my-2">${seg(cur.fixed, '#ef4444')}${seg(cur.variable, '#f59e0b')}${seg(cur.invest, '#3b82f6')}${seg(Math.max(cur.left, 0), '#10b981')}</div>
            ${row('Entradas', cur.income, '#16a34a', '+')}${row('Despesas fixas (lembretes)', cur.fixed, '#ef4444', '−')}${row('Despesas variáveis', cur.variable, '#f59e0b', '−')}${row('Investimentos', cur.invest, '#3b82f6', '−')}
            <div class="mt-2 rounded-xl bg-emerald-50 border border-emerald-100 p-3">
                <div class="flex items-baseline justify-between"><span class="text-xs text-emerald-800 font-semibold">Taxa de poupança</span><span class="text-lg font-extrabold text-emerald-600">${this._pct(cur.rate)}</span></div>
                <div class="flex gap-1 mt-1">${bars}</div>
            </div>
            ${tipV ? `<p class="text-[11px] text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2 mt-2">💡 Se as despesas variáveis voltassem ao nível do mês anterior, sobrariam +${this._brl(tipV)}.</p>` : ''}
            <p class="text-[10px] text-gray-400 mt-2 leading-snug">Taxa de poupança = (investimentos + sobra) ÷ entradas. "Fixas" são os lançamentos feitos a partir de lembretes.</p>`;
    },
};
if (typeof module !== 'undefined') module.exports = Statement;
