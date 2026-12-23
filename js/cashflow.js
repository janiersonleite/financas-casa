// ─── Fluxo de caixa dos próximos 30 dias (aba Resumo) ───────────────────────
// Parte do saldo do mês e aplica, dia a dia, os lembretes (contas e entradas recorrentes) que ainda vão ocorrer.
// Tudo local; é uma previsão baseada nos lembretes cadastrados, não inclui gastos variáveis.
const Cashflow = {
    DAYS: 30,

    _ymd(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; },

    // deps: { reminders, startBalance, today(Date), behaviorOf(type)->'soma'|'subtrai'|'neutro',
    //         outOfMonth(r, 'AAAA-MM')->bool, isPaidNow(r)->bool (lembrete já pago NO MÊS ATUAL) }
    project({ reminders, startBalance, today, behaviorOf, outOfMonth, isPaidNow, days = this.DAYS }) {
        const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        const curYm = this._ymd(t0).slice(0, 7);
        const rows = [];
        let bal = Number(startBalance) || 0;
        for (let i = 0; i <= days; i++) {
            const d = new Date(t0.getFullYear(), t0.getMonth(), t0.getDate() + i);
            const ymd = this._ymd(d), ym = ymd.slice(0, 7);
            const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
            const events = [];
            for (const r of reminders || []) {
                if (!r || r.active === false) continue;
                const beh = behaviorOf(r.type || 'saida');
                if (beh !== 'soma' && beh !== 'subtrai') continue;
                const amount = Number(r.amount) || 0;
                if (amount <= 0) continue;
                if (r.notify_date) { if (r.notify_date !== ymd) continue; }          // pontual: só na data
                else {
                    if (Math.min(Number(r.day) || 1, dim) !== d.getDate()) continue;   // recorrente: dia do mês (ajusta fim de mês)
                    if (outOfMonth(r, ym)) continue;                                   // fora da duração
                }
                if (ym === curYm && isPaidNow(r)) continue;                           // já lançado este mês
                events.push({ id: r.id, name: r.name || r.title || r.description || 'Lembrete', amount, kind: beh === 'soma' ? 'in' : 'out' });
            }
            const delta = events.reduce((s, e) => s + (e.kind === 'in' ? e.amount : -e.amount), 0);
            bal += delta;
            rows.push({ date: ymd, delta, balance: Math.round(bal * 100) / 100, events });
        }
        const min = rows.reduce((m, r) => (r.balance < m.balance ? r : m), rows[0]);
        return { rows, min, start: Number(startBalance) || 0, end: rows[rows.length - 1].balance,
                 hasEvents: rows.some(r => r.events.length), goesNegative: min.balance < 0 };
    },

    _brl(v) { const n = Math.round(v); return (n < 0 ? '−' : '') + 'R$ ' + Math.abs(n).toLocaleString('pt-BR'); },
    _dm(ymd) { return ymd.slice(8, 10) + '/' + ymd.slice(5, 7); },
    _esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); },

    html(p) {
        const rows = p.rows, W = 320, H = 90, pad = 6;
        const vals = rows.map(r => r.balance), lo = Math.min(...vals, 0), hi = Math.max(...vals, 1), span = (hi - lo) || 1;
        const x = i => pad + (i * (W - 2 * pad)) / (rows.length - 1), y = v => H - pad - ((v - lo) / span) * (H - 2 * pad);
        const pts = rows.map((r, i) => `${x(i).toFixed(1)},${y(r.balance).toFixed(1)}`).join(' ');
        const mi = rows.indexOf(p.min), danger = p.goesNegative;
        const zero = lo < 0 ? `<line x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="#ef4444" stroke-dasharray="3 3" stroke-width="1"/>` : '';
        const tone = danger ? ['#fef2f2', '#fecaca', '#b91c1c'] : ['#ecfdf5', '#a7f3d0', '#047857'];
        const alert = !p.hasEvents ? 'Sem contas ou entradas agendadas nos próximos 30 dias.'
            : danger ? `⚠ Em ${this._dm(p.min.date)} o saldo previsto fica negativo (${this._brl(p.min.balance)}).`
            : `Menor saldo previsto: ${this._brl(p.min.balance)} em ${this._dm(p.min.date)}.`;
        const upcoming = rows.filter(r => r.events.length).slice(0, 6).map(r => `
            <div class="flex items-center justify-between gap-2 py-1.5 border-b border-gray-50 last:border-0 text-xs">
                <span class="text-gray-400 w-10 flex-shrink-0">${this._dm(r.date)}</span>
                <span class="flex-1 min-w-0 truncate text-gray-700">${r.events.map(e => this._esc(e.name)).join(', ')}</span>
                <span class="font-semibold flex-shrink-0 ${r.delta >= 0 ? 'text-emerald-600' : 'text-red-600'}">${r.delta >= 0 ? '+' : '−'}${this._brl(Math.abs(r.delta))}</span>
            </div>`).join('');
        return `
            <div class="flex items-center justify-between mb-1"><p class="text-sm font-semibold text-gray-700">📈 Fluxo de caixa · próximos 30 dias</p></div>
            <div class="flex justify-between text-[11px] text-gray-400"><span>Hoje: <b class="text-gray-600">${this._brl(p.start)}</b></span><span>Em 30 dias: <b class="${p.end < 0 ? 'text-red-600' : 'text-gray-600'}">${this._brl(p.end)}</b></span></div>
            <svg viewBox="0 0 ${W} ${H}" class="w-full mt-1" role="img" aria-label="Saldo previsto dia a dia">
                ${zero}<polyline points="${pts}" fill="none" stroke="${danger ? '#ef4444' : '#10b981'}" stroke-width="2" stroke-linejoin="round"/>
                ${p.hasEvents ? `<circle cx="${x(mi).toFixed(1)}" cy="${y(p.min.balance).toFixed(1)}" r="4" fill="${danger ? '#ef4444' : '#f59e0b'}"/>` : ''}
            </svg>
            <div class="mt-2 rounded-xl px-3 py-2 text-xs font-semibold" style="background:${tone[0]};border:1px solid ${tone[1]};color:${tone[2]}">${alert}</div>
            ${upcoming ? `<div class="mt-2">${upcoming}</div>` : ''}
            <p class="text-[10px] text-gray-400 mt-2 leading-snug">Previsão a partir do saldo do mês e dos lembretes cadastrados; gastos variáveis não entram.</p>`;
    },
};
if (typeof module !== 'undefined') module.exports = Cashflow;
