// ─── Versão ───────────────────────────────────────────────────────────────────
const APP_VERSION = '2026-05-22 10:00';

// Detecta mudança de versão e força reload (resolve cache antigo no iOS)
(function () {
    const STORED = 'app_version_cache';
    const prev = localStorage.getItem(STORED);
    if (prev && prev !== APP_VERSION) {
        // Nova versão detectada: limpa caches e recarrega uma vez
        localStorage.setItem(STORED, APP_VERSION);
        if ('caches' in window) {
            caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k))))
                .then(() => window.location.reload());
        } else {
            window.location.reload();
        }
    } else {
        localStorage.setItem(STORED, APP_VERSION);
    }
})();

// ─── State ───────────────────────────────────────────────────────────────────
const App = {
    currentTab: 'home',
    editingId:  null,
    chart:      null,
    recognition: null,
    isListening: false,
    currentMonth: Utils.monthKeyLocal(),
    _financasLoaded: false,       // false = barra de carteira em "carregando"
    // Cache de membros por carteira (fonte da verdade do chip de tipo). state: idle | loading | loaded | error.
    // counts = { financaId: nº de linhas em financa_members }; admin = { financaId: true }; invites = { financaId: nº de convites pendentes }
    _wc: { state: 'idle', counts: {}, admin: {}, roles: {}, invites: {}, seq: 0 },
    summaryPeriod: null,   // Resumo: null = mês selecionado; { preset|from,to } = período livre
    financas:      [],
    activeFinanca: null,
    categories:    [],
    editingCatId:  null,
    trendChart:    null,
    transactionTypes:   [],
    editingTypeId:      null,
    customTypesChart:   null,
    reminders:          [],
    editingReminderId:  null,
    _reminderSourceId:       null,
    _reminderSuggestDismissed: false, // true quando o usuário dispensou a sugestão de vínculo
    _modalFinancaId:    null,   // finança escolhida para o lançamento atual (null = usa a ativa)
    _importFinancaId:   null,   // finança escolhida para o import atual
    _financaSelectCallback: null, // callback ao confirmar seleção
    _installmentQty:    1,      // número de parcelas (1 = à vista)
    _installmentValueMode: 'perInstallment', // 'perInstallment' (padrão) ou 'total'
    _homeSearch:        '',     // texto da pesquisa na home
    _historyMonths:     1,      // período selecionado na aba histórico (1 | 2 | 3 | 6 | 12)
    _historyCategories: new Set(), // categorias selecionadas no filtro do histórico
    _monthTransactions: [],    // transações do mês atual (fonte de verdade para isReminderPaid)
    _modalCategories:   null,  // categorias do perfil escolhido no modal (null = usa o ativo)
    _modalReminders:    null,  // lembretes do perfil escolhido no modal (null = usa o ativo)
    _LEARN_KEY: 'financas_learned_cats',  // chave localStorage para aprendizado
    _recentCatMap: null,                  // cache: descrição normalizada → { cat: score } dos últimos 3 meses
    _recentCatMapLoadedAt: 0,             // timestamp do último rebuild (ms)
    _catAuto:           false,  // true quando a categoria atual foi sugerida pelo app (não escolhida)
    _catBase:           null,   // categoria para onde voltar quando a sugestão deixa de valer
    _catIsDefault:      false,  // true quando nada foi reconhecido e a categoria mostrada é a padrão da carteira
    _modalKeepCat:      null,   // categoria gravada no lançamento em edição (fica na lista mesmo se excluída)
    _catUserPicked:     false,  // true quando usuário escolheu categoria manualmente no modal

    // ─── Init ─────────────────────────────────────────────────────────────────
    async init() {
        this._captureLaunchAction();   // ?action= do atalho do ícone (guardado até o login/carteiras carregarem)
        await Auth.init();
        Auth.bindUI();
        if (Auth._recovering) return;   // definindo nova senha: o app só carrega depois, no login
        this.bindNav();
        this.bindQuickInput();
        this.bindModal();
        this.bindVoice();
        this.bindVolumeShortcut();
        this.bindMonthNav();
        this._watchMonthRollover();
        this._loadSummaryPeriod();
        this.bindSummaryPeriod();
        this.bindFinancaUI();
        FavoritesUI.init();
        this.bindCategoryUI();
        this.bindExportButtons();
        this.bindImportUI();
        this.bindOfflineSync();
        this.bindTypesUI();
        this.bindRemindersUI();
        this.bindHomeSearch();
        this.bindHistoryPills();
        this.bindHistoryCatFilter();
        this.bindReminderNewCat();
        this.bindInsightsHandlers();
        this._initLearnedMap();
        // Mapa de histórico recente (últimos 3 meses) — carregado em background
        setTimeout(() => this._buildRecentCategoryMap(true), 1500);
        const verEl = document.getElementById('app-version-label');
        if (verEl) verEl.textContent = `v ${APP_VERSION}`;
        await this.loadFinancas();
        await Storage.syncCustomTypesFromCloud(); // sincroniza primeiro para ter os tipos no localStorage
        await this.loadTransactionTypes();         // depois carrega já com os tipos sincronizados
        await this.loadCategories();
        await this.loadReminders();
        await this.renderHome();
        this.refreshMonthDisplay();
        this.runPendingAction();       // atalho do ícone (Novo gasto / Nova entrada / Histórico), depois de login + carteiras
        // Aquece o cache offline em segundo plano (não bloqueia a UI)
        if (navigator.onLine) {
            this._warmOfflineCache();
            // ⚡ Sync na inicialização: garante que ops pendentes (feitos offline
            //    antes de fechar o app) sejam enviados quando o app abre online
            if (Storage.pendingCount() > 0) {
                setTimeout(() => this.onReconnect(), 1500); // pequeno delay para Supabase conectar
            }
        }
        // Retry para iOS: rede pode não estar pronta quando o PWA abre
        // Se categorias carregaram como defaults (sem dados do Supabase), re-tenta após 3s
        if (navigator.onLine) {
            setTimeout(async () => {
                const onlyDefaults = this.categories.every(c => c.id && c.id.startsWith('d-'));
                if (onlyDefaults) {
                    await Storage.syncCustomTypesFromCloud();
                    await this.loadTransactionTypes();
                    await this.loadCategories();
                }
            }, 3000);
        }
        // Notificações de lembretes vencendo hoje
        this.checkReminderNotifications();
        // Atalho de URL: ?action=new-transaction (shortcut do PWA)
        this._handleUrlAction();
        // Notificação persistente na barra + escuta mensagens do SW
        this._setupQuickAddNotification();
        PushNotif.ensure();
        this._bindSwMessages();
    },

    // ─── Finances ─────────────────────────────────────────────────────────────
    // Uma carga por vez: ao entrar numa conta nova, o início do app e o evento de login chamavam isto
    // ao mesmo tempo e AMBOS criavam a carteira "Pessoal" (ficava duplicada).
    loadFinancas() {
        if (!this._loadFinancasP) {
            this._loadFinancasP = this._loadFinancasImpl().finally(() => { this._loadFinancasP = null; });
        }
        return this._loadFinancasP;
    },

    async _loadFinancasImpl() {
        try {
            let financas = await Storage.getFinancas();
            if (!financas.length) {
                try {
                    const f = await Storage.createFinanca('Pessoal', 'individual', '💰');
                    financas = [f];
                } catch (createErr) {
                    console.warn('Não foi possível criar finança na nuvem, usando local:', createErr.message);
                    // Fallback: id null faz as queries usarem user_id em vez de financa_id
                    financas = [{ id: null, name: 'Pessoal', emoji: '💰', type: 'individual', owner_id: 'local' }];
                }
            }
            this.financas = financas;

            // Auto-accept pending invites via SECURITY DEFINER function
            if (Storage.isCloud) {
                try {
                    const { data: accepted } = await Storage.db.rpc('auto_accept_my_invites');
                    if (accepted > 0) {
                        // Reload financas so newly accepted ones appear
                        const { data: refreshed } = await Storage.db
                            .from('financas').select('*').order('created_at', { ascending: true });
                        financas = refreshed ?? financas;
                        this.financas = financas;
                        this.showToast(`✅ Você foi adicionado a ${accepted} carteira${accepted > 1 ? 's' : ''}!`);
                    }
                } catch (_) {}
            }

            // Restore active finance from localStorage
            const storedId = localStorage.getItem('active_financa_id');
            const found = storedId ? financas.find(f => f.id === storedId) : null;
            this.activeFinanca = found || financas[0] || null;
            Storage.setActiveFinanca(this.activeFinanca?.id || null);
            this._financasLoaded = true;
            this.renderFinancaSwitcher();
            this.invalidateWalletMembers();             // contagem de membros de todas as carteiras (1 consulta)
        } catch (e) {
            console.error('loadFinancas error:', e);
            // Garante que o switcher sempre renderiza
            this.activeFinanca = { id: null, name: 'Pessoal', emoji: '💰', type: 'individual' };
            this._financasLoaded = true;
            this.renderFinancaSwitcher();
        }
    },

    // ── Barra de carteira ativa (#wallet-bar) ───────────────────────────────────
    _WALLET_ICONS: {
        solo:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/></svg>',
        shared: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2 21a7 7 0 0114 0"/><path d="M16 4.5a3.5 3.5 0 010 7M18 21a7 7 0 00-3-5.7"/></svg>',
    },

    // Nº de membros da carteira para o chip: number | undefined (ainda não carregou) | null (falhou / sem dado)
    walletCount(f) {
        if (!f?.id) return Storage.isCloud ? undefined : 1;                 // carteira "Pessoal" local sem id: só você (modo local não tem membros)
        const c = this._wc;
        if (c.state === 'error') return null;
        if (f.id in c.counts) return c.counts[f.id];
        return c.state === 'loaded' ? null : undefined;                    // carregado e a carteira não veio: sem dado → oculto (nunca "Só você")
    },
    _walletChip(f) { return Utils.walletChip(f, this.walletCount(f)); },

    // HTML do chip da barra (só texto fixo e inteiro: nada vem do usuário)
    _walletChipHtml(f) {
        const c = this._walletChip(f);
        if (c.kind === 'solo') return `${this._WALLET_ICONS.solo}<span class="wb-chip-text">Só você</span>`;
        if (c.kind === 'shared') return `${this._WALLET_ICONS.shared}<span class="wb-chip-text">Compartilhada</span><span class="wb-chip-sep">· </span><span class="wb-chip-n">${c.n}</span>`;
        return '';
    },

    // Texto simples do tipo, para os rótulos que usam textContent ('' enquanto carrega ou se falhou)
    walletTypeText(f) {
        const c = this._walletChip(f);
        return c.kind === 'solo' ? '👤 Só você' : c.kind === 'shared' ? `👥 ${c.text}` : '';
    },

    // Carrega a contagem de membros de TODAS as carteiras numa única consulta (financa_id → n) e guarda em cache.
    // Mantém o valor antigo na tela enquanto recarrega; se falhar, o chip some (nunca mostra texto errado).
    async refreshWalletMembers() {
        const c = this._wc, seq = ++c.seq;
        if (!Storage.isCloud) {                                              // modo local: 1 pessoa por definição
            c.counts = Object.fromEntries((this.financas || []).filter(f => f.id).map(f => [f.id, 1])); c.admin = {}; c.roles = {}; c.invites = {}; c.state = 'loaded';
            return this._walletSurfacesChanged();
        }
        if (navigator.onLine === false) return;                              // offline: mantém o cache que houver
        if (c.state !== 'loaded') c.state = 'loading';
        try {
            const r = await Storage.getMemberCounts();
            if (seq !== c.seq) return;                                       // chegou uma consulta mais nova
            c.counts = r.counts; c.admin = r.admin; c.roles = r.roles || {}; c.invites = r.invites; c.state = 'loaded';
        } catch (_) {
            if (seq !== c.seq) return;
            c.state = 'error';
        }
        this._walletSurfacesChanged();
    },

    // Papel do usuário na carteira: 'admin' | 'membro' | 'visualizador' | undefined (ainda não carregou). Dono = admin.
    myRole(f) {
        if (!f) return undefined;
        if (!Storage.isCloud || f.owner_id === 'local' || (Auth.user?.id && f.owner_id === Auth.user.id)) return 'admin';
        const c = this._wc;
        if (f.id in c.roles) return c.roles[f.id];
        return c.state === 'loaded' ? 'membro' : undefined;
    },

    // Invalida e recarrega (convite aceito, membro adicionado/removido, carteira criada/excluída, troca de carteira)
    invalidateWalletMembers() { return this.refreshWalletMembers(); },

    // Repinta tudo que mostra o tipo da carteira
    _walletSurfacesChanged() {
        this.renderFinancaSwitcher();
        if (!document.getElementById('financa-modal')?.classList.contains('hidden')) this.renderFinancaList();
        if (!document.getElementById('financa-select-modal')?.classList.contains('hidden') && this._financaSelectCallback) this.openFinancaSelectModal(this._financaSelectCallback);
        if (document.getElementById('modal-financa-type')) this._renderModalFinancaPicker?.();
        if (document.getElementById('import-financa-type')) this._renderImportFinancaBanner?.();
        if (typeof FavoritesUI !== 'undefined') FavoritesUI.renderHome();     // o papel (visualizador) pode ter acabado de chegar
    },

    renderFinancaSwitcher() {
        const f = this.activeFinanca;
        const bar = document.getElementById('wallet-bar');
        const header = document.getElementById('home-header');
        const state = !this._financasLoaded ? 'loading' : !f ? 'empty' : 'ready';
        const online = navigator.onLine !== false;

        if (bar) {
            const color = state === 'ready' ? Utils.walletColor(f.id) : '#64748b';
            bar.dataset.state = state;
            bar.style.setProperty('--wallet-accent', color);       // cor via custom property (sem classes dinâmicas)
            const nameEl = document.getElementById('wallet-bar-name'), labelEl = document.getElementById('wallet-bar-label');
            const avatarEl = document.getElementById('wallet-bar-avatar'), chipEl = document.getElementById('wallet-bar-chip');
            if (state === 'ready') {
                const nome = f.name || 'Carteira';
                const chip = this._walletChip(f);
                nameEl.textContent = nome;
                labelEl.textContent = 'Carteira ativa';
                avatarEl.textContent = Utils.cleanEmoji(f.emoji, '💰');
                if (!online) { chipEl.dataset.kind = 'offline'; chipEl.innerHTML = 'Sem internet'; }
                else { chipEl.dataset.kind = chip.kind === 'hidden' ? 'none' : chip.kind; chipEl.innerHTML = this._walletChipHtml(f); chipEl.setAttribute('aria-hidden', chip.kind === 'loading' ? 'true' : 'false'); }
                const tipo = !online ? ', sem internet' : chip.kind === 'solo' ? ', só você' : chip.kind === 'shared' ? `, compartilhada com ${chip.n} membros` : '';
                bar.setAttribute('aria-label', `Carteira ativa: ${nome}${tipo}. Toque para trocar de carteira`);
                document.title = `${nome} · Minhas Carteiras`;
                if (this._wc.state === 'idle') this.refreshWalletMembers();
            } else if (state === 'empty') {
                nameEl.textContent = 'Escolha uma carteira';
                labelEl.textContent = 'Toque para criar ou entrar em uma';
                avatarEl.textContent = '＋';
                chipEl.dataset.kind = online ? 'none' : 'offline';
                chipEl.innerHTML = online ? '' : 'Sem internet';
                bar.setAttribute('aria-label', 'Nenhuma carteira escolhida. Toque para criar ou entrar em uma');
                document.title = 'Minhas Carteiras';
            } else {
                bar.setAttribute('aria-label', 'Carregando carteira');
            }
        }

        // Rótulos de contexto nas ações (exportar / importar)
        const nomeCtx = f ? `${Utils.cleanEmoji(f.emoji, '💰')} ${f.name || 'Carteira'}` : '';
        const exp = document.getElementById('export-wallet-label'); if (exp) exp.textContent = f ? `Carteira: ${nomeCtx}` : '';
        const imp = document.getElementById('import-wallet-label'); if (imp) imp.textContent = f ? `Entra na carteira: ${nomeCtx}` : '';

        // Cor do header da Home por tipo de perfil
        if (header) {
            const grad = f?.type === 'familiar'
                ? 'linear-gradient(160deg,#3b0764 0%,#1e0433 100%)'
                : f?.type === 'compartilhada'
                ? 'linear-gradient(160deg,#0e4d4a 0%,#052120 100%)'
                : 'linear-gradient(160deg,#0d3b2e 0%,#051f15 100%)';
            header.style.background = grad;
        }
    },

    // Nome da carteira ativa para nome de arquivo: sem acentos nem espaços ("Família" → "familia")
    _walletFileSlug() { return Utils.slugFile(this.activeFinanca?.name, 'carteira'); },

    // Chip da lista "Trocar de carteira": esqueleto enquanto carrega, oculto se falhou, "· N convite(s)" só para admin
    _walletListChipHtml(f, isOwner) {
        const c = this._walletChip(f);
        if (c.kind === 'loading') return '<span class="wallet-chip wallet-skel" aria-hidden="true">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>';
        if (c.kind === 'hidden') return '';
        const ico = c.kind === 'solo' ? this._WALLET_ICONS.solo : this._WALLET_ICONS.shared;
        const nInv = (isOwner || this._wc.admin[f.id]) ? (this._wc.invites[f.id] || 0) : 0;
        return `<span class="wallet-chip">${ico}<span>${c.text}</span></span>`
            + (nInv ? `<span class="wallet-invite">· ${nInv} convite${nInv > 1 ? 's' : ''}</span>` : '');
    },

    // Aviso "Agora vendo: {nome}" (role=status) com um ponto na cor da carteira, ~2,8 s
    announceWallet(f) {
        const el = document.getElementById('wallet-toast'), txt = document.getElementById('wallet-toast-text');
        if (!el || !txt || !f) return;
        txt.textContent = `Agora vendo: ${f.name || 'Carteira'}`;
        el.style.setProperty('--wallet-accent', Utils.walletColor(f.id));
        el.classList.remove('hidden');
        clearTimeout(el._t);
        el._t = setTimeout(() => el.classList.add('hidden'), 2800);
    },

    bindFinancaUI() {
        // Switcher → open list
        document.getElementById('hide-values-btn')?.addEventListener('click', () => this.toggleHideValues());
        this._renderHideValuesBtn();
        document.getElementById('wallet-bar')?.addEventListener('click', () => this.openFinancaModal());
        window.addEventListener('online',  () => this.renderFinancaSwitcher());
        window.addEventListener('offline', () => this.renderFinancaSwitcher());

        // Finance list modal
        const fModal = document.getElementById('financa-modal');
        document.getElementById('financa-modal-close')?.addEventListener('click', () => this.closeFinancaModal());
        fModal?.addEventListener('click', e => { if (e.target === fModal) this.closeFinancaModal(); });

        // Create finance
        document.getElementById('financa-create-btn')?.addEventListener('click', () => {
            this.closeFinancaModal();
            this.openCreateFinancaModal();
        });
        const cModal = document.getElementById('financa-create-modal');
        document.getElementById('financa-create-cancel')?.addEventListener('click', () => this.closeCreateFinancaModal());
        cModal?.addEventListener('click', e => { if (e.target === cModal) this.closeCreateFinancaModal(); });
        document.getElementById('financa-create-save')?.addEventListener('click', () => this.saveNewFinanca());

        // Emoji picker
        document.querySelectorAll('.financa-emoji-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.financa-emoji-btn').forEach(b => {
                    b.classList.remove('border-emerald-500', 'bg-emerald-50');
                    b.classList.add('border-gray-200', 'bg-gray-50');
                });
                btn.classList.add('border-emerald-500', 'bg-emerald-50');
                btn.classList.remove('border-gray-200', 'bg-gray-50');
            });
        });

        // Type toggle
        document.querySelectorAll('[data-ftype]').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('[data-ftype]').forEach(b => {
                    b.classList.remove('border-emerald-500', 'bg-emerald-50', 'text-emerald-800');
                    b.classList.add('border-gray-200', 'text-gray-600');
                });
                btn.classList.add('border-emerald-500', 'bg-emerald-50', 'text-emerald-800');
                btn.classList.remove('border-gray-200', 'text-gray-600');
                document.getElementById('financa-type-input').value = btn.dataset.ftype;
            });
        });

        // Share modal
        document.getElementById('financa-share-btn')?.addEventListener('click', () => {
            // O convite por e-mail agora fica na própria lista de carteiras (👥 em cada carteira)
            if (this.activeFinanca) this.openFinancaModal(this.activeFinanca.id);
        });
        const sModal = document.getElementById('share-modal');
        document.getElementById('share-modal-close')?.addEventListener('click', () => this.closeShareModal());
        sModal?.addEventListener('click', e => { if (e.target === sModal) this.closeShareModal(); });
        document.getElementById('invite-send')?.addEventListener('click', () => this.sendInvite());
        document.getElementById('link-txns-btn')?.addEventListener('click', () => this.linkTransactionsToFinanca());
        document.getElementById('invite-banner-btn')?.addEventListener('click', () => this.showPendingInvitesModal());
        document.getElementById('invite-banner-dismiss')?.addEventListener('click', () => {
            document.getElementById('invite-banner').classList.add('hidden');
        });
        document.getElementById('check-invites-btn')?.addEventListener('click', () => this.manualCheckInvites());
    },

    openFinancaModal(shareId = null) {
        document.getElementById('financa-modal').classList.remove('hidden');
        this._editingFinancaId = null;
        this._sharingFinancaId = shareId;
        this.renderFinancaList();
    },

    closeFinancaModal() {
        this._editingFinancaId = null;
        this._sharingFinancaId = null;
        document.getElementById('financa-modal').classList.add('hidden');
    },

    renderFinancaList() {
        const container = document.getElementById('financa-list');
        if (!this.financas.length) { container.innerHTML = ''; return; }
        container.innerHTML = this.financas.map(f => {
            const isActive = f.id === this.activeFinanca?.id;
            const isOwner  = f.owner_id === Auth.user?.id || f.owner_id === 'local';
            const editing  = isOwner && this._editingFinancaId === f.id;
            const nameBlock = editing
                ? `<div class="flex items-center gap-1.5" data-financa-edit-box>
                       <input type="text" maxlength="40" value="${this._escHtml(f.name)}" data-financa-edit-input
                           class="flex-1 min-w-0 border-2 border-emerald-300 rounded-lg px-2 py-1 text-sm font-semibold text-gray-800 focus:outline-none focus:border-emerald-500">
                       <button class="px-2 py-1 rounded-lg bg-emerald-600 text-white text-xs font-bold" data-financa-edit-save title="Salvar">✓</button>
                       <button class="px-2 py-1 rounded-lg bg-gray-100 text-gray-500 text-xs font-bold" data-financa-edit-cancel title="Cancelar">✕</button>
                   </div>
                   <div class="text-[11px] text-red-500 mt-1 hidden" data-financa-edit-error></div>`
                : `<div class="font-semibold text-gray-800 truncate">${this._escHtml(f.name)}</div>
                   <div class="mt-0.5 flex items-center gap-1.5 flex-wrap">${this._walletListChipHtml(f, isOwner)}${isActive ? '<span class="wallet-badge-active">Ativa</span>' : ''}</div>`;
            const sharing = isOwner && this._sharingFinancaId === f.id;
            return `
            <div class="wallet-row flex items-center gap-3 p-3 ${sharing ? 'mb-1' : 'mb-2'} rounded-xl border-2 ${editing ? '' : 'cursor-pointer'} transition-all ${isActive ? 'bg-gray-50' : 'border-gray-100 bg-white hover:border-gray-300'}" data-financa-select="${Utils.esc(f.id)}" style="--wallet-accent:${Utils.walletColor(f.id)};${isActive ? 'border-color:' + Utils.walletColor(f.id) + ';border-left-width:6px' : ''}" ${isActive ? 'aria-current="true"' : ''}>
                <span class="wr-avatar" aria-hidden="true">${Utils.esc(Utils.cleanEmoji(f.emoji, '💰'))}</span>
                <div class="flex-1 min-w-0">${nameBlock}</div>
                ${isOwner && !editing ? `<button class="${sharing ? 'text-emerald-600' : 'text-gray-300 hover:text-emerald-600'} text-base px-1 share-financa-btn" data-financa-share="${f.id}" title="Compartilhar com outras pessoas" aria-label="Compartilhar carteira" aria-expanded="${sharing}">👥</button>` : ''}
                ${isOwner && !editing ? `<button class="text-gray-300 hover:text-emerald-600 text-base px-1 rename-financa-btn" data-financa-rename="${f.id}" title="Renomear" aria-label="Renomear carteira">✏️</button>` : ''}
                ${isOwner && !editing ? `<button class="text-gray-300 hover:text-red-400 text-lg px-1 delete-financa-btn" data-financa-del="${f.id}" title="Excluir">🗑</button>` : ''}
            </div>${sharing ? this._financaSharePanelHtml(f) : ''}`;
        }).join('');

        // ── Compartilhar carteira (convite por e-mail, aqui mesmo na lista) ──
        container.querySelectorAll('.share-financa-btn').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation();
                this._sharingFinancaId = this._sharingFinancaId === btn.dataset.financaShare ? null : btn.dataset.financaShare;
                this._editingFinancaId = null;
                this.renderFinancaList();
            });
        });
        const panel = container.querySelector('[data-fs-panel]');
        if (panel) this._bindFinancaSharePanel(panel);

        // ── Renomear carteira ──
        const closeEdit = () => { this._editingFinancaId = null; this.renderFinancaList(); };
        container.querySelectorAll('.rename-financa-btn').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation();
                this._editingFinancaId = btn.dataset.financaRename;
                this.renderFinancaList();
                const inp = container.querySelector('[data-financa-edit-input]');
                if (inp) { inp.focus(); inp.select(); }
            });
        });
        const editBox = container.querySelector('[data-financa-edit-box]');
        if (editBox) {
            const row   = editBox.closest('[data-financa-select]');
            const input = editBox.querySelector('[data-financa-edit-input]');
            const errEl = row.querySelector('[data-financa-edit-error]');
            const saveBtn = editBox.querySelector('[data-financa-edit-save]');
            const f = this.financas.find(x => x.id === this._editingFinancaId);
            const showErr = (t) => { errEl.textContent = t; errEl.classList.toggle('hidden', !t); };
            const save = async () => {
                const name = input.value.replace(/\s+/g, ' ').trim().slice(0, 60);
                if (!name) { showErr('Digite um nome.'); input.focus(); return; }
                if (name === f.name) { closeEdit(); return; }
                if (this.financas.some(x => x.id !== f.id && (x.name || '').trim().toLowerCase() === name.toLowerCase())) {
                    showErr('Já existe uma carteira com esse nome.'); input.focus(); return;
                }
                saveBtn.disabled = true; showErr('');
                try {
                    await Storage.updateFinanca(f.id, { name });
                    f.name = name;
                    if (this.activeFinanca?.id === f.id) { this.activeFinanca.name = name; this.renderFinancaSwitcher(); }
                    this._editingFinancaId = null;
                    this.renderFinancaList();
                    this.showToast('✅ Carteira renomeada!');
                } catch (err) {
                    saveBtn.disabled = false;
                    showErr(/permiss/i.test(err.message) ? err.message : 'Não foi possível renomear. Tente de novo.');
                }
            };
            saveBtn.addEventListener('click', e => { e.stopPropagation(); save(); });
            editBox.querySelector('[data-financa-edit-cancel]').addEventListener('click', e => { e.stopPropagation(); closeEdit(); });
            input.addEventListener('click', e => e.stopPropagation());
            input.addEventListener('keydown', e => {
                e.stopPropagation();
                if (e.key === 'Enter') { e.preventDefault(); save(); }
                else if (e.key === 'Escape') { e.preventDefault(); closeEdit(); }
            });
        }

        container.querySelectorAll('[data-financa-select]').forEach(el => {
            el.addEventListener('click', async e => {
                if (e.target.closest('.delete-financa-btn') || e.target.closest('.rename-financa-btn') || e.target.closest('.share-financa-btn') || e.target.closest('[data-financa-edit-box]')) return;
                if (this._editingFinancaId) return;   // editando: clique no cartão não troca de carteira
                const f = this.financas.find(x => x.id === el.dataset.financaSelect);
                if (!f) return;
                this.activeFinanca = f;
                Storage.setActiveFinanca(f.id);
                const mesAntes = this.currentMonth;                 // a troca de carteira mantém o mês selecionado
                this.closeFinancaModal();
                this.renderFinancaSwitcher();
                this.announceWallet(f);
                this.invalidateWalletMembers();
                await Storage.syncCustomTypesFromCloud();
                await Promise.all([this.loadCategories(), this.loadReminders(), this.loadTransactionTypes()]);
                this.currentMonth = mesAntes;
                await this.renderCurrentTab();
                if (navigator.onLine) this._warmOfflineCache();
                if (this.currentTab !== 'home') await this.renderHome();
            });
        });

        container.querySelectorAll('.delete-financa-btn').forEach(btn => {
            btn.addEventListener('click', async e => {
                e.stopPropagation();
                const f = this.financas.find(x => x.id === btn.dataset.financaDel);
                if (!confirm(`Excluir "${f?.name}"? Todos os lançamentos serão removidos.`)) return;
                try {
                    await Storage.deleteFinanca(btn.dataset.financaDel);
                    this.financas = this.financas.filter(x => x.id !== btn.dataset.financaDel);
                    if (this.activeFinanca?.id === btn.dataset.financaDel) {
                        this.activeFinanca = this.financas[0] || null;
                        Storage.setActiveFinanca(this.activeFinanca?.id || null);
                        this.renderFinancaSwitcher();
                        await Storage.syncCustomTypesFromCloud();
                await Promise.all([this.loadCategories(), this.loadReminders(), this.loadTransactionTypes()]);
                        await this.renderCurrentTab();
                    }
                    this.renderFinancaList();
                } catch (err) { this.showToast('❌ Erro ao excluir', true); }
            });
        });
    },

    openCreateFinancaModal() {
        document.getElementById('financa-create-modal').classList.remove('hidden');
        document.getElementById('financa-name-input').value = '';
        document.getElementById('financa-type-input').value = 'individual';
        // Reset emoji to first
        document.querySelectorAll('.financa-emoji-btn').forEach((b, i) => {
            b.classList.toggle('border-emerald-500', i === 0);
            b.classList.toggle('bg-emerald-50',      i === 0);
            b.classList.toggle('border-gray-200',  i !== 0);
            b.classList.toggle('bg-gray-50',       i !== 0);
        });
        // Reset type
        document.querySelectorAll('[data-ftype]').forEach(b => {
            const sel = b.dataset.ftype === 'individual';
            b.classList.toggle('border-emerald-500', sel);
            b.classList.toggle('bg-emerald-50',      sel);
            b.classList.toggle('text-emerald-800',   sel);
            b.classList.toggle('border-gray-200', !sel);
            b.classList.toggle('text-gray-600',   !sel);
        });
        setTimeout(() => document.getElementById('financa-name-input').focus(), 100);
    },

    closeCreateFinancaModal() {
        document.getElementById('financa-create-modal').classList.add('hidden');
    },

    async saveNewFinanca() {
        const name  = document.getElementById('financa-name-input').value.trim().slice(0, 60);
        if (!name) { document.getElementById('financa-name-input').focus(); return; }
        const type  = document.getElementById('financa-type-input').value;
        const emoji = Utils.cleanEmoji(document.querySelector('.financa-emoji-btn.border-emerald-500')?.dataset.emoji, '💰');
        const btn   = document.getElementById('financa-create-save');
        btn.disabled = true; btn.textContent = 'Criando...';
        try {
            const f = await Storage.createFinanca(name, type, emoji);
            this.financas.push(f);
            this.activeFinanca = f;
            Storage.setActiveFinanca(f.id);
            this.closeCreateFinancaModal();
            this.renderFinancaSwitcher();
            await Promise.all([this.loadCategories(), this.loadReminders(), Storage.syncCustomTypesFromCloud()]);
            await this.renderCurrentTab();
            this.showToast('✅ Carteira criada!');
        } catch (e) {
            this.showToast('❌ ' + e.message, true);
        } finally {
            btn.disabled = false; btn.textContent = 'Criar';
        }
    },

    async openShareModal(financa) {
        document.getElementById('share-modal').classList.remove('hidden');
        document.getElementById('share-financa-name').textContent = `${financa.emoji} ${financa.name}`;
        document.getElementById('invite-email').value = '';
        this.hideInviteShare();
        await this.renderMembersList(financa.id);
        await this.renderLinkSection(financa);
    },

    async renderLinkSection(financa) {
        const section = document.getElementById('link-txns-section');
        if (!Storage.isCloud || financa.type !== 'compartilhada') { section.classList.add('hidden'); return; }
        try {
            const { count } = await Storage.db
                .from('transactions')
                .select('*', { count: 'exact', head: true })
                .eq('user_id', Storage.userId())
                .is('financa_id', null);
            if (count > 0) {
                section.classList.remove('hidden');
                const countEl = document.getElementById('link-txns-count');
                countEl.textContent = `${count} lançamento${count !== 1 ? 's' : ''} pessoal${count !== 1 ? 'is' : ''} sem vínculo`;
                countEl.classList.remove('hidden');
            } else {
                section.classList.add('hidden');
            }
        } catch { section.classList.add('hidden'); }
    },

    closeShareModal() {
        document.getElementById('share-modal').classList.add('hidden');
    },

    async renderMembersList(financaId) {
        const [members, invites] = await Promise.all([
            Storage.getMembers(financaId),
            Storage.getPendingInvites(financaId)
        ]);

        const membersEl = document.getElementById('members-list');
        membersEl.innerHTML = members.length ? members.map(m => `
            <div class="flex items-center gap-3 py-2 border-b border-gray-100 last:border-0">
                <div class="w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center text-sm font-bold text-emerald-700">
                    ${(m.email || 'U').charAt(0).toUpperCase()}
                </div>
                <div class="flex-1 min-w-0">
                    <div class="text-sm font-medium text-gray-800 truncate">${Utils.esc(m.email || 'Usuário')}</div>
                    <div class="text-xs text-gray-400">${m.role === 'admin' ? '⭐ Admin' : m.role === 'visualizador' ? '👁 Visualizador' : '👤 Membro'}</div>
                </div>
                ${m.user_id !== Auth.user?.id
                    ? `<button class="text-gray-300 hover:text-red-400 text-lg remove-member-btn" data-member-id="${m.id}">✕</button>`
                    : '<span class="text-xs text-emerald-600 font-medium">Você</span>'}
            </div>
        `).join('') : '<p class="text-sm text-gray-400 py-2">Nenhum membro ainda</p>';

        membersEl.querySelectorAll('.remove-member-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (!confirm('Remover este membro?')) return;
                try {
                    await Storage.removeMember(financaId, btn.dataset.memberId);
                    await this.renderMembersList(financaId);
                } catch (e) { this.showToast('❌ Erro ao remover', true); }
            });
        });

        const invitesSection = document.getElementById('invites-section');
        const invitesList    = document.getElementById('invites-list');
        if (invites.length) {
            invitesSection.classList.remove('hidden');
            invitesList.innerHTML = invites.map(inv => `
                <div class="flex items-center gap-3 py-2 border-b border-gray-100 last:border-0">
                    <div class="w-8 h-8 rounded-full bg-yellow-100 flex items-center justify-center text-sm">⏳</div>
                    <div class="flex-1 min-w-0">
                        <div class="text-sm font-medium text-gray-800 truncate">${this._escHtml(inv.email)}</div>
                        <div class="text-xs text-gray-400">Aguardando a pessoa criar a conta</div>
                    </div>
                    <button class="text-emerald-600 text-xs font-semibold px-2 py-1 rounded-lg bg-emerald-50 share-invite-btn" data-invite-email="${this._escHtml(inv.email)}" title="Compartilhar convite">📨 Compartilhar</button>
                    <button class="text-gray-300 hover:text-red-400 text-lg cancel-invite-btn" data-invite-id="${inv.id}">✕</button>
                </div>
            `).join('');
            invitesList.querySelectorAll('.share-invite-btn').forEach(btn => {
                btn.addEventListener('click', () => this.showInviteShare(btn.dataset.inviteEmail));
            });
            invitesList.querySelectorAll('.cancel-invite-btn').forEach(btn => {
                btn.addEventListener('click', async () => {
                    await Storage.cancelInvite(btn.dataset.inviteId);
                    await this.renderMembersList(financaId);
                });
            });
        } else {
            invitesSection.classList.add('hidden');
        }
    },

    async sendInvite() {
        const email = document.getElementById('invite-email').value.trim();
        const role  = document.getElementById('invite-role').value;
        if (!email || !this.activeFinanca) { document.getElementById('invite-email').focus(); return; }
        const btn = document.getElementById('invite-send');
        btn.disabled = true; btn.textContent = '...';
        try {
            const { result, emailRes } = await this._inviteFlow(this.activeFinanca, email, role);
            document.getElementById('invite-email').value = '';
            await this.renderMembersList(this.activeFinanca.id);
            if (result === 'added') {
                this.hideInviteShare();
                this.showToast('✅ Membro adicionado diretamente!');
            } else {
                const note = this._inviteEmailNote(emailRes);
                this.showInviteShare(email, { note: note.text });
                this.showToast(note.ok ? '✅ Convite registrado e e-mail enviado' : '✅ Convite registrado — compartilhe o link (veja abaixo)');
            }
        } catch (e) {
            this.showToast('❌ ' + e.message, true);
        } finally {
            btn.disabled = false; btn.textContent = 'Enviar';
        }
    },

    // ─── Compartilhar carteira: painel dentro da lista de carteiras ───────────
    _financaSharePanelHtml(f) {
        return `
        <div data-fs-panel="${f.id}" class="mb-2 p-3 rounded-xl bg-emerald-50/60 border border-emerald-100">
            <div class="text-xs font-semibold text-emerald-800 mb-2">👥 Compartilhar “${this._escHtml(f.name)}”</div>
            <div class="flex gap-2">
                <input data-fs-email type="email" inputmode="email" autocomplete="off" placeholder="E-mail"
                    class="flex-1 min-w-0 border-2 border-gray-200 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:border-emerald-500">
                <select data-fs-role class="border-2 border-gray-200 rounded-xl px-1.5 py-2 text-xs bg-white focus:outline-none focus:border-emerald-500" aria-label="Permissão">
                    <option value="membro">Membro</option>
                    <option value="admin">Admin</option>
                    <option value="visualizador">Só ver</option>
                </select>
                <button data-fs-send class="px-3 py-2 bg-emerald-600 text-white rounded-xl text-sm font-medium flex-shrink-0">Convidar</button>
            </div>
            <p class="text-[11px] text-gray-500 mt-1.5">Quem já tem conta entra na hora. Quem ainda não tem recebe um <b>e-mail com o passo a passo</b> para criar a conta.</p>
            <div data-fs-msg class="hidden text-xs mt-2 font-medium"></div>
            <div data-fs-share class="hidden mt-2"></div>
            <div data-fs-lists class="mt-3"></div>
            <button data-fs-more class="text-[11px] text-gray-500 underline mt-2">Mais opções (vincular meus lançamentos)</button>
        </div>`;
    },

    _shareBox() {
        return document.querySelector('[data-fs-share]') || document.getElementById('invite-share');
    },

    // Texto para o resultado do envio do e-mail de convite
    _inviteEmailNote(res) {
        if (res?.ok) return { text: '✉️ E-mail de convite enviado! Se quiser, avise também por mensagem:', ok: true };
        const why = {
            too_soon:      `Já enviamos um e-mail há pouco${res?.retry ? ` (tente de novo em ${Math.ceil(res.retry / 60)} min)` : ''}.`,
            limit_reached: 'O limite de e-mails deste convite foi atingido.',
            hourly_limit:  'Você enviou muitos convites na última hora.',
            forbidden:     'Só quem administra a carteira pode enviar convites.',
            local:         'Sem conexão com a nuvem.',
            not_configured:'O envio de e-mails ainda não foi configurado.',
        }[res?.code] || 'Não foi possível enviar o e-mail agora.';
        return { text: `⚠️ ${why} Compartilhe o convite manualmente:`, ok: false };
    },

    // Registra o convite (ou adiciona direto) e, se a pessoa ainda não tem conta, pede o envio do e-mail.
    async _inviteFlow(financa, email, role) {
        email = email.trim();
        const result = await Storage.inviteMember(financa.id, email, role);
        let emailRes = null;
        if (result !== 'added') emailRes = await Storage.sendInviteEmail(financa.id, email.toLowerCase());
        // Carteira "individual" que ganha participante passa a ser "compartilhada"
        if (financa.type === 'individual') {
            try { await Storage.updateFinanca(financa.id, { type: 'compartilhada' }); financa.type = 'compartilhada'; } catch (_) {}
        }
        return { result, emailRes };
    },

    _bindFinancaSharePanel(panel) {
        const fid    = panel.dataset.fsPanel;
        const f      = this.financas.find(x => x.id === fid);
        const input  = panel.querySelector('[data-fs-email]');
        const roleEl = panel.querySelector('[data-fs-role]');
        const sendEl = panel.querySelector('[data-fs-send]');
        const msgEl  = panel.querySelector('[data-fs-msg]');
        const say = (t, bad) => { msgEl.textContent = t; msgEl.classList.toggle('hidden', !t); msgEl.classList.toggle('text-red-600', !!bad); msgEl.classList.toggle('text-emerald-700', !bad); };
        const send = async () => {
            const email = input.value.trim();
            if (!email) { input.focus(); return; }
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { say('Digite um e-mail válido.', true); input.focus(); return; }
            sendEl.disabled = true; sendEl.textContent = '...'; say('');
            try {
                const { result, emailRes } = await this._inviteFlow(f, email, roleEl.value);
                input.value = '';
                if (result === 'added') {
                    this.hideInviteShare();
                    say('✅ Essa pessoa já tem conta: foi adicionada à carteira.');
                } else {
                    const note = this._inviteEmailNote(emailRes);
                    say(note.ok ? '✅ Convite registrado e e-mail enviado.' : '✅ Convite registrado.', false);
                    this.showInviteShare(email, { note: note.text });
                }
                await this._renderInlineLists(fid);
                this.renderFinancaSwitcher();
            } catch (e) {
                say('❌ ' + (e.message || 'Não foi possível convidar.'), true);
            } finally { sendEl.disabled = false; sendEl.textContent = 'Convidar'; }
        };
        sendEl.addEventListener('click', e => { e.stopPropagation(); send(); });
        input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); send(); } });
        panel.addEventListener('click', e => e.stopPropagation());
        panel.querySelector('[data-fs-more]').addEventListener('click', () => this.openShareModal(f));
        this._renderInlineLists(fid);
        setTimeout(() => { try { input.focus({ preventScroll: true }); panel.scrollIntoView({ block: 'nearest' }); } catch (_) {} }, 50);
    },

    async _renderInlineLists(fid) {
        const box = document.querySelector(`[data-fs-panel="${fid}"] [data-fs-lists]`);
        if (!box) return;
        let members = [], invites = [];
        try { [members, invites] = await Promise.all([Storage.getMembers(fid), Storage.getPendingInvites(fid)]); } catch (_) {}
        if (!document.body.contains(box)) return;
        const roleLabel = r => r === 'admin' ? '⭐ Admin' : r === 'visualizador' ? '👁 Só ver' : '👤 Membro';
        const row = (icon, title, sub, actions) => `
            <div class="flex items-center gap-2 py-1.5 border-b border-emerald-100/70 last:border-0">
                <div class="w-7 h-7 rounded-full bg-white flex items-center justify-center text-xs flex-shrink-0">${icon}</div>
                <div class="flex-1 min-w-0"><div class="text-xs font-medium text-gray-800 truncate">${title}</div><div class="text-[11px] text-gray-400">${sub}</div></div>
                ${actions}
            </div>`;
        const mHtml = members.map(m => row(this._escHtml((m.email || 'U').charAt(0).toUpperCase()), this._escHtml(m.email || 'Usuário'), roleLabel(m.role),
            m.user_id !== Auth.user?.id ? `<button class="text-gray-300 hover:text-red-400 text-base fs-remove-member" data-member-id="${m.id}" title="Remover">✕</button>` : '<span class="text-[11px] text-emerald-600 font-medium">Você</span>')).join('');
        const iHtml = invites.map(inv => row('⏳', this._escHtml(inv.email), inv.emailed_at ? '✉️ E-mail enviado · aguardando a pessoa criar a conta' : 'Aguardando a pessoa criar a conta',
            `<button class="text-[11px] font-semibold text-emerald-700 px-1.5 py-1 rounded-lg bg-white fs-resend" data-email="${this._escHtml(inv.email)}" title="Reenviar e-mail">✉️ Reenviar</button>
             <button class="text-[11px] font-semibold text-emerald-700 px-1.5 py-1 rounded-lg bg-white fs-share-inv" data-email="${this._escHtml(inv.email)}" title="Compartilhar por mensagem">📨</button>
             <button class="text-gray-300 hover:text-red-400 text-base fs-cancel-inv" data-invite-id="${inv.id}" title="Cancelar convite">✕</button>`)).join('');
        box.innerHTML = (mHtml ? `<div class="text-[11px] font-semibold text-gray-500 uppercase mb-1">Participantes</div>${mHtml}` : '')
                      + (iHtml ? `<div class="text-[11px] font-semibold text-gray-500 uppercase mt-2 mb-1">Convites pendentes</div>${iHtml}` : '');
        const msgEl = box.closest('[data-fs-panel]').querySelector('[data-fs-msg]');
        const say = (t, bad) => { msgEl.textContent = t; msgEl.classList.remove('hidden'); msgEl.classList.toggle('text-red-600', !!bad); msgEl.classList.toggle('text-emerald-700', !bad); };
        box.querySelectorAll('.fs-remove-member').forEach(b => b.addEventListener('click', async () => {
            if (!confirm('Remover este participante?')) return;
            try { await Storage.removeMember(fid, b.dataset.memberId); await this._renderInlineLists(fid); } catch (_) { say('❌ Erro ao remover', true); }
        }));
        box.querySelectorAll('.fs-cancel-inv').forEach(b => b.addEventListener('click', async () => {
            try { await Storage.cancelInvite(b.dataset.inviteId); await this._renderInlineLists(fid); } catch (_) { say('❌ Erro ao cancelar', true); }
        }));
        box.querySelectorAll('.fs-share-inv').forEach(b => b.addEventListener('click', () => this.showInviteShare(b.dataset.email)));
        box.querySelectorAll('.fs-resend').forEach(b => b.addEventListener('click', async () => {
            b.disabled = true;
            const res = await Storage.sendInviteEmail(fid, b.dataset.email);
            const note = this._inviteEmailNote(res);
            say(res.ok ? '✅ E-mail reenviado.' : note.text.replace(/ Compartilhe.*$/, ''), !res.ok);
            b.disabled = false;
            if (res.ok) await this._renderInlineLists(fid);
        }));
    },

    // ─── Compartilhar convite por mensagem (WhatsApp / e-mail / copiar) ───────

    _inviteMessage(email) {
        const nome = this.activeFinanca?.name || 'Minhas Carteiras';
        const url  = location.origin + '/';
        return `Oi! Convidei você para a carteira "${nome}" no Minhas Carteiras. Para entrar:\n` +
               `1) Acesse ${url}\n` +
               `2) Toque em "Criar conta" usando exatamente este e-mail: ${email}\n` +
               `3) Confirme o e-mail que você vai receber e entre.\n` +
               `A carteira aparece automaticamente para você. (O convite vale por 30 dias.)`;
    },
    hideInviteShare() {
        document.querySelectorAll('[data-fs-share], #invite-share').forEach(box => { box.classList.add('hidden'); box.innerHTML = ''; });
    },
    showInviteShare(email, opts = {}) {
        const box = this._shareBox();
        if (!box || !email) return;
        const msg  = this._inviteMessage(email);
        const wa   = 'https://wa.me/?text=' + encodeURIComponent(msg);
        const nome = this.activeFinanca?.name || 'Minhas Carteiras';
        const mail = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent('Convite: carteira ' + nome)}&body=${encodeURIComponent(msg)}`;
        box.innerHTML = `
            <div class="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                <div class="font-semibold mb-1">📨 Envie este convite para <span class="break-all">${this._escHtml(email)}</span></div>
                <div class="text-emerald-800/80 mb-2">${this._escHtml(opts.note || 'Essa pessoa ainda não tem conta. Ela precisa criar a conta com este e-mail para a carteira aparecer.')}</div>
                <pre class="whitespace-pre-wrap break-words font-sans bg-white border border-emerald-100 rounded-lg p-2 text-[11px] text-gray-700 mb-2" id="invite-share-text">${this._escHtml(msg)}</pre>
                <div class="flex flex-wrap gap-2">
                    <a href="${wa}" target="_blank" rel="noopener" class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold" id="invite-share-wa">WhatsApp</a>
                    <a href="${mail}" class="px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-700 font-semibold" id="invite-share-mail">E-mail</a>
                    <button type="button" class="px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-700 font-semibold" id="invite-share-copy">Copiar texto</button>
                    ${navigator.share ? '<button type="button" class="px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-700 font-semibold" id="invite-share-native">Compartilhar…</button>' : ''}
                    <button type="button" class="px-3 py-1.5 rounded-lg text-gray-400" id="invite-share-close">Fechar</button>
                </div>
            </div>`;
        box.classList.remove('hidden');
        document.getElementById('invite-share-copy')?.addEventListener('click', async e => {
            const b = e.currentTarget;
            try { await navigator.clipboard.writeText(msg); b.textContent = '✅ Copiado'; }
            catch { const r = document.createRange(); r.selectNodeContents(document.getElementById('invite-share-text')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); b.textContent = 'Selecionado: copie'; }
            setTimeout(() => { b.textContent = 'Copiar texto'; }, 2000);
        });
        document.getElementById('invite-share-native')?.addEventListener('click', () => { navigator.share({ title: 'Convite — Minhas Carteiras', text: msg }).catch(() => {}); });
        document.getElementById('invite-share-close')?.addEventListener('click', () => this.hideInviteShare());
        box.scrollIntoView({ block: 'nearest' });
    },

    async linkTransactionsToFinanca() {
        if (!this.activeFinanca || !Storage.isCloud) return;
        const btn = document.getElementById('link-txns-btn');
        btn.disabled = true; btn.textContent = 'Vinculando...';
        try {
            const { data, error } = await Storage.db.rpc('link_my_transactions_to_financa', { fid: this.activeFinanca.id });
            if (error) throw error;
            const n = data ?? 0;
            this.showToast(`✅ ${n} lançamento${n !== 1 ? 's' : ''} vinculado${n !== 1 ? 's' : ''}!`);
            document.getElementById('link-txns-section').classList.add('hidden');
            await this.renderCurrentTab();
        } catch (e) {
            this.showToast('❌ Erro ao vincular: ' + e.message, true);
        } finally {
            btn.disabled = false; btn.textContent = '🔗 Vincular meus lançamentos a esta carteira';
        }
    },

    async manualCheckInvites() {
        const sub = document.getElementById('check-invites-sub');
        sub.textContent = 'Verificando...';
        try {
            const invites = await Storage.checkMyInvites();
            if (!invites.length) {
                sub.textContent = 'Nenhum convite pendente encontrado.';
                return;
            }
            this.closeFinancaModal();
            await this.showPendingInvitesModal(invites);
        } catch (e) {
            sub.textContent = 'Erro ao verificar: ' + e.message;
        }
    },

    async showInviteNotification(invites) {
        // Show persistent banner instead of confirm() dialog
        const banner   = document.getElementById('invite-banner');
        const bannerTx = document.getElementById('invite-banner-text');
        this._pendingInvites = invites;
        const names = invites.map(i => `${i.financa?.emoji || '💰'} ${i.financa?.name || 'Carteira'}`).join(', ');
        bannerTx.textContent = `Convite${invites.length > 1 ? 's' : ''}: ${names}`;
        banner.classList.remove('hidden');
        // Offset tab content so banner doesn't overlap
        document.getElementById('tab-home').style.paddingTop = '52px';
    },

    async showPendingInvitesModal(invites) {
        invites = invites || this._pendingInvites || [];
        for (const invite of invites) {
            const financa = invite.financa;
            const name = `${financa?.emoji || '💰'} ${financa?.name || 'uma carteira'}`;
            if (!confirm(`Você foi convidado para "${name}". Aceitar?`)) continue;
            try {
                await Storage.acceptInvite(invite.id, invite.financa_id);
                this.showToast(`✅ Agora você faz parte de "${name}"!`);
            } catch (e) {
                this.showToast('❌ Erro ao aceitar convite: ' + e.message, true);
            }
        }
        document.getElementById('invite-banner').classList.add('hidden');
        document.getElementById('tab-home').style.paddingTop = '';
        this._pendingInvites = [];
        await this.loadFinancas();
        await this.renderCurrentTab();
    },

    // ─── Navigation ───────────────────────────────────────────────────────────
    bindNav() {
        document.querySelectorAll('[data-tab]').forEach(btn => {
            btn.addEventListener('click', () => this.switchTab(btn.dataset.tab));
        });
        // "Categorias — Ver tudo"
        document.getElementById('open-categories-btn')?.addEventListener('click', () => this.openCategoryModal());
        // "Lembretes — Ver tudo"
        document.getElementById('reminders-manage-link')?.addEventListener('click', () => this.openRemindersModal());
        // Aba Investimentos: botão do cabeçalho ("+ Aporte" na Carteira, "+ Cofrinho" nos Cofrinhos)
        document.getElementById('inv-new-aporte-top')?.addEventListener('click', () => {
            if (Cofrinhos.view === 'cofrinhos') Cofrinhos.openForm();
            else this._newAporte();
        });
        Cofrinhos.bind();
    },

    async switchTab(tab) {
        this.currentTab = tab;
        document.querySelectorAll('.tab-page').forEach(p => p.classList.add('hidden'));
        document.getElementById(`tab-${tab}`).classList.remove('hidden');
        document.querySelectorAll('[data-tab]').forEach(b => {
            b.classList.toggle('tab-active', b.dataset.tab === tab);
        });
        await this.renderCurrentTab();
    },

    // ─── Atalhos do ícone do app (manifest "shortcuts" → ?action=) ──────────────────────────────────────
    LAUNCH_ACTIONS: ['new-expense', 'new-income', 'history'],          // allowlist fixa: qualquer outro valor é ignorado
    _cleanActionUrl() {
        try { const u = new URL(location.href); u.searchParams.delete('action'); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch (_) {}
    },
    _captureLaunchAction() {
        try {
            const u = new URL(location.href);
            if (!u.searchParams.has('action')) return;
            const a = u.searchParams.get('action');
            if (this.LAUNCH_ACTIONS.includes(a)) sessionStorage.setItem('pending_action', a);
            else this._cleanActionUrl();                              // valor desconhecido: ignora e limpa
        } catch (_) {}
    },
    // Executa a ação pendente SÓ depois do login e das carteiras carregadas; então limpa a URL
    runPendingAction() {
        let a = null; try { a = sessionStorage.getItem('pending_action'); } catch (_) {}
        if (!a || !this.LAUNCH_ACTIONS.includes(a)) return;
        const logado = (typeof IS_SUPABASE_CONFIGURED !== 'undefined' ? !IS_SUPABASE_CONFIGURED : true) || !!Auth.user;
        if (!logado || !this._financasLoaded) return;
        try { sessionStorage.removeItem('pending_action'); } catch (_) {}
        this._cleanActionUrl();
        if (a === 'history') return this.switchTab('history');
        Metrics.begin('atalho', 0);
        return this.openModal({ type: a === 'new-income' ? 'entrada' : 'saida', focusValue: true });
    },

    // ─── Quick Input ──────────────────────────────────────────────────────────
    bindQuickInput() {
        const input = document.getElementById('quick-input');
        const btn   = document.getElementById('quick-send');
        // Botão + abre o modal diretamente (sem campo de texto visível)
        btn.addEventListener('click', () => {
            const text = input.value.trim();
            if (text) this.processQuickInput();
            else this.openModal({ focusValue: true });
        });
        input.addEventListener('keydown', e => { if (e.key === 'Enter') this.processQuickInput(); });
        document.querySelectorAll('[data-quick-cat]').forEach(btn => {
            btn.addEventListener('click', () => {
                this.openModal({
                    category:    btn.dataset.quickCat,
                    type:        btn.dataset.quickType || 'saida',
                    description: btn.dataset.quickLabel || btn.dataset.quickCat
                });
            });
        });
    },

    processQuickInput() {
        const input  = document.getElementById('quick-input');
        const text   = input.value.trim();
        if (!text) { this.openModal({ focusValue: true }); return; }
        input.value  = '';
        Metrics.begin('texto', 1);
        // Comando composto? ("gasolina 200 e mercado 150")
        if (this.handleCompoundCommand(text)) return;
        const parsed = NLP.parse(text);
        this.openModal({ ...parsed, focusValue: !parsed.value });
    },

    // ─── Modal ────────────────────────────────────────────────────────────────
    bindModal() {
        document.getElementById('modal-close').addEventListener('click',  () => this.closeModal());
        document.getElementById('modal-cancel').addEventListener('click', () => this.closeModal());
        document.getElementById('modal-voice-btn')?.addEventListener('click', () => this._startModalVoice());
        document.getElementById('modal-save').addEventListener('click',   () => this.saveModal());
        document.getElementById('modal-end-recurring-btn')?.addEventListener('click', () => this._endCurrentRecurring());
        document.getElementById('modal-overlay').addEventListener('click', e => {
            if (e.target === e.currentTarget) this.closeModal();
        });
        document.getElementById('modal-types-container').addEventListener('click', e => {
            const btn = e.target.closest('[data-type-btn]');
            if (!btn) return;
            this.selectModalType(btn.dataset.typeBtn);
            if (this._catIsDefault && !this.editingId) this.renderCategorySelect(''); // a padrão depende do tipo (Entrada/Saída)
        });
        document.getElementById('manage-types-link')?.addEventListener('click', () => this.openTypesModal());

        // Picker de finança no modal
        document.getElementById('modal-financa-picker')?.addEventListener('click', () => {
            this.openFinancaSelectModal(selectedId => {
                const activeId = this.activeFinanca?.id || null;
                const isSame   = selectedId === activeId || (!selectedId && !activeId);
                if (isSame) {
                    // Mesmo perfil: sem confirmação, só atualiza display
                    this._modalFinancaId = null;
                    this._renderModalFinancaPicker();
                    return;
                }
                // Perfil diferente: pergunta se quer trocar
                this._showFinancaConfirm(
                    selectedId,
                    async () => {
                        // Sim: muda perfil ativo + lançamento vai para o novo perfil
                        const newF = selectedId
                            ? this.financas.find(x => x.id === selectedId)
                            : { id: null, name: 'Pessoal', emoji: '💰', type: 'individual' };
                        this.activeFinanca = newF;
                        Storage.setActiveFinanca(newF?.id || null);
                        this.renderFinancaSwitcher();
                        await Storage.syncCustomTypesFromCloud();
                await Promise.all([this.loadCategories(), this.loadReminders(), this.loadTransactionTypes()]);
                        this._modalFinancaId = null; // null = usa o perfil ativo (já trocado)
                        this._renderModalFinancaPicker();
                    },
                    () => {
                        // Não: mantém perfil atual, lançamento fica no perfil ativo
                        this._modalFinancaId = null;
                        this._renderModalFinancaPicker();
                    }
                );
            });
        });

        // Modal de seleção de finança
        document.getElementById('financa-select-close')?.addEventListener('click', () => this.closeFinancaSelectModal());
        document.getElementById('financa-select-modal')?.addEventListener('click', e => {
            if (e.target === e.currentTarget) this.closeFinancaSelectModal();
        });

        // Máscara de moeda no campo de valor
        document.getElementById('modal-value')?.addEventListener('input', e => {
            this._applyCurrencyMask(e.target);
        });

        // Picker de parcelas
        document.getElementById('modal-overlay')?.addEventListener('click', e => {
            const btn = e.target.closest('.installment-opt');
            if (!btn) return;
            const qty = btn.dataset.qty;
            if (qty === 'recurring') {
                // Sentinela especial: -1 significa recorrência sem fim
                this._installmentQty = -1;
            } else {
                this._installmentQty = parseInt(qty) || 1;
            }
            const customInput = document.getElementById('modal-installment-custom');
            if (customInput) customInput.value = '';
            this._renderInstallmentPicker();
        });
        document.getElementById('modal-installment-custom')?.addEventListener('input', e => {
            const v = parseInt(e.target.value);
            if (v >= 2 && v <= 48) {
                this._installmentQty = v;
                this._renderInstallmentPicker(true);
            }
        });
        // Atualiza preview quando a data muda
        document.getElementById('modal-date')?.addEventListener('change', () => {
            if ((this._installmentQty || 1) > 1) this._renderInstallmentPicker();
        });
        // Toggle "Valor por parcela" / "Valor total"
        document.querySelectorAll('.inst-mode-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                this._installmentValueMode = btn.dataset.instMode === 'total' ? 'total' : 'perInstallment';
                this._renderInstallmentPicker();
            });
        });
        // Atualiza preview quando o valor muda
        document.getElementById('modal-value')?.addEventListener('input', () => {
            if ((this._installmentQty || 1) > 1 || this._installmentQty === -1) this._renderInstallmentPicker();
        });

        // ── Nova categoria inline no modal de lançamento ──────────────────────
        document.getElementById('modal-new-cat-btn')?.addEventListener('click', () => {
            const panel = document.getElementById('modal-new-cat-panel');
            if (!panel) return;
            panel.classList.toggle('hidden');
            if (!panel.classList.contains('hidden')) {
                document.getElementById('modal-cat-name-input')?.focus();
                this._buildModalCatEmojiPicker();
            }
        });
        document.getElementById('modal-cat-cancel-btn')?.addEventListener('click', () => {
            document.getElementById('modal-new-cat-panel')?.classList.add('hidden');
            document.getElementById('modal-cat-name-input').value = '';
            document.getElementById('modal-cat-emoji-input').value = '📦';
            document.getElementById('modal-cat-emoji-btn').textContent = '📦';
        });
        document.getElementById('modal-cat-emoji-btn')?.addEventListener('click', () => {
            document.getElementById('modal-cat-emoji-picker')?.classList.toggle('hidden');
        });
        document.addEventListener('click', e => {
            if (!e.target.closest('#modal-cat-emoji-btn') && !e.target.closest('#modal-cat-emoji-picker')) {
                document.getElementById('modal-cat-emoji-picker')?.classList.add('hidden');
            }
        });
        document.getElementById('modal-cat-save-btn')?.addEventListener('click', () => this._saveModalNewCategory());
        document.getElementById('modal-cat-name-input')?.addEventListener('keydown', e => {
            if (e.key === 'Enter') this._saveModalNewCategory();
        });
        document.getElementById('modal-cat-name-input')?.addEventListener('input', e => {
            const sug = this._suggestEmoji(e.target.value);
            if (sug) {
                document.getElementById('modal-cat-emoji-input').value = sug;
                document.getElementById('modal-cat-emoji-btn').textContent = sug;
            }
        });

        // ── Sugestão de categoria por aprendizado ──────────────────────────────
        // Detecta quando o usuário escolhe a categoria manualmente
        document.getElementById('modal-category')?.addEventListener('change', () => {
            this._catUserPicked = true;
            this._catIsDefault = false;
            this._syncTypeToCategory(); // categoria de entrada/saída ajusta o tipo do lançamento
            const badge = document.getElementById('cat-learned-badge');
            if (badge) badge.classList.add('hidden'), badge.classList.remove('inline-flex');
            // Correção manual: aprende imediatamente com peso 2 (sobrepõe sugestão errada mais rápido)
            const desc = document.getElementById('modal-description')?.value?.trim();
            const cat  = document.getElementById('modal-category')?.value;
            if (desc && Storage.isFallbackCategory(cat)) this._forgetLearned(desc);
            else if (desc && cat) this._learnCategory(desc, cat, 2);
            this._checkReminderSuggestByCategory();
        });

        // ── Botões de sugestão de vínculo com lembrete ─────────────────────────
        document.getElementById('modal-rs-yes')?.addEventListener('click', () => {
            const suggest = document.getElementById('modal-reminder-suggest');
            const rid = suggest?.dataset.reminderId;
            if (!rid) return;
            this._reminderSourceId = rid;
            const r = this.reminders.find(x => x.id === rid);
            // Atualiza o badge de lembrete vinculado
            const reminderBadgeEl = document.getElementById('modal-reminder-badge');
            if (reminderBadgeEl && r) {
                reminderBadgeEl.innerHTML = `<span class="inline-flex items-center gap-1.5 text-xs bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-xl px-3 py-1.5 font-medium">
                    ${Utils.esc(r.emoji || '🔔')} Lembrete: <strong>${this._escHtml(r.name)}</strong> — todo dia ${r.day}
                </span>`;
                reminderBadgeEl.classList.remove('hidden');
            }
            suggest.style.display = 'none';
        });

        document.getElementById('modal-rs-no')?.addEventListener('click', () => {
            this._reminderSuggestDismissed = true;
            document.getElementById('modal-reminder-suggest').style.display = 'none';
        });

        let _learnDebounce = null;
        document.getElementById('modal-description')?.addEventListener('input', e => {
            clearTimeout(_learnDebounce);
            _learnDebounce = setTimeout(() => {
                // Não sobrescreve se o usuário já escolheu manualmente nesta sessão
                if (this._catUserPicked) return;

                const badge  = document.getElementById('cat-learned-badge');
                const catSel = document.getElementById('modal-category');
                const text   = e.target.value.trim();
                if (!text || !catSel) return;

                // 1) Keywords estáticos via NLP — prioridade máxima (curados, específicos)
                const has = n => !!n && !Storage.isFallbackCategory(n) && [...catSel.options].some(o => o.value === n); // só sugere o que existe na lista
                const nlpCat = NLP.extractCategoryStatic(text);
                // 2) 🆕 Histórico RECENTE (últimos 3 meses) — mais confiável que o mapa geral
                const recentResult = this._suggestFromRecent(text);
                // 3) Mapa aprendido geral (12+ meses) — fallback quando nada mais bater
                const learnedResult = this._suggestLearnedCategory(text);

                // Ordem: keyword estático > histórico recente > mapa aprendido geral
                let suggested, source, confidence;
                if (has(nlpCat)) {
                    suggested  = nlpCat;
                    source     = 'static';
                    confidence = 0;
                } else if (has(recentResult?.cat)) {
                    suggested  = recentResult.cat;
                    source     = 'recent';
                    confidence = recentResult.confidence;
                } else if (has(learnedResult?.cat)) {
                    suggested  = learnedResult.cat;
                    source     = 'learned';
                    confidence = learnedResult.confidence;
                } else {
                    suggested  = 'Outros';
                    source     = null;
                    confidence = 0;
                }

                if (suggested && suggested !== 'Outros') {
                    catSel.value = suggested;
                    this._catAuto = true;
                    this._catIsDefault = false;
                    // Categoria preenchida automaticamente (aprendizado/NLP) não dispara 'change',
                    // então sincroniza o tipo (Entrada/Saída) conforme a direção da categoria.
                    this._syncTypeToCategory();
                    if (badge) {
                        if (source === 'recent' || source === 'learned') {
                            badge.classList.remove('hidden');
                            badge.classList.add('inline-flex');
                            const icon  = source === 'recent'
                                ? (confidence >= 90 ? '🔥' : '📊')
                                : (confidence >= 70 ? '🧠' : confidence >= 40 ? '💡' : '❓');
                            const label = source === 'recent' ? 'Histórico recente' : 'Aprendido';
                            badge.textContent = `${icon} ${label} ${confidence}%`;
                        } else {
                            badge.classList.add('hidden');
                            badge.classList.remove('inline-flex');
                        }
                    }
                    this._checkReminderSuggestByCategory();
                } else {
                    // Nada combina com a nova descrição: desfaz a sugestão automática anterior
                    if (this._catAuto) { this._catAuto = false; this.renderCategorySelect(this._catBase); }
                    if (badge) badge.classList.add('hidden'), badge.classList.remove('inline-flex');
                }
            }, 300);
        });
    },

    // ─── Finança Select Modal ─────────────────────────────────────────────────
    openFinancaSelectModal(callback) {
        this._financaSelectCallback = callback;
        const list = document.getElementById('financa-select-list');
        // this.financas já inclui o perfil Pessoal — não adicionar entrada duplicada
        const all  = this.financas.length ? this.financas : [{ id: null, name: 'Pessoal', emoji: '💰', type: 'individual' }];
        list.innerHTML = all.map(f => {
            const currentId = this._financaSelectCallback === callback
                ? (this._modalFinancaId ?? (this.activeFinanca?.id || null))
                : (this._importFinancaId ?? (this.activeFinanca?.id || null));
            const isActive = (f.id === currentId) || (!f.id && !currentId);
            return `<button class="financa-select-item w-full flex items-center gap-3 px-3 py-3 rounded-xl border-2 transition-all ${isActive ? 'border-emerald-500 bg-emerald-50' : 'border-gray-100 bg-gray-50 hover:border-emerald-200'}" data-fid="${f.id || ''}">
                <span class="text-2xl">${Utils.esc(f.emoji || '💰')}</span>
                <div class="flex-1 text-left">
                    <p class="font-semibold text-gray-800 text-sm">${Utils.esc(f.name)}</p>
                    <p class="text-xs text-gray-400">${Utils.esc(this.walletTypeText(f))}</p>
                </div>
                ${isActive ? '<span class="text-emerald-600 text-lg">✓</span>' : ''}
            </button>`;
        }).join('');

        list.querySelectorAll('.financa-select-item').forEach(btn => {
            btn.addEventListener('click', () => {
                const fid = btn.dataset.fid || null;
                const cb = this._financaSelectCallback;
                this.closeFinancaSelectModal();
                if (cb) cb(fid);
            });
        });

        document.getElementById('financa-select-modal').classList.remove('hidden');
    },

    closeFinancaSelectModal() {
        document.getElementById('financa-select-modal').classList.add('hidden');
        this._financaSelectCallback = null;
    },

    _renderModalFinancaPicker() {
        const fid  = this._modalFinancaId;
        const f    = fid ? this.financas.find(x => x.id === fid) : this.activeFinanca;
        const name  = f?.name  || 'Pessoal';
        const emoji = f?.emoji || '💰';
        const type  = f?.type  || 'individual';

        document.getElementById('modal-financa-emoji').textContent = emoji;
        document.getElementById('modal-financa-name').textContent  = name;

        const typeEl = document.getElementById('modal-financa-type');
        if (typeEl) typeEl.textContent = this.walletTypeText(f || { id: null });

        // Gradiente e cor do dot conforme tipo
        const btn = document.getElementById('modal-financa-picker');
        const dot = document.getElementById('modal-financa-active-label');
        if (btn) {
            const configs = {
                familiar:      { bg: 'linear-gradient(135deg,#9333ea,#6b21a8)', border: '#7c3aed', dot: 'text-purple-200' },
                compartilhada: { bg: 'linear-gradient(135deg,#0d9488,#0f766e)', border: '#0d9488', dot: 'text-teal-200'   },
                individual:    { bg: 'linear-gradient(135deg,#059669,#065f46)', border: '#059669', dot: 'text-emerald-200'   },
            };
            const cfg = configs[type] || configs.individual;
            btn.style.background   = cfg.bg;
            btn.style.borderColor  = cfg.border;
            if (dot) dot.className = `text-[10px] font-bold uppercase tracking-widest leading-none mb-1 ${cfg.dot}`;
        }
    },

    _showFinancaConfirm(newFid, onConfirm, onCancel) {
        const f     = newFid ? this.financas.find(x => x.id === newFid) : null;
        const name  = f?.name  || 'Pessoal';
        const emoji = f?.emoji || '💰';

        document.getElementById('financa-confirm-emoji').textContent = emoji;
        document.getElementById('financa-confirm-msg').textContent =
            `A carteira ativa e este lançamento serão movidos para "${name}". Deseja continuar?`;

        const modal = document.getElementById('financa-confirm-modal');
        modal.classList.remove('hidden');

        // Recria os botões para não acumular listeners de chamadas anteriores
        const oldYes = document.getElementById('financa-confirm-yes');
        const oldNo  = document.getElementById('financa-confirm-no');
        const yesBtn = oldYes.cloneNode(true);
        const noBtn  = oldNo.cloneNode(true);
        oldYes.replaceWith(yesBtn);
        oldNo.replaceWith(noBtn);

        const close = () => modal.classList.add('hidden');
        yesBtn.addEventListener('click', () => { close(); onConfirm(); });
        noBtn.addEventListener('click',  () => { close(); if (onCancel) onCancel(); });
    },

    // ─── Currency mask helpers ────────────────────────────────────────────────
    _applyCurrencyMask(input) {
        const raw = input.value.replace(/\D/g, '');
        if (!raw) { input.value = ''; return; }
        const num     = parseInt(raw, 10) || 0;
        const str     = String(num).padStart(3, '0');
        const decPart = str.slice(-2);
        const intPart = (str.slice(0, -2) || '0').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        input.value   = intPart + ',' + decPart;
    },

    _toMaskedCurrency(num) {
        if (!num && num !== 0) return '';
        const [intRaw, dec] = Utils.roundMoney(num).toFixed(2).split('.');
        return intRaw.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + dec;
    },

    _parseMaskedCurrency(str) {
        if (!str) return 0;
        return parseFloat(str.replace(/\./g, '').replace(',', '.')) || 0;
    },

    // ─── Installment helpers ──────────────────────────────────────────────────
    _addMonths(dateStr, months) {
        if (!months) return dateStr;
        const [y, m, d] = dateStr.split('-').map(Number);
        const result = new Date(y, m - 1 + months, 1);
        const maxDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
        result.setDate(Math.min(d, maxDay));
        return Utils.localDateStr(result);
    },

    _renderInstallmentPicker(customActive = false) {
        const qty = this._installmentQty || 1;
        const isRecurring = qty === -1;
        document.querySelectorAll('.installment-opt').forEach(btn => {
            const bQtyRaw = btn.dataset.qty;
            const bQty    = bQtyRaw === 'recurring' ? -1 : parseInt(bQtyRaw);
            const active  = !customActive && bQty === qty;
            if (active && isRecurring) {
                btn.className = 'installment-opt px-3 py-1.5 rounded-xl text-xs font-semibold border-2 border-violet-500 bg-violet-50 text-violet-700 transition-all';
            } else if (active) {
                btn.className = 'installment-opt px-3 py-1.5 rounded-xl text-xs font-semibold border-2 border-emerald-500 bg-emerald-50 text-emerald-700 transition-all';
            } else if (bQtyRaw === 'recurring') {
                btn.className = 'installment-opt px-3 py-1.5 rounded-xl text-xs font-semibold border-2 border-gray-200 text-gray-500 hover:border-violet-400 transition-all';
            } else {
                btn.className = 'installment-opt px-3 py-1.5 rounded-xl text-xs font-semibold border-2 border-gray-200 text-gray-500 hover:border-emerald-300 transition-all';
            }
        });

        // Toggle Valor por parcela / Valor total — visível só quando há >1 parcelas finitas
        const modeWrap = document.getElementById('modal-installment-mode');
        if (modeWrap) {
            const showMode = qty > 1;
            modeWrap.classList.toggle('hidden', !showMode);
            if (showMode) {
                document.querySelectorAll('.inst-mode-btn').forEach(b => {
                    const active = b.dataset.instMode === this._installmentValueMode;
                    b.className = 'inst-mode-btn flex-1 text-[11px] font-semibold py-1.5 px-2 rounded-lg transition-all ' + (active ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500');
                });
            }
        }

        const preview = document.getElementById('modal-installment-preview');
        if (!preview) return;
        if (isRecurring) {
            preview.textContent = '♾️ Recorrente — 60 meses gerados. Encerre a qualquer momento no lançamento.';
            preview.className = 'text-xs text-violet-600 mt-1.5';
            preview.classList.remove('hidden');
        } else if (qty > 1) {
            const date = document.getElementById('modal-date')?.value;
            const enteredValue = this._parseMaskedCurrency(document.getElementById('modal-value')?.value || '') || 0;
            let valueLine = '';
            if (enteredValue > 0) {
                if (this._installmentValueMode === 'total') {
                    const partes = Utils.splitMoney(enteredValue, qty);
                    const igual = partes.every(v => v === partes[0]);
                    valueLine = igual
                        ? ` · ${qty}× de ${this.formatCurrency(partes[0])} (total ${this.formatCurrency(enteredValue)})`
                        : ` · ${this.formatCurrency(partes[0])} + ${qty - 1}× de ${this.formatCurrency(partes[partes.length - 1])} (total ${this.formatCurrency(enteredValue)})`;
                } else {
                    const total = enteredValue * qty;
                    valueLine = ` · ${qty}× de ${this.formatCurrency(enteredValue)} (total ${this.formatCurrency(total)})`;
                }
            }
            if (date) {
                const lastDate = this._addMonths(date, qty - 1);
                const [ly, lm] = lastDate.split('-');
                const lastMonth = new Date(Number(ly), Number(lm) - 1, 1)
                    .toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
                preview.textContent = `${qty} parcelas — até ${lastMonth}${valueLine}`;
                preview.className = 'text-xs text-emerald-600 mt-1.5';
                preview.classList.remove('hidden');
            } else if (valueLine) {
                preview.textContent = valueLine.replace(/^ · /, '');
                preview.className = 'text-xs text-emerald-600 mt-1.5';
                preview.classList.remove('hidden');
            }
        } else {
            preview.classList.add('hidden');
        }
    },

    _showInstallmentEditDialog(t, futureCount, totalCount) {
        return new Promise(resolve => {
            const modal = document.createElement('div');
            modal.className = 'fixed inset-0 bg-black/60 z-[90] flex items-center justify-center px-4';
            modal.innerHTML = `
                <div class="bg-white rounded-2xl w-full max-w-sm p-5 shadow-2xl">
                    <h3 class="font-bold text-gray-800 text-base mb-1">Alterar parcela?</h3>
                    <p class="text-sm text-gray-500 mb-4">Parcela ${t.installment_current} de ${t.installment_total}</p>
                    <div class="space-y-2">
                        <button id="_edit-single" class="w-full py-2.5 px-4 rounded-xl border-2 border-gray-200 text-gray-700 font-semibold text-sm text-left hover:bg-gray-50 transition-colors">
                            ✏️ Só esta parcela
                        </button>
                        ${futureCount > 1 ? `<button id="_edit-future" class="w-full py-2.5 px-4 rounded-xl border-2 border-emerald-200 text-emerald-700 font-semibold text-sm text-left hover:bg-emerald-50 transition-colors">
                            📅 Esta e as próximas (${futureCount})
                        </button>` : ''}
                        ${totalCount > 1 ? `<button id="_edit-all" class="w-full py-2.5 px-4 rounded-xl border-2 border-purple-200 text-purple-600 font-semibold text-sm text-left hover:bg-purple-50 transition-colors">
                            📦 Todas as parcelas (${totalCount})
                        </button>` : ''}
                        <button id="_edit-cancel" class="w-full py-2.5 rounded-xl border-2 border-gray-200 text-gray-400 text-sm hover:bg-gray-50 transition-colors">
                            Cancelar
                        </button>
                    </div>
                </div>`;
            document.body.appendChild(modal);
            const close = val => { modal.remove(); resolve(val); };
            modal.querySelector('#_edit-single')?.addEventListener('click', () => close('single'));
            modal.querySelector('#_edit-future')?.addEventListener('click', () => close('future'));
            modal.querySelector('#_edit-all')?.addEventListener('click',    () => close('all'));
            modal.querySelector('#_edit-cancel')?.addEventListener('click', () => close(null));
            modal.addEventListener('click', e => { if (e.target === modal) close(null); });
        });
    },

    _showInstallmentDeleteDialog(t, futureCount, totalCount) {
        return new Promise(resolve => {
            const modal = document.createElement('div');
            modal.className = 'fixed inset-0 bg-black/60 z-[90] flex items-center justify-center px-4';
            modal.innerHTML = `
                <div class="bg-white rounded-2xl w-full max-w-sm p-5 shadow-2xl">
                    <h3 class="font-bold text-gray-800 text-base mb-1">Excluir parcela?</h3>
                    <p class="text-sm text-gray-500 mb-4">Parcela ${t.installment_current} de ${t.installment_total}</p>
                    <div class="space-y-2">
                        <button id="_del-single" class="w-full py-2.5 px-4 rounded-xl border-2 border-gray-200 text-gray-700 font-semibold text-sm text-left hover:bg-gray-50 transition-colors">
                            🗑️ Só esta parcela
                        </button>
                        ${futureCount > 1 ? `<button id="_del-future" class="w-full py-2.5 px-4 rounded-xl border-2 border-orange-200 text-orange-600 font-semibold text-sm text-left hover:bg-orange-50 transition-colors">
                            📅 Esta e as próximas (${futureCount})
                        </button>` : ''}
                        ${totalCount > 1 ? `<button id="_del-all" class="w-full py-2.5 px-4 rounded-xl border-2 border-red-200 text-red-600 font-semibold text-sm text-left hover:bg-red-50 transition-colors">
                            ✕ Todas as parcelas (${totalCount})
                        </button>` : ''}
                        <button id="_del-cancel" class="w-full py-2.5 rounded-xl border-2 border-gray-200 text-gray-400 text-sm hover:bg-gray-50 transition-colors">
                            Cancelar
                        </button>
                    </div>
                </div>`;
            document.body.appendChild(modal);
            const close = val => { modal.remove(); resolve(val); };
            modal.querySelector('#_del-single')?.addEventListener('click', () => close('single'));
            modal.querySelector('#_del-future')?.addEventListener('click', () => close('future'));
            modal.querySelector('#_del-all')?.addEventListener('click',    () => close('all'));
            modal.querySelector('#_del-cancel')?.addEventListener('click', () => close(null));
            modal.addEventListener('click', e => { if (e.target === modal) close(null); });
        });
    },

    async openModal(data = {}) {
        if (!this.editingId && !Metrics._cur) Metrics.begin('formulario', 1);   // métrica local: método = formulário (texto/atalho já iniciaram o seu)
        // ── Se novo lançamento e usuário tem >1 perfil, pergunta qual usar antes de abrir ──
        if (!data.id && !data._financaChosen && this.financas.length > 1) {
            // Salva o _reminderSourceId atual (pode estar setado por quickAddFromReminder)
            const savedReminderId = this._reminderSourceId;
            // Limpa temporariamente para não vazar caso o usuário cancele o picker
            this._reminderSourceId = null;
            this.openFinancaSelectModal(selectedId => {
                // Restaura o vínculo com o lembrete antes de abrir o modal de verdade
                this._reminderSourceId = savedReminderId;
                this.openModal({ ...data, _financaChosen: true, _financaId: selectedId });
            });
            return;
        }

        this.editingId = data.id || null;
        // Inicializa seletor de finança:
        // • ao editar: usa a finança da transação
        // • ao criar com seleção prévia (_financaId): usa a escolhida
        // • ao criar sem seleção: usa a ativa (null = ativa)
        if (data._financaId !== undefined) {
            const activeId = this.activeFinanca?.id || null;
            const sameAsActive = data._financaId === activeId || (!data._financaId && !activeId);
            this._modalFinancaId = sameAsActive ? null : data._financaId;
        } else {
            this._modalFinancaId = data.financa_id || null;
        }
        this._renderModalFinancaPicker();
        document.getElementById('modal-overlay').classList.remove('hidden');

        // ── Carrega categorias, lembretes e tipos do perfil escolhido (se diferente do ativo) ──
        if (this._modalFinancaId && this._modalFinancaId !== (this.activeFinanca?.id || null)) {
            try {
                const [rawCats, rawRem] = await Promise.all([
                    Storage.getCategoriesForFinanca(this._modalFinancaId),
                    Storage.getRemindersForFinanca(this._modalFinancaId),
                ]);
                const seen = new Set();
                const deduped = rawCats.filter(c => {
                    const k = (c.name || '').trim().toLowerCase();
                    return seen.has(k) ? false : (seen.add(k), true);
                });
                // null = usa this.categories como fallback (renderCategorySelect trata)
                this._modalCategories = deduped.length ? this._sortCategories(deduped) : null;
                this._modalReminders = rawRem;
                // Tipos do perfil escolhido
                const prevFid = Storage.activeFinancaId;
                Storage.activeFinancaId = this._modalFinancaId;
                this.transactionTypes = await Storage.getTransactionTypes();
                Storage.activeFinancaId = prevFid;
            } catch (e) {
                console.warn('openModal: load for finança', e);
                this._modalCategories = null;
                this._modalReminders  = null;
            }
        } else {
            this._modalCategories = null; // usa this.categories (perfil ativo)
            this._modalReminders  = null; // usa this.reminders (perfil ativo)
            // Garante tipos do perfil ativo atualizados
            this.transactionTypes = await Storage.getTransactionTypes();
        }

        this._catUserPicked = false;            // reset: usuário ainda não escolheu categoria neste modal
        this._reminderSuggestDismissed = false; // reset: permite nova sugestão ao abrir modal
        // Preserva _reminderSourceId se já definido antes (ex.: quickAddFromReminder)
        // Caso contrário carrega o reminder_id da transação sendo editada (ou null para novo)
        if (!this._reminderSourceId) {
            this._reminderSourceId = data.reminder_id || null;
        }
        // Esconde banner de sugestão de lembrete
        const rSuggest = document.getElementById('modal-reminder-suggest');
        if (rSuggest) rSuggest.style.display = 'none';
        // Esconde badge de aprendizado ao abrir modal (evita vazamento)
        const _lb = document.getElementById('cat-learned-badge');
        if (_lb) _lb.classList.add('hidden'), _lb.classList.remove('inline-flex');
        document.getElementById('modal-title').textContent = this.editingId ? 'Editar Lançamento' : 'Novo Lançamento';
        document.getElementById('modal-value').value       = data.value ? this._toMaskedCurrency(data.value) : '';
        // Remove sufixo "(X/N)" ao editar parcela para o campo ficar limpo
        const cleanDesc = (data.description || '').replace(/\s*\(\d+\/\d+\)\s*$/, '');
        document.getElementById('modal-description').value = cleanDesc;
        document.getElementById('modal-date').value        = data.date || Utils.todayLocal();
        document.getElementById('modal-notes').value       = data.notes || '';
        this.renderModalTypeBtns();
        this.selectModalType(data.type || 'saida');
        // Editando: a categoria gravada continua na lista mesmo que tenha sido excluída da carteira
        this._modalKeepCat = this.editingId ? (data.category || null) : null;
        // Categoria adivinhada pelo texto/voz (data.original): "Outros" ali quer dizer "não reconheci" → padrão da carteira
        const guessed = !this.editingId && data.original !== undefined;
        const initialCat = guessed && Storage.isFallbackCategory(data.category) ? '' : (data.category || '');
        this._catAuto = guessed && !!initialCat;
        this._catBase = guessed ? '' : initialCat;
        this.renderCategorySelect(initialCat);
        // Novo lançamento: se a categoria pré-selecionada tem direção (entrada/saída),
        // o tipo acompanha — evita abrir uma categoria de Entrada como Saída.
        if (!this.editingId) this._syncTypeToCategory();
        // Seção de parcelas
        this._installmentQty = 1;
        this._installmentValueMode = 'perInstallment'; // reset ao abrir modal
        const installWrap    = document.getElementById('modal-installment-wrap');
        const pickerSection  = document.getElementById('modal-installment-picker-section');
        const infoSection    = document.getElementById('modal-installment-info');
        const customInput    = document.getElementById('modal-installment-custom');
        if (customInput) customInput.value = '';
        const recSection = document.getElementById('modal-recurring-info');
        if (installWrap && pickerSection && infoSection) {
            const isRecurring = data.installment_group_id
                && (Number(data.installment_total) === 0 || Storage.isRecurringGroup(data.installment_group_id));
            if (this.editingId && data.installment_group_id && isRecurring) {
                // Editando uma parcela RECORRENTE
                installWrap.classList.remove('hidden');
                pickerSection.classList.add('hidden');
                infoSection.classList.add('hidden');
                if (recSection) recSection.classList.remove('hidden');
                const num = document.getElementById('modal-recurring-info-num');
                if (num) num.textContent = `mês ${data.installment_current || '—'}`;
            } else if (this.editingId && data.installment_group_id) {
                // Editando uma parcela finita: mostra info, esconde picker
                installWrap.classList.remove('hidden');
                pickerSection.classList.add('hidden');
                infoSection.classList.remove('hidden');
                if (recSection) recSection.classList.add('hidden');
                const infoText = document.getElementById('modal-installment-info-text');
                if (infoText) infoText.textContent = `${data.installment_current}/${data.installment_total}`;
            } else if (this.editingId) {
                // Editando lançamento simples: esconde seção
                installWrap.classList.add('hidden');
                if (recSection) recSection.classList.add('hidden');
            } else {
                // Novo lançamento: mostra picker
                installWrap.classList.remove('hidden');
                pickerSection.classList.remove('hidden');
                infoSection.classList.add('hidden');
                if (recSection) recSection.classList.add('hidden');
                this._renderInstallmentPicker();
            }
        }
        this._setupAuthorPicker(data);
        // Renderiza área de vínculo com lembrete (sempre visível — botão de vincular/desvincular)
        this._renderReminderLinkArea();
        if (data.focusValue) setTimeout(() => document.getElementById('modal-value').focus(), 100);
        // Verifica sugestão de lembrete para a categoria já preenchida ao abrir
        setTimeout(() => this._checkReminderSuggestByCategory(), 50);
    },

    // Admin da carteira pode corrigir o autor (inserted_by_email) de um lançamento existente.
    async _setupAuthorPicker(data) {
        const wrap = document.getElementById('modal-author-wrap');
        const sel  = document.getElementById('modal-author');
        this._authorOrig = null; this._authorAllowed = false;
        if (!wrap || !sel) return;
        wrap.classList.add('hidden');
        if (!this.editingId || !Storage.isCloud) return;
        const fid = data.financa_id || this.activeFinanca?.id;
        const f = this.financas.find(x => x.id === fid);
        if (!fid || !f) return;
        const myId = Auth.user?.id, myEmail = Auth.user?.email;
        const editingId = this.editingId;
        let members = [];
        try { members = await Storage.getMembers(fid); } catch (_) { return; }
        if (this.editingId !== editingId) return; // modal mudou durante o carregamento
        // Carteira criada como "individual" que depois recebeu membros também conta como compartilhada:
        // vale o nº de membros reais, não o campo `type`.
        if (f.type === 'individual' && members.length < 2) return;
        const isAdmin = f.owner_id === myId || members.some(m => m.user_id === myId && m.role === 'admin');
        if (!isAdmin) return;
        const emails = [];
        const add = e => { e = (e || '').trim(); if (e && !emails.some(x => x.toLowerCase() === e.toLowerCase())) emails.push(e); };
        add(data.inserted_by_email); members.forEach(m => add(m.email)); add(myEmail);
        const cur = (data.inserted_by_email || '').trim();
        sel.innerHTML = (cur ? '' : '<option value="">(sem autor)</option>') +
            emails.map(e => `<option value="${this._escHtml(e)}">${this._escHtml(e)}</option>`).join('');
        sel.value = cur ? emails.find(e => e.toLowerCase() === cur.toLowerCase()) : '';
        this._authorOrig = cur; this._authorAllowed = true;
        wrap.classList.remove('hidden');
    },

    closeModal() {
        this._budgetSeen = null; document.getElementById('modal-budget-alert')?.classList.add('hidden');
        Metrics.cancel();               // fechou sem salvar (ao salvar, Metrics.end() já rodou)
        document.getElementById('modal-overlay').classList.add('hidden');
        this.editingId         = null;
        this._reminderSourceId = null;
        this._modalFinancaId   = null;
        this._modalCategories  = null; // limpa categorias temporárias do perfil escolhido
        this._modalReminders   = null; // limpa lembretes temporários do perfil escolhido
    },

    // ─── Vinculação com lembrete (retroativa / manual) ────────────────────────
    _renderReminderLinkArea() {
        const el = document.getElementById('modal-reminder-badge');
        if (!el) return;
        el.classList.remove('hidden');

        const linkedId = this._reminderSourceId;
        const linked   = linkedId ? this.reminders.find(r => r.id === linkedId) : null;

        if (linked) {
            el.innerHTML = `
                <div class="flex items-center gap-2 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
                    <span class="text-base">${Utils.esc(linked.emoji || '🔔')}</span>
                    <div class="flex-1 min-w-0 text-xs text-emerald-800">
                        Lembrete: <strong>${this._escHtml(linked.name)}</strong>
                        <div class="text-[10px] text-emerald-600">todo dia ${linked.day}</div>
                    </div>
                    <button id="modal-reminder-unlink" type="button"
                        class="text-xs text-emerald-700 border border-emerald-300 bg-white rounded-lg px-2 py-1 hover:bg-emerald-100" title="Desvincular">
                        ✕ Desvincular
                    </button>
                </div>`;
            document.getElementById('modal-reminder-unlink')?.addEventListener('click', (e) => {
                e.preventDefault();
                this._reminderSourceId = null;
                this._renderReminderLinkArea();
                this._checkReminderSuggestByCategory();
            });
        } else {
            // Botão para abrir seletor de lembrete
            const availableCount = this.reminders.filter(r => r.active !== false).length;
            const disabled = availableCount === 0;
            el.innerHTML = `
                <button id="modal-reminder-link-btn" type="button"
                    class="w-full flex items-center justify-center gap-2 border border-dashed border-gray-300 text-gray-500 rounded-xl px-3 py-2 text-xs font-semibold hover:border-emerald-400 hover:text-emerald-600 hover:bg-emerald-50 transition-colors ${disabled ? 'opacity-50 cursor-not-allowed' : ''}">
                    🔔 ${disabled ? 'Nenhum lembrete cadastrado' : 'Vincular a um lembrete'}
                </button>`;
            if (!disabled) {
                document.getElementById('modal-reminder-link-btn')?.addEventListener('click', (e) => {
                    e.preventDefault();
                    this._openReminderPicker();
                });
            }
        }
    },

    _openReminderPicker() {
        const reminders = (this.reminders || []).filter(r => r.active !== false);
        if (!reminders.length) return;

        // Cria overlay dinamicamente (evita adicionar mais HTML estático)
        const existing = document.getElementById('reminder-picker-overlay');
        if (existing) existing.remove();

        const wrap = document.createElement('div');
        wrap.id = 'reminder-picker-overlay';
        wrap.className = 'fixed inset-0 bg-black/60 z-[100] flex items-end justify-center';
        // Lista ordenada por nome
        const sorted = [...reminders].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));
        const currentSel = this._reminderSourceId;
        const currentDate = document.getElementById('modal-date')?.value || '';
        const currentDay  = currentDate ? parseInt(currentDate.slice(8, 10)) : null;
        wrap.innerHTML = `
            <div class="bg-white w-full max-w-md rounded-t-3xl shadow-xl overflow-hidden max-h-[85vh] flex flex-col">
                <div class="p-4 bg-emerald-600 text-white flex items-center justify-between">
                    <h3 class="font-bold text-lg">🔔 Vincular a lembrete</h3>
                    <button id="rem-picker-close" class="text-2xl leading-none">×</button>
                </div>
                <div class="p-3 border-b border-gray-100">
                    <input id="rem-picker-search" type="text" placeholder="🔎 Buscar lembrete..." class="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm">
                </div>
                <div id="rem-picker-list" class="overflow-y-auto flex-1 divide-y divide-gray-100">
                    ${sorted.map(r => {
                        const isSelected = r.id === currentSel;
                        const sameDay    = currentDay && r.day === currentDay;
                        const highlight  = isSelected ? 'bg-emerald-50 border-l-4 border-emerald-500'
                                        : sameDay   ? 'bg-yellow-50 border-l-4 border-yellow-300'
                                        : '';
                        const amt = r.amount > 0 ? this.formatCurrency(r.amount) : '';
                        return `
                        <button type="button" class="rem-picker-item w-full text-left px-4 py-3 hover:bg-gray-50 flex items-center gap-3 ${highlight}" data-id="${r.id}" data-name="${this._escHtml(r.name)}">
                            <span class="text-xl">${Utils.esc(r.emoji || '🔔')}</span>
                            <div class="flex-1 min-w-0">
                                <p class="text-sm font-semibold text-gray-800 truncate">${this._escHtml(r.name)}${isSelected ? ' <span class="text-emerald-600 text-xs">✓ vinculado</span>' : ''}${sameDay && !isSelected ? ' <span class="text-yellow-700 text-[10px]">📅 mesmo dia</span>' : ''}</p>
                                <p class="text-[11px] text-gray-500">Dia ${r.day}${r.category ? ' · ' + this._escHtml(r.category) : ''}${amt ? ' · ' + amt : ''}</p>
                            </div>
                        </button>`;
                    }).join('')}
                </div>
                <div class="p-3 bg-gray-50 border-t border-gray-200">
                    <button id="rem-picker-cancel" class="w-full bg-gray-200 text-gray-700 font-bold py-2.5 rounded-xl text-sm">Cancelar</button>
                </div>
            </div>`;
        document.body.appendChild(wrap);

        const close = () => wrap.remove();
        wrap.addEventListener('click', e => { if (e.target === wrap) close(); });
        document.getElementById('rem-picker-close')?.addEventListener('click', close);
        document.getElementById('rem-picker-cancel')?.addEventListener('click', close);

        // Busca em tempo real
        document.getElementById('rem-picker-search')?.addEventListener('input', e => {
            const q = e.target.value.toLowerCase().trim();
            wrap.querySelectorAll('.rem-picker-item').forEach(btn => {
                const name = btn.dataset.name.toLowerCase();
                btn.style.display = (!q || name.includes(q)) ? '' : 'none';
            });
        });

        // Clica em um item → vincula
        wrap.querySelectorAll('.rem-picker-item').forEach(btn => {
            btn.addEventListener('click', () => {
                this._reminderSourceId = btn.dataset.id;
                close();
                this._renderReminderLinkArea();
                this._checkReminderSuggestByCategory();
                this.showToast('✅ Lembrete vinculado', false, 1500);
            });
        });
    },

    // Verifica se há lembrete com a categoria selecionada e exibe sugestão de vínculo
    _checkReminderSuggestByCategory() {
        const suggest = document.getElementById('modal-reminder-suggest');
        if (!suggest) return;

        // Não sugere se: já há lembrete vinculado ou usuário dispensou
        if (this._reminderSourceId || this._reminderSuggestDismissed) {
            suggest.style.display = 'none';
            return;
        }

        const selectedCat = document.getElementById('modal-category')?.value;
        if (!selectedCat || selectedCat === 'Outros' || !selectedCat.trim()) {
            suggest.style.display = 'none';
            return;
        }

        // Usa lembretes do perfil escolhido no modal (ou do perfil ativo)
        const reminders = this._modalReminders ?? this.reminders;
        const match = reminders.find(r =>
            r.category && r.category === selectedCat && !this.isReminderPaid(r.id)
        );

        if (!match) {
            suggest.style.display = 'none';
            return;
        }

        // Exibe sugestão
        const nameEl  = document.getElementById('modal-rs-name');
        const emojiEl = document.getElementById('modal-rs-emoji');
        if (nameEl)  nameEl.textContent  = match.name;
        if (emojiEl) emojiEl.textContent = match.emoji || '🔔';
        suggest.dataset.reminderId = match.id;
        suggest.style.display = 'flex';
    },

    // Encerra a recorrência a partir da transação sendo editada (inclusive)
    async _endCurrentRecurring() {
        if (!this.editingId) return;
        try {
            const all = await Storage.getTransactions();
            const current = all.find(t => t.id === this.editingId);
            if (!current || !current.installment_group_id) {
                this.showToast('❌ Este lançamento não é recorrente', true);
                return;
            }
            const fromDate = current.date;
            const future = all.filter(t =>
                t.installment_group_id === current.installment_group_id &&
                t.date && t.date >= fromDate
            );
            const msg = `Encerrar a recorrência a partir de ${fromDate}?\n\nSerão removidas ${future.length} entradas futuras (incluindo esta).`;
            if (!confirm(msg)) return;
            const { deleted } = await Storage.endRecurringGroup(current.installment_group_id, fromDate);
            this.showToast(`✅ Recorrência encerrada (${deleted} entradas removidas)`);
            this.closeModal();
            await this.renderCurrentTab();
        } catch (e) {
            this.showToast('❌ Erro ao encerrar: ' + (e.message || ''), true);
        }
    },

    // true = pode salvar. Despesa de categoria com meta e >= 80% do limite: mostra o aviso e pede um segundo toque.
    async _budgetConfirmOk(value) {
        const box = document.getElementById('modal-budget-alert');
        const type = document.getElementById('modal-type').value, category = document.getElementById('modal-category').value || 'Outros';
        const date = document.getElementById('modal-date').value;
        const sig = `${type}|${category}|${value}|${date}`;
        if (this._budgetSeen === sig) return true;               // já viu o aviso para estes dados
        const isExp = t => Storage.getBehavior(t.type) === 'subtrai' && !Storage.getInvestRole(t.type);
        if (!(Storage.getBehavior(type) === 'subtrai' && !Storage.getInvestRole(type)) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { box?.classList.add('hidden'); return true; }
        let r = null;
        try {
            const monthTxns = await Storage.getTransactions({ month: date.slice(0, 7) });
            r = Budget.check({ goals: Storage.getGoals(), category, value, date, monthTxns, isExpense: isExp, ignoreId: this.editingId });
        } catch { return true; }
        if (!r) { box?.classList.add('hidden'); return true; }
        const danger = r.level === 'danger';
        box.className = `rounded-xl border px-3 py-2 text-xs ${danger ? 'bg-red-50 border-red-200 text-red-700' : 'bg-amber-50 border-amber-200 text-amber-800'}`;
        document.getElementById('modal-budget-text').innerHTML = (danger ? '⚠ ' : '⚠ ') + Budget.message(r);
        this._budgetSeen = sig;
        return false;
    },

    async saveModal() {
        const value = this._parseMaskedCurrency(document.getElementById('modal-value').value);
        if (!value || value <= 0) { this.shake(document.getElementById('modal-value')); return; }

        // Alerta de orçamento: avisa uma vez; o segundo toque em Salvar (sem mudar valor/categoria/data) lança mesmo assim.
        if (!(await this._budgetConfirmOk(value))) return;

        const installQty = !this.editingId ? (this._installmentQty || 1) : 1;
        const baseDesc   = (document.getElementById('modal-description').value || 'Sem descrição').slice(0, 290);

        const base = {
            value,
            type:        document.getElementById('modal-type').value,
            category:    document.getElementById('modal-category').value || 'Outros',
            description: baseDesc,
            date:        document.getElementById('modal-date').value,
            notes:       (document.getElementById('modal-notes').value || '').slice(0, 1000),
            // Se editando: envia reminder_id (ou null para desvincular).
            // Se novo lançamento: só inclui se houver vínculo.
            ...(this.editingId
                ? { reminder_id: this._reminderSourceId || null }
                : (this._reminderSourceId ? { reminder_id: this._reminderSourceId } : {})),
            ...(this.editingId && this._authorAllowed && document.getElementById('modal-author')?.value
                && document.getElementById('modal-author').value !== this._authorOrig
                ? { inserted_by_email: document.getElementById('modal-author').value } : {}),
            ...(!this.editingId && this._modalFinancaId ? { _targetFinancaId: this._modalFinancaId } : {})
        };

        const btn = document.getElementById('modal-save');
        btn.disabled = true;
        btn.textContent = installQty === -1 ? 'Criando recorrência...'
                        : installQty > 1     ? `Criando ${installQty} parcelas...`
                        :                       'Salvando...';

        try {
            let result;
            const wasEditing = !!this.editingId;
            if (this.editingId) {
                // Verifica se é parcela para perguntar escopo da edição
                const allTxns    = await Storage.getTransactions();
                const original   = allTxns.find(x => x.id === this.editingId);

                if (original?.installment_group_id) {
                    const groupTxns  = allTxns
                        .filter(x => x.installment_group_id === original.installment_group_id)
                        .sort((a, b) => a.installment_current - b.installment_current);
                    const futureTxns = groupTxns.filter(x => x.installment_current >= original.installment_current);

                    const choice = await this._showInstallmentEditDialog(original, futureTxns.length, groupTxns.length);
                    if (!choice) {
                        btn.disabled = false; btn.textContent = 'Salvar';
                        return;
                    }
                    const toUpdate = choice === 'all' ? groupTxns : choice === 'future' ? futureTxns : [original];
                    const isRec = Number(original.installment_total) === 0 || Storage.isRecurringGroup(original.installment_group_id);
                    for (const tx of toUpdate) {
                        // Se editar APENAS esta parcela, respeita a nova data do form.
                        // Se editar todas/futuras, mantém a data individual (uma por mês).
                        const newDate = choice === 'single' ? base.date : tx.date;
                        // Recorrentes não têm sufixo X/N na descrição
                        const newDesc = isRec ? baseDesc : `${baseDesc} (${tx.installment_current}/${tx.installment_total})`;
                        await Storage.updateTransaction(tx.id, {
                            ...base,
                            date:        newDate,
                            description: newDesc,
                        });
                    }
                } else {
                    await Storage.updateTransaction(this.editingId, base);
                }
            } else if (installQty === -1) {
                // ♾️ Recorrente: gera 60 meses adiante como buffer; usuário encerra quando quiser.
                // Usa installment_total = 0 como sentinela para "recorrente" (não mostra X/N).
                const groupId = 'rec_' + Date.now().toString(36);
                const BUFFER_MONTHS = 60;
                const txns = Array.from({ length: BUFFER_MONTHS }, (_, i) => ({
                    ...base,
                    date:                 this._addMonths(base.date, i),
                    description:          baseDesc, // sem sufixo "N/M" para recorrentes
                    installment_group_id: groupId,
                    installment_current:  i + 1,
                    installment_total:    0, // 0 = recorrente/sem fim
                }));
                await Storage.bulkAddTransactions(txns);
                // Marca o grupo como recorrente no localStorage (fonte da verdade local)
                Storage.markRecurringGroup(groupId, true);
            } else if (installQty > 1) {
                // Cria N transações, uma por mês
                // Se modo = 'total': valor informado é o total → divide por installQty
                // Se modo = 'perInstallment' (padrão): valor informado é o de cada parcela
                // Em centavos inteiros: a soma das parcelas é EXATAMENTE o total (sobra nas primeiras parcelas)
                const parcelas = this._installmentValueMode === 'total'
                    ? Utils.splitMoney(value, installQty)
                    : Array(installQty).fill(value);
                if (parcelas.some(v => !(v > 0))) {
                    btn.disabled = false; btn.textContent = 'Salvar';
                    this.shake(document.getElementById('modal-value'));
                    this.showToast('Valor total pequeno demais para esse número de parcelas', true);
                    return;
                }
                const groupId = 'inst_' + Date.now().toString(36);
                const txns = Array.from({ length: installQty }, (_, i) => ({
                    ...base,
                    value:                parcelas[i],
                    date:                 this._addMonths(base.date, i),
                    description:          `${baseDesc} (${i + 1}/${installQty})`,
                    installment_group_id: groupId,
                    installment_current:  i + 1,
                    installment_total:    installQty,
                }));
                await Storage.bulkAddTransactions(txns);
            } else {
                result = await Storage.addTransaction(base);
            }

            // Aprende associação descrição → categoria para sugestões futuras
            // (a categoria padrão, usada por falta de opção, não ensina nada)
            if (!this._catIsDefault) this._learnCategory(baseDesc, base.category);
            // Invalida cache do histórico recente para refletir o novo lançamento
            this._recentCatMap = null;
            this._recentCatMapLoadedAt = 0;
            setTimeout(() => this._buildRecentCategoryMap(true), 300);

            // Marca lembrete como pago se o modal foi aberto via "Registrar"
            const paidReminderId   = this._reminderSourceId;
            // Captura carteira-alvo ANTES de closeModal() limpá-la
            const savedToFinancaId = !this.editingId ? this._modalFinancaId : null;
            if (!wasEditing) Metrics.end();   // lançamento novo salvo: registra método, toques e segundos

            this.closeModal();

            // ── Troca carteira ativa se o lançamento foi para outra ──────────────
            const activeId = this.activeFinanca?.id || null;
            if (savedToFinancaId && savedToFinancaId !== activeId) {
                const newF = this.financas.find(f => f.id === savedToFinancaId);
                if (newF) {
                    this.activeFinanca = newF;
                    Storage.setActiveFinanca(newF.id);
                    this.renderFinancaSwitcher();
                    await Storage.syncCustomTypesFromCloud();
                    await Promise.all([
                        this.loadCategories(),
                        this.loadReminders(),
                        this.loadTransactionTypes()
                    ]);
                }
            }

            await this.renderCurrentTab();

            if (paidReminderId) {
                const rem = this.reminders.find(r => r.id === paidReminderId);
                const paidMonth = this._markReminderPaid(paidReminderId);
                this.renderRemindersHome();
                const [py, pm] = paidMonth.split('-');
                const monthLabel = new Date(Number(py), Number(pm) - 1, 1)
                    .toLocaleDateString('pt-BR', { month: 'long' });
                this.showToast(`✅ ${rem?.name || 'Lembrete'} pago — ${monthLabel}`);
            } else if (installQty > 1) {
                this.showToast(`✅ ${installQty} parcelas criadas!`);
            } else if (result?._constraintFallback) {
                this.showToast('⚠️ Salvo localmente. Para sincronizar, remova a restrição no Supabase (SQL: ALTER TABLE transactions DROP CONSTRAINT transactions_type_check)', true);
            } else {
                this.showToast(wasEditing ? '✅ Lançamento atualizado!' : '✅ Lançamento salvo!');
            }
        } catch (e) {
            this.showToast('❌ Erro ao salvar: ' + e.message, true);
        } finally {
            btn.disabled = false; btn.textContent = 'Salvar';
        }
    },

    updateModalColors(typeId) {
        const h    = document.getElementById('modal-header');
        const type = (this.transactionTypes || []).find(t => t.id === typeId);
        const hex  = type ? this._getTypeColorHex(type.color) : (typeId === 'entrada' ? '#22c55e' : '#ef4444');
        h.className    = 'p-4 text-white rounded-t-2xl';
        h.style.background = hex;
    },

    // ─── Transaction Types ────────────────────────────────────────────────────
    async loadTransactionTypes() {
        // Se online mas sem tipos customizados no cache, tenta sincronizar do Supabase
        // (cobre caso de iPhone que nunca sincronizou ou teve cache limpo)
        if (navigator.onLine && !Storage.getCustomTypes().length) {
            try { await Storage.syncCustomTypesFromCloud(); } catch (_) {}
        }
        this.transactionTypes = await Storage.getTransactionTypes();
    },

    _getTypeColorHex(color) {
        const map = { red: '#ef4444', green: '#22c55e', purple: '#a855f7', teal: '#14b8a6', orange: '#f97316', indigo: '#6366f1', pink: '#ec4899', yellow: '#eab308', gray: '#6b7280' };
        return map[color] || '#6b7280';
    },

    renderModalTypeBtns() {
        const container = document.getElementById('modal-types-container');
        if (!container) return;
        container.innerHTML = this.transactionTypes.map(t => {
            const hex = this._getTypeColorHex(t.color);
            return `<button data-type-btn="${t.id}"
                class="flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium border-2 transition-all"
                style="border-color:#e5e7eb;color:#374151;" data-hex="${hex}">
                ${Utils.esc(t.emoji)} ${Utils.esc(t.name)}
            </button>`;
        }).join('');
    },

    selectModalType(typeId) {
        const container = document.getElementById('modal-types-container');
        if (!container) return;
        container.querySelectorAll('[data-type-btn]').forEach(btn => {
            if (btn.dataset.typeBtn === typeId) {
                const hex = btn.dataset.hex;
                btn.style.borderColor      = hex;
                btn.style.backgroundColor  = hex + '22';
                btn.style.color            = hex;
            } else {
                btn.style.borderColor      = '#e5e7eb';
                btn.style.backgroundColor  = '';
                btn.style.color            = '#374151';
            }
        });
        document.getElementById('modal-type').value = typeId;
        this.updateModalColors(typeId);
    },

    // Ajusta o tipo (Entrada/Saída) conforme a direção configurada na categoria escolhida.
    // Só resolve conflito direto Entrada↔Saída: preserva Cartão, tipos customizados (CDB)
    // e categorias sem direção definida (type 'both', ex.: PIX, Outros).
    _syncTypeToCategory() {
        const sel = document.getElementById('modal-category');
        if (!sel) return;
        const cats = (this._modalCategories?.length) ? this._modalCategories : this.categories;
        const cat  = cats.find(c => c.name === sel.value);
        if (!cat || Storage.isFallbackCategory(cat.name)) return; // "Outros" recebe qualquer tipo
        const catType = cat.type;
        if (catType !== 'entrada' && catType !== 'saida') return; // 'both' → não força direção
        const current = document.getElementById('modal-type')?.value;
        const isDirectional = current === 'entrada' || current === 'saida';
        if (isDirectional && current !== catType) this.selectModalType(catType);
    },

    bindTypesUI() {
        const tModal = document.getElementById('types-modal');
        document.getElementById('types-modal-close')?.addEventListener('click', () => this.closeTypesModal());
        tModal?.addEventListener('click', e => { if (e.target === tModal) this.closeTypesModal(); });
        document.getElementById('type-add-btn')?.addEventListener('click', () => this.openTypeForm());

        const fModal = document.getElementById('type-form-modal');
        document.getElementById('type-form-close')?.addEventListener('click',   () => this.closeTypeForm());
        document.getElementById('type-form-cancel')?.addEventListener('click',  () => this.closeTypeForm());
        fModal?.addEventListener('click', e => { if (e.target === fModal) this.closeTypeForm(); });
        document.getElementById('type-form-save')?.addEventListener('click',    () => this.saveTypeForm());

        document.querySelectorAll('[data-behavior]').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('[data-behavior]').forEach(b => {
                    b.className = 'behavior-btn py-2.5 px-1 rounded-xl text-xs font-semibold border-2 border-gray-200 text-gray-600 transition-all';
                });
                btn.className = 'behavior-btn py-2.5 px-1 rounded-xl text-xs font-semibold border-2 border-emerald-500 bg-emerald-50 text-emerald-800 transition-all';
                document.getElementById('type-behavior-input').value = btn.dataset.behavior;
            });
        });

        document.querySelectorAll('.type-color-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.type-color-btn').forEach(b => { b.style.outline = ''; b.style.outlineOffset = ''; });
                btn.style.outline       = '3px solid ' + btn.style.background;
                btn.style.outlineOffset = '2px';
                document.getElementById('type-color-input').value = btn.dataset.color;
            });
        });

        document.getElementById('type-emoji-btn')?.addEventListener('click', e => {
            e.stopPropagation();
            this._buildTypeEmojiPicker();
            document.getElementById('type-emoji-picker').classList.toggle('hidden');
        });
        document.addEventListener('click', e => {
            if (!e.target.closest('#type-emoji-btn') && !e.target.closest('#type-emoji-picker')) {
                document.getElementById('type-emoji-picker')?.classList.add('hidden');
            }
        });
    },

    _buildTypeEmojiPicker() {
        const grid = document.getElementById('type-emoji-grid');
        if (!grid || grid.dataset.built) return;
        grid.dataset.built = '1';
        grid.innerHTML = this._emojiPickerGroups.map(g =>
            `<div class="col-span-8 text-xs font-semibold text-gray-400 mt-2 mb-0.5 px-0.5">${g.label}</div>` +
            g.emojis.map(e =>
                `<button type="button" data-emoji="${e}" class="text-2xl p-1 rounded-lg hover:bg-emerald-50 transition-colors leading-none">${e}</button>`
            ).join('')
        ).join('');
        grid.addEventListener('click', e => {
            const btn = e.target.closest('[data-emoji]');
            if (!btn) return;
            document.getElementById('type-emoji-input').value    = btn.dataset.emoji;
            document.getElementById('type-emoji-btn').textContent = btn.dataset.emoji;
            document.getElementById('type-emoji-picker').classList.add('hidden');
        });
    },

    openTypesModal() {
        document.getElementById('types-modal').classList.remove('hidden');
        this.renderTypesList();
    },

    closeTypesModal() {
        document.getElementById('types-modal').classList.add('hidden');
    },

    renderTypesList() {
        const container = document.getElementById('custom-types-list');
        if (!container) return;
        const customs = Storage.getCustomTypes();
        if (!customs.length) {
            container.innerHTML = '<p class="text-xs text-gray-400 text-center py-3">Nenhum tipo personalizado ainda</p>';
            return;
        }
        const behaviorLabel = { soma: '➕ Soma ao saldo', subtrai: '➖ Subtrai do saldo', neutro: '⬜ Não contabiliza' };
        container.innerHTML = customs.map(t => {
            const hex = this._getTypeColorHex(t.color);
            return `<div class="flex items-center gap-3 py-2.5 border-b border-gray-100 last:border-0">
                <span class="text-xl w-8 text-center">${Utils.esc(t.emoji)}</span>
                <div class="flex-1 min-w-0">
                    <div class="text-sm font-medium text-gray-800">${Utils.esc(t.name)}</div>
                    <div class="text-xs" style="color:${hex}">${behaviorLabel[t.behavior] || t.behavior}</div>
                </div>
                <div class="flex items-center gap-1 flex-shrink-0">
                    <button class="type-edit-btn text-gray-400 hover:text-emerald-600 px-2 text-lg" data-type-id="${t.id}">✏️</button>
                    <button class="type-del-btn text-gray-400 hover:text-red-500 px-1 text-lg"  data-type-id="${t.id}">🗑</button>
                </div>
            </div>`;
        }).join('');

        container.querySelectorAll('.type-edit-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const t = Storage.getCustomTypes().find(x => x.id === btn.dataset.typeId);
                if (t) this.openTypeForm(t);
            });
        });
        container.querySelectorAll('.type-del-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (!confirm('Excluir este tipo de lançamento?')) return;
                try {
                    await Storage.deleteTransactionType(btn.dataset.typeId);
                    this.transactionTypes = await Storage.getTransactionTypes();
                    this.renderTypesList();
                    this.showToast('Tipo removido');
                } catch (e) { this.showToast('❌ Erro: ' + e.message, true); }
            });
        });
    },

    openTypeForm(type = null) {
        this.editingTypeId = type?.id || null;
        document.getElementById('type-form-title').textContent = type ? 'Editar Tipo' : 'Novo Tipo';
        const emoji = type?.emoji || '📋';
        document.getElementById('type-emoji-input').value     = emoji;
        document.getElementById('type-emoji-btn').textContent = emoji;
        document.getElementById('type-name-input').value      = type?.name || '';
        const behavior = type?.behavior || 'soma';
        document.getElementById('type-behavior-input').value  = behavior;
        document.querySelectorAll('[data-behavior]').forEach(btn => {
            const active = btn.dataset.behavior === behavior;
            btn.className = `behavior-btn py-2.5 px-1 rounded-xl text-xs font-semibold border-2 transition-all ${active ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-gray-200 text-gray-600'}`;
        });
        const color = type?.color || 'purple';
        document.getElementById('type-color-input').value = color;
        document.querySelectorAll('.type-color-btn').forEach(btn => {
            const active = btn.dataset.color === color;
            btn.style.outline       = active ? '3px solid ' + btn.style.background : '';
            btn.style.outlineOffset = active ? '2px' : '';
        });
        const noPersonEl = document.getElementById('type-noperson-input');
        if (noPersonEl) noPersonEl.checked = !!type?.noPerson;
        const investRoleEl = document.getElementById('type-invest-role-input');
        if (investRoleEl) investRoleEl.value = type?.investRole || '';
        document.getElementById('type-form-modal').classList.remove('hidden');
        setTimeout(() => document.getElementById('type-name-input').focus(), 100);
    },

    closeTypeForm() {
        document.getElementById('type-form-modal').classList.add('hidden');
        this.editingTypeId = null;
    },

    async saveTypeForm() {
        const name     = document.getElementById('type-name-input').value.trim().slice(0, 40);
        const emoji    = Utils.cleanEmoji(document.getElementById('type-emoji-input').value, '📋');
        const behavior = document.getElementById('type-behavior-input').value;
        const color    = document.getElementById('type-color-input').value;
        const noPerson = !!document.getElementById('type-noperson-input')?.checked;
        const investRoleRaw = document.getElementById('type-invest-role-input')?.value || '';
        const investRole = (investRoleRaw === 'aporte' || investRoleRaw === 'resgate') ? investRoleRaw : null;
        if (!name) { document.getElementById('type-name-input').focus(); return; }
        const btn = document.getElementById('type-form-save');
        btn.disabled = true; btn.textContent = 'Salvando...';
        try {
            if (this.editingTypeId) {
                await Storage.updateTransactionType(this.editingTypeId, { name, emoji, behavior, color, noPerson, investRole });
            } else {
                await Storage.createTransactionType(name, behavior, emoji, color, noPerson, investRole);
            }
            this.transactionTypes = await Storage.getTransactionTypes();
            this.closeTypeForm();
            this.renderTypesList();
            this.renderModalTypeBtns(); // atualiza botões no modal de lançamento
            this.showToast(this.editingTypeId ? '✅ Tipo atualizado!' : '✅ Tipo criado!');
        } catch (e) {
            this.showToast('❌ Erro: ' + e.message, true);
        } finally {
            btn.disabled = false; btn.textContent = 'Salvar';
        }
    },

    // ─── Reminders ───────────────────────────────────────────────────────────
    async loadReminders() {
        try { this.reminders = await Storage.getReminders(); } catch { this.reminders = []; }
    },

    // ─── Notificações de lembretes ────────────────────────────────────────────

    // Retorna quantos dias faltam para o próximo vencimento do lembrete (0 = hoje)
    _daysUntilDue(day) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        // Tenta no mês atual
        const candidate = new Date(today.getFullYear(), today.getMonth(), day);
        candidate.setHours(0, 0, 0, 0);

        let diff = Math.round((candidate - today) / 86_400_000);

        // Se já passou neste mês, tenta no próximo
        if (diff < 0) {
            const next = new Date(today.getFullYear(), today.getMonth() + 1, day);
            next.setHours(0, 0, 0, 0);
            diff = Math.round((next - today) / 86_400_000);
        }

        return diff;
    },

    // Dias até o vencimento considerando lembrete pontual (notify_date) ou recorrente (day).
    // Pontual pode retornar negativo (data já passou); recorrente sempre >= 0.
    _reminderDaysUntil(r) {
        if (r?.notify_date && /^\d{4}-\d{2}-\d{2}$/.test(r.notify_date)) {
            const today = new Date(); today.setHours(0, 0, 0, 0);
            const [y, m, d] = r.notify_date.split('-').map(Number);
            const target = new Date(y, m - 1, d); target.setHours(0, 0, 0, 0);
            return Math.round((target - today) / 86_400_000);
        }
        return this._daysUntilDue(r.day);
    },

    // "2026-09-21" → "21/09"
    _formatShortDate(dateStr) {
        if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || '';
        const [, m, d] = dateStr.split('-');
        return `${d}/${m}`;
    },

    async checkReminderNotifications() {
        if (!('Notification' in window)) return;  // navegador não suporta

        const todayKey = Utils.todayLocal(); // "2026-04-30"

        // Configuração dos 3 alertas: chave de deduplicação, dias antes, textos
        const THRESHOLDS = [
            { offset: 0, storKey: `notified_rem_d0_${todayKey}`, label: 'Vence hoje!',      badge: '🔴', urgency: true  },
            { offset: 1, storKey: `notified_rem_d1_${todayKey}`, label: 'Vence amanhã',     badge: '🟠', urgency: false },
            { offset: 2, storKey: `notified_rem_d2_${todayKey}`, label: 'Vence em 2 dias',  badge: '🟡', urgency: false },
        ];

        // Monta lista de lembretes ativos e não pagos por threshold
        const groups = THRESHOLDS.map(t => ({
            ...t,
            reminders: this.reminders.filter(r =>
                r.active !== false &&
                !this._isReminderExpired(r) &&
                !this.isReminderPaid(r.id) &&
                this._reminderDaysUntil(r) === t.offset
            ),
        })).filter(g => g.reminders.length > 0);

        if (!groups.length) return;

        // Horário atual (HH:MM) para respeitar o horário definido no lembrete.
        const _now = new Date();
        const nowHHMM = String(_now.getHours()).padStart(2, '0') + ':' + String(_now.getMinutes()).padStart(2, '0');

        // Pede permissão se ainda não concedida
        let permission = Notification.permission;
        if (permission === 'default') {
            permission = await Notification.requestPermission();
        }

        // Sem permissão: banner in-app apenas para os que vencem hoje
        if (permission !== 'granted') {
            const dueToday = groups.find(g => g.offset === 0);
            if (dueToday) this._showReminderBanner(dueToday.reminders);
            return;
        }

        // Tenta obter SW registration para showNotification (iOS / background)
        let swReg = null;
        try {
            if ('serviceWorker' in navigator) swReg = await navigator.serviceWorker.ready;
        } catch (_) {}

        const _notify = (title, opts) => {
            try {
                if (swReg?.showNotification) return swReg.showNotification(title, opts);
                return Promise.resolve(new Notification(title, opts));
            } catch (_) { return Promise.resolve(); }
        };

        for (const group of groups) {
            // Carrega IDs já notificados para este threshold hoje
            let notified = [];
            try { notified = JSON.parse(localStorage.getItem(group.storKey) || '[]'); } catch {}

            const toNotify = group.reminders.filter(r => !notified.includes(r.id));
            if (!toNotify.length) continue;

            for (const r of toNotify) {
                // No dia do vencimento, se há horário definido, só notifica a partir dele.
                // (Não marca como notificado, para disparar quando o app reabrir após a hora.)
                if (group.offset === 0 && r.notify_time && nowHHMM < String(r.notify_time).slice(0, 5)) continue;

                const valor = '';   // o valor cadastrado é só uma previsão (contas variam): não vai na notificação
                const quando = r.notify_date ? this._formatShortDate(r.notify_date) : `dia ${r.day}`;
                const hora   = r.notify_time ? ` às ${String(r.notify_time).slice(0, 5)}` : '';
                const body  = `${r.emoji || '🔔'} ${group.label} (${quando}${hora})${valor}`;
                const title = `${group.badge} ${r.name}`;

                await _notify(title, {
                    body,
                    icon:               'icons/icon-192.png',
                    badge:              'icons/badge-96.png',
                    tag:                `reminder_${r.id}_d${group.offset}`,
                    requireInteraction: group.offset === 0,  // persiste só no vencimento
                    vibrate:            group.offset === 0 ? [200, 100, 200] : [100],
                    data:               { action: 'open-reminders' },
                });

                notified.push(r.id);
            }

            // Persiste para não repetir hoje
            try { localStorage.setItem(group.storKey, JSON.stringify(notified)); } catch {}
        }
    },

    // Timestamp (ms) da próxima ocorrência de um lembrete com horário definido.
    // Pontual: a própria data+hora. Recorrente: próximo dia `day` às HH:MM.
    _nextOccurrenceTs(r) {
        if (!r?.notify_time || !/^\d{2}:\d{2}/.test(r.notify_time)) return null;
        const [hh, mm] = r.notify_time.slice(0, 5).split(':').map(Number);
        if (r.notify_date && /^\d{4}-\d{2}-\d{2}$/.test(r.notify_date)) {
            const [y, m, d] = r.notify_date.split('-').map(Number);
            return new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
        }
        const now = new Date();
        let t = new Date(now.getFullYear(), now.getMonth(), Number(r.day), hh, mm, 0, 0);
        if (t.getTime() <= now.getTime()) {
            t = new Date(now.getFullYear(), now.getMonth() + 1, Number(r.day), hh, mm, 0, 0);
        }
        return t.getTime();
    },

    // Agenda notificações no horário exato usando a Notification Triggers API.
    // Best-effort: funciona com o app FECHADO em navegadores que suportam
    // TimestampTrigger (Chrome/Android, PWA instalado). Onde não há suporte,
    // a entrega acontece via checkReminderNotifications ao abrir o app.
    async scheduleReminderTriggers() {
        try {
            if (!('Notification' in window) || Notification.permission !== 'granted') return;
            if (!('serviceWorker' in navigator)) return;
            if (typeof window.TimestampTrigger === 'undefined') return; // sem suporte → fallback on-open
            const reg = await navigator.serviceWorker.ready;
            if (!reg?.showNotification) return;

            const now = Date.now();
            const MAX_AHEAD = 60 * 24 * 60 * 60 * 1000; // não agenda além de ~60 dias

            for (const r of this.reminders) {
                if (r.active === false || this._isReminderExpired(r) || this.isReminderPaid(r.id)) continue;
                if (!r.notify_time) continue; // sem horário → depende do on-open
                const when = this._nextOccurrenceTs(r);
                if (!when || when <= now || (when - now) > MAX_AHEAD) continue;

                const tag = `sched_rem_${r.id}`;
                // Remove agendamento anterior deste lembrete (evita duplicar)
                try {
                    const pend = await reg.getNotifications({ tag, includeTriggered: true });
                    pend.forEach(n => n.close());
                } catch (_) {}

                const valor = '';   // o valor cadastrado é só uma previsão (contas variam): não vai na notificação
                try {
                    await reg.showNotification(`🔔 ${r.name}`, {
                        body:      `${r.emoji || '🔔'} Hora de registrar${valor}`,
                        icon:      'icons/icon-192.png',
                        badge:     'icons/badge-96.png',
                        tag,
                        showTrigger: new window.TimestampTrigger(when),
                        data:      { action: 'open-reminders' },
                    });
                } catch (_) {}
            }
        } catch (_) {}
    },

    // Banner in-app quando Notifications não está disponível/negado
    // offset: 0 = hoje, 1 = amanhã, 2 = em 2 dias
    _showReminderBanner(reminders, offset = 0) {
        const existing = document.getElementById('reminder-banner');
        if (existing) existing.remove();

        const LABEL = ['vencem hoje!', 'vencem amanhã', 'vencem em 2 dias'];
        const COLOR = ['bg-red-500', 'bg-orange-500', 'bg-yellow-500'];
        const ICON  = ['🔴', '🟠', '🟡'];

        const banner = document.createElement('div');
        banner.id = 'reminder-banner';
        banner.className = 'fixed top-0 left-1/2 -translate-x-1/2 w-full max-w-md z-[200] px-3 pt-2';

        const list = reminders.map(r => {
            const val  = r.amount > 0 ? ` — ${this.formatCurrency(r.amount)}` : '';
            const tag  = ['text-red-200', 'text-orange-200', 'text-yellow-200'][offset] || 'text-white/70';
            const lbl  = ['Vence hoje', 'Vence amanhã', 'Vence em 2 dias'][offset] || 'Vence';
            return `<div class="flex items-center gap-2">
                <span>${Utils.esc(r.emoji || '🔔')}</span>
                <span class="font-semibold">${Utils.esc(r.name)}</span>
                <span class="${tag} text-xs">${lbl}${val}</span>
            </div>`;
        }).join('');

        const colorCls = COLOR[offset] || 'bg-orange-500';
        const icon     = ICON[offset]  || '📅';
        const heading  = `Pagamentos ${LABEL[offset] || 'vencem em breve'}`;

        banner.innerHTML = `
        <div class="${colorCls} text-white rounded-2xl shadow-xl px-4 py-3 flex items-start gap-3">
            <span class="text-2xl flex-shrink-0">${icon}</span>
            <div class="flex-1 min-w-0 space-y-0.5">
                <p class="text-sm font-bold mb-1">${heading}</p>
                ${list}
            </div>
            <button id="reminder-banner-close" class="text-white/70 hover:text-white text-xl leading-none flex-shrink-0 mt-0.5">✕</button>
        </div>`;

        document.body.appendChild(banner);

        document.getElementById('reminder-banner-close')?.addEventListener('click', () => banner.remove());
        banner.addEventListener('click', e => {
            if (!e.target.closest('#reminder-banner-close')) {
                this.openRemindersModal();
                banner.remove();
            }
        });

        // Remove automaticamente: 10 s para hoje, 6 s para antecipados
        setTimeout(() => banner?.remove(), offset === 0 ? 10_000 : 6_000);
    },

    // Cartão "N contas para lançar": lança todas as marcadas de uma vez (data = hoje, vinculadas ao lembrete).
    _renderDueToday(list, refDay) {
        const card = document.getElementById('due-today-card'); if (!card) return;
        const html = DueToday.html(list, refDay);
        if (!html) { card.classList.add('hidden'); return; }
        card.innerHTML = html; card.classList.remove('hidden');
        const go = document.getElementById('due-today-go');
        const sync = () => {
            const ids = [...card.querySelectorAll('.due-chk:checked')].map(c => c.dataset.id);
            go.disabled = !ids.length;
            go.textContent = ids.length ? `Lançar ${ids.length} selecionada${ids.length > 1 ? 's' : ''} (${DueToday._brl(DueToday.sum(list, ids))})` : 'Nenhuma selecionada';
            return ids;
        };
        card.querySelectorAll('.due-chk').forEach(c => c.addEventListener('change', sync));
        sync();
        go.addEventListener('click', async () => {
            const ids = sync(); if (!ids.length) return;
            go.disabled = true; go.textContent = 'Lançando…';
            let ok = 0;
            try {
                for (const r of list.filter(x => ids.includes(x.id))) {
                    await Storage.addTransaction({ value: Number(r.amount), type: r.type || 'saida', category: r.category || 'Outros',
                        description: (r.name || 'Lembrete').slice(0, 290), date: Utils.todayLocal(), reminder_id: r.id });
                    this._markReminderPaid(r.id); ok++;
                }
            } catch (e) { this.showToast('❌ Erro ao lançar: ' + e.message, true); }
            await this.renderCurrentTab(); this.renderRemindersHome();
            if (ok) this.showToast(`✅ ${ok} conta${ok > 1 ? 's lançadas' : ' lançada'}!`);
        });
    },

    renderRemindersHome() {
        const wrap = document.getElementById('reminders-home-section');
        if (!wrap) return;
        document.getElementById('due-today-card')?.classList.add('hidden');   // reexibido abaixo se houver 2+ contas para lançar

        // Bind do botão vazio (só uma vez)
        const emptyBtn = document.getElementById('reminders-empty-btn');
        if (emptyBtn && !emptyBtn._bound) {
            emptyBtn._bound = true;
            emptyBtn.addEventListener('click', () => this.openRemindersModal());
        }

        // Lembrete pontual (data única) só aparece no home no mês da sua data;
        // recorrente aparece em qualquer mês visualizado.
        const _viewMonth = this.currentMonth || Utils.monthKeyLocal();
        const active = this.reminders.filter(r =>
            r.active !== false &&
            !this._isReminderExpired(r) &&
            !this._reminderOutOfMonth(r, _viewMonth) &&
            (!r.notify_date || r.notify_date.slice(0, 7) === _viewMonth)
        );
        if (!active.length) {
            // Mostra só o botão de acesso vazio
            if (emptyBtn) emptyBtn.classList.remove('hidden');
            // Remove cards anteriores se existirem
            wrap.querySelectorAll('.reminder-cards-wrap').forEach(el => el.remove());
            return;
        }

        // Esconde o botão vazio e renderiza os cards
        if (emptyBtn) emptyBtn.classList.add('hidden');

        // Usa o mês visualizado para comparação de datas
        const today        = new Date();
        const realToday    = Utils.monthKeyLocal(today);
        const viewMonth    = this.currentMonth || realToday;
        const isCurrentMonth = viewMonth === realToday;
        const isFutureMonth  = viewMonth > realToday;
        const isPastMonth    = viewMonth < realToday;

        // Meses anteriores: não exibe lembretes
        if (isPastMonth) {
            wrap.querySelectorAll('.reminder-cards-wrap').forEach(el => el.remove());
            if (emptyBtn) emptyBtn.classList.remove('hidden');
            return;
        }

        const refDay = isCurrentMonth ? today.getDate() : 0;
        const in7 = refDay + 7;

        // ── Separa pagos / não pagos e ordena por dia ──────────────────────────
        const unpaid = active.filter(r => !this.isReminderPaid(r.id)).sort((a, b) => a.day - b.day);
        if (isCurrentMonth) this._renderDueToday(DueToday.pick(unpaid, refDay), refDay);
        const paid   = active.filter(r =>  this.isReminderPaid(r.id)).sort((a, b) => a.day - b.day);

        // ── Accent por urgência (só aplica a não pagos) ────────────────────────
        const accentFor = r => {
            const daysUntil = r.day - refDay; // só faz sentido se isCurrentMonth (refDay > 0)
            if (r.day < refDay) {
                const overdue = refDay - r.day;
                return { iconBg:'#fff1f2', label:'#ef4444', badge:`⚠️ Vencido há ${overdue} dia${overdue !== 1 ? 's' : ''}`, amtColor:'#ef4444', fill:'background:linear-gradient(90deg,#f87171,#ef4444)', btn:'#ef4444' };
            }
            if (r.day === refDay) {
                return { iconBg:'#fff7ed', label:'#f97316', badge:'📅 Vence hoje', amtColor:'#f97316', fill:'background:linear-gradient(90deg,#fb923c,#f97316)', btn:'#f97316' };
            }
            if (isCurrentMonth && daysUntil === 1) {
                return { iconBg:'#fff7ed', label:'#f97316', badge:'📅 Vence amanhã', amtColor:'#f97316', fill:'background:linear-gradient(90deg,#fb923c,#f97316)', btn:'#f97316' };
            }
            if (isCurrentMonth && daysUntil <= 7) {
                return { iconBg:'#f0fdf4', label:'#059669', badge:`📆 Faltam ${daysUntil} dias`, amtColor:'#059669', fill:'background:linear-gradient(90deg,#a3e635,#4ade80)', btn:'#059669' };
            }
            /* later */
            return { iconBg:'#f8fafc', label:'#64748b', badge:'🗓️ Este mês', amtColor:'#374151', fill:'background:linear-gradient(90deg,#94a3b8,#64748b)', btn:'#64748b' };
        };

        // ── Deal-card builder (reference design style) ──────────────────────────
        const daysInMonth = new Date(
            Number(viewMonth.slice(0,4)),
            Number(viewMonth.slice(5,7)),
            0
        ).getDate();

        const card = (r, accent) => {
            const isPaid = this.isReminderPaid(r.id);

            // Progress: % do mês já decorrido até o dia do lembrete
            const pct = Math.min(100, Math.round((r.day / daysInMonth) * 100));
            const progFill = isPaid
                ? 'background:linear-gradient(90deg,#4ade80,#22c55e)'
                : accent.fill;

            const amtTxt = r.amount > 0 ? this.homeMoney(r.amount) : '—';
            const dayTxt = `Dia ${r.day}${r.category ? ' · ' + r.category : ''}`;
            const installBadge = this._reminderInstallmentBadge(r, viewMonth);
            const isUnbounded  = this._reminderInstallmentInfo(r, viewMonth).type === 'unbounded';
            const installColor = isUnbounded ? '#94a3b8' : '#7c3aed'; // cinza para sempre, violeta para parcelado
            const installBg    = isUnbounded ? '#f1f5f9' : '#f5f3ff';
            const installHtml  = `<span class="inline-flex items-center text-[9px] font-semibold rounded-full px-1.5 py-0.5 ml-1 align-middle" style="background:${installBg};color:${installColor}">${installBadge}</span>`;

            if (isPaid) {
                const refMonth = this._reminderPaidMonth(r.id);
                const [ry, rm] = refMonth.split('-');
                const monthName = new Date(Number(ry), Number(rm)-1, 1)
                    .toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
                return `
                <div class="deal-card reminder-paid-card cursor-pointer hover:shadow-md transition-shadow opacity-70" style="padding:10px 12px" data-reminder-id="${r.id}">
                    <div class="flex items-center gap-2 mb-1.5">
                        <div class="w-7 h-7 rounded-lg flex items-center justify-center text-base flex-shrink-0" style="background:#f0fdf4">${Utils.esc(r.emoji || '🔔')}</div>
                        <div class="flex-1 min-w-0">
                            <div class="text-xs font-semibold text-gray-400 line-through break-words">${Utils.esc(r.name)}${installHtml}</div>
                            <div class="text-[10px] text-green-500 font-medium">✅ Pago · ${monthName} · <span class="underline">ver lançamento</span></div>
                        </div>
                        <button class="reminder-unpay-btn text-[10px] text-gray-300 hover:text-red-400 px-1 flex-shrink-0" data-reminder-id="${r.id}" title="Desfazer">↩</button>
                    </div>
                    <div class="prog-bar" style="height:4px"><div class="prog-fill" style="width:100%;${progFill}"></div></div>
                    <div class="flex justify-between mt-1 text-[10px] text-gray-400">
                        <span>${dayTxt}</span>
                        <span class="font-semibold text-green-500">${amtTxt}</span>
                    </div>
                </div>`;
            }

            return `
            <div class="deal-card reminder-unpaid-card cursor-pointer hover:shadow-md transition-shadow" style="padding:10px 12px" data-reminder-id="${r.id}">
                <div class="flex items-center gap-2 mb-1.5">
                    <div class="w-7 h-7 rounded-lg flex items-center justify-center text-base flex-shrink-0" style="background:${accent.iconBg}">${Utils.esc(r.emoji || '🔔')}</div>
                    <div class="flex-1 min-w-0">
                        <div class="text-xs font-bold text-gray-800 break-words leading-tight">${Utils.esc(r.name)}${installHtml}</div>
                        <div class="text-[10px] font-medium" style="color:${accent.label}">${accent.badge}</div>
                    </div>
                </div>
                <div class="text-sm font-extrabold mb-1.5" style="color:${accent.amtColor}">${amtTxt}</div>
                <div class="prog-bar" style="height:4px"><div class="prog-fill" style="width:${pct}%;${accent.fill}"></div></div>
                <div class="flex justify-between items-center mt-1.5">
                    <span class="text-[10px] text-gray-400">${dayTxt}</span>
                    <button class="reminder-register-btn text-[10px] font-bold px-2.5 py-1 rounded-lg text-white transition-all flex-shrink-0"
                        style="background:${accent.btn}" data-reminder-id="${r.id}">
                        Registrar
                    </button>
                </div>
            </div>`;
        };

        // Não pagos primeiro (ordem por dia), pagos ao final (ordem por dia)
        let html = '';
        html += unpaid.map(r => card(r, accentFor(r))).join('');
        html += paid.map(r   => card(r, accentFor(r))).join('');

        // Injeta os cards numa div separada para não sobrescrever o botão vazio
        wrap.querySelectorAll('.reminder-cards-wrap').forEach(el => el.remove());
        const cardsDiv = document.createElement('div');
        cardsDiv.className = 'reminder-cards-wrap grid grid-cols-2 gap-2 items-start';
        cardsDiv.innerHTML = html;
        wrap.appendChild(cardsDiv);

        // Clique no botão Registrar → abre fluxo de cadastro
        cardsDiv.querySelectorAll('.reminder-register-btn').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation();
                this.quickAddFromReminder(btn.dataset.reminderId);
            });
        });

        // Clique no botão ↩ → desfaz pagamento
        cardsDiv.querySelectorAll('.reminder-unpay-btn').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation();
                this._unmarkReminderPaid(btn.dataset.reminderId);
                this.renderRemindersHome();
            });
        });

        // Clique no card PAGO → mostra detalhe do lançamento
        cardsDiv.querySelectorAll('.reminder-paid-card').forEach(card => {
            card.addEventListener('click', e => {
                if (e.target.closest('.reminder-unpay-btn')) return;
                const remId = card.dataset.reminderId;
                const rem = this.reminders.find(r => r.id === remId);
                const txn = (this._monthTransactions || []).find(t => t.reminder_id === remId);
                this.openReminderTxnModal(rem, txn);
            });
        });

        // Clique no card NÃO PAGO (fora do botão) → inicia registro
        cardsDiv.querySelectorAll('.reminder-unpaid-card').forEach(card => {
            card.addEventListener('click', e => {
                if (e.target.closest('.reminder-register-btn')) return;
                this.quickAddFromReminder(card.dataset.reminderId);
            });
        });
    },

    // ── Reminder Transaction Detail Modal ───────────────────────────────────
    openReminderTxnModal(rem, txn) {
        const modal = document.getElementById('reminder-txn-modal');
        if (!modal) return;
        modal.classList.remove('hidden');

        document.getElementById('reminder-txn-emoji').textContent  = rem?.emoji || '🔔';
        document.getElementById('reminder-txn-title').textContent  = rem?.name  || 'Lembrete';

        const body = document.getElementById('reminder-txn-body');

        if (!txn) {
            document.getElementById('reminder-txn-sub').textContent = 'Lançamento não encontrado neste mês';
            body.innerHTML = `
            <div class="flex flex-col items-center justify-center py-10 text-gray-400 gap-2">
                <span class="text-3xl">🔍</span>
                <p class="text-sm">Nenhum lançamento vinculado encontrado.</p>
                <p class="text-xs text-gray-300">O registro pode ter sido feito em outro mês.</p>
            </div>`;
            return;
        }

        // Sub-título: data do lançamento
        const dateLabel = txn.date
            ? Utils.parseDateLocal(txn.date).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })
            : '';
        document.getElementById('reminder-txn-sub').textContent = dateLabel;

        // Detalhe estilo resumo
        const beh      = Storage.getBehavior(txn.type);
        const isIncome = beh === 'soma';
        const sign     = isIncome ? '+' : beh === 'subtrai' ? '-' : '±';
        const color    = isIncome ? 'text-emerald-600' : beh === 'subtrai' ? 'text-red-600' : 'text-gray-500';
        const catIcon  = this.getCategoryIcon(txn.category);
        const badge    = this.getInserterBadge(txn);

        body.innerHTML = `
        <div class="bg-gray-50 rounded-2xl p-4 space-y-3">
            <!-- Ícone + descrição -->
            <div class="flex items-center gap-3">
                <div class="w-11 h-11 rounded-2xl bg-white flex items-center justify-center text-2xl shadow-sm flex-shrink-0">${catIcon}</div>
                <div class="flex-1 min-w-0">
                    <p class="text-sm font-bold text-gray-800 truncate">${Utils.esc(txn.description || txn.category || '—')}</p>
                    <p class="text-xs text-gray-400">${Utils.esc(txn.category || '')}${badge ? ' · ' : ''}${badge ? badge.replace(/<[^>]*>/g,'') : ''}</p>
                </div>
                <span class="text-lg font-extrabold flex-shrink-0 ${color}">${sign}${this.formatCurrency(txn.value)}</span>
            </div>

            <!-- Linha divisória -->
            <div class="border-t border-gray-200"></div>

            <!-- Detalhes em grid -->
            <div class="grid grid-cols-2 gap-3 text-xs">
                <div>
                    <p class="text-gray-400 mb-0.5">Data</p>
                    <p class="font-semibold text-gray-700">${dateLabel || '—'}</p>
                </div>
                <div>
                    <p class="text-gray-400 mb-0.5">Tipo</p>
                    <p class="font-semibold text-gray-700">${txn.type || '—'}</p>
                </div>
                <div>
                    <p class="text-gray-400 mb-0.5">Categoria</p>
                    <p class="font-semibold text-gray-700">${Utils.esc(txn.category || '—')}</p>
                </div>
                <div>
                    <p class="text-gray-400 mb-0.5">Valor</p>
                    <p class="font-bold ${color}">${sign}${this.formatCurrency(txn.value)}</p>
                </div>
                ${txn.notes ? `<div class="col-span-2"><p class="text-gray-400 mb-0.5">Observação</p><p class="font-semibold text-gray-700">${Utils.esc(txn.notes)}</p></div>` : ''}
            </div>
        </div>

        <!-- Botão editar -->
        <button id="reminder-txn-edit-btn" class="mt-4 w-full flex items-center justify-center gap-2 py-3 rounded-xl border-2 border-emerald-200 text-emerald-700 text-sm font-semibold hover:bg-emerald-50 transition-colors">
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.172-8.172z"/>
            </svg>
            Editar lançamento
        </button>`;

        document.getElementById('reminder-txn-edit-btn')?.addEventListener('click', () => {
            this.closeReminderTxnModal();
            this.openModal(txn);
        });
    },

    closeReminderTxnModal() {
        document.getElementById('reminder-txn-modal')?.classList.add('hidden');
    },

    // ── Reminder paid helpers ────────────────────────────────────────────────
    // Fonte primária: transações do Supabase (sobrevive a limpeza de cache).
    // Fonte secundária: localStorage (compatibilidade e fallback enquanto
    //   _monthTransactions ainda não foi carregado).
    _currentMonth() { return this.currentMonth || Utils.monthKeyLocal(); },
    _paidKey(month) { return 'reminder_paid_' + month; },
    _getPaidReminders(month) {
        try { return JSON.parse(localStorage.getItem(this._paidKey(month)) || '[]'); } catch { return []; }
    },
    _markReminderPaid(id) {
        // Escreve no localStorage só para o toast de mês; a verdade fica no Supabase.
        const month = this._currentMonth();
        const list  = this._getPaidReminders(month);
        if (!list.includes(id)) { list.push(id); localStorage.setItem(this._paidKey(month), JSON.stringify(list)); }
        PushNotif.syncSoon(true);
        return month;
    },
    _unmarkReminderPaid(id) {
        // Remove do localStorage (a transação já foi deletada do Supabase pelo chamador).
        const month = this._currentMonth();
        const list  = this._getPaidReminders(month).filter(x => x !== id);
        localStorage.setItem(this._paidKey(month), JSON.stringify(list));
        PushNotif.syncSoon(true);
    },
    isReminderPaid(id) {
        // 1. Verifica nas transações reais já carregadas (fonte principal — Supabase)
        if (this._monthTransactions && this._monthTransactions.some(t => t.reminder_id === id)) return true;
        // 2. Fallback: localStorage (enquanto as transações ainda não foram carregadas)
        return this._getPaidReminders(this._currentMonth()).includes(id);
    },
    _reminderPaidMonth(id) { return this._currentMonth(); },

    quickAddFromReminder(id) {
        const r = this.reminders.find(x => x.id === id);
        if (!r) return;
        this._reminderSourceId = id;   // rastreia qual lembrete gerou o modal

        // Data padrão = HOJE (dia em que o pagamento está sendo registrado),
        // e não a data de vencimento do lembrete — que pode já ter passado.
        const today = Utils.todayLocal();

        // Passa todos os dados via objeto para que sobrevivam ao picker de perfil
        this.openModal({
            description: r.name,
            value:       r.amount > 0 ? r.amount : undefined,
            date:        today,
            category:    r.category || undefined,
            type:        r.type || 'saida',
        });
    },

    bindRemindersUI() {
        const modal = document.getElementById('reminders-modal');
        document.getElementById('reminders-modal-close')?.addEventListener('click',  () => this.closeRemindersModal());
        modal?.addEventListener('click', e => { if (e.target === modal) this.closeRemindersModal(); });
        document.getElementById('reminder-add-btn')?.addEventListener('click', () => this.openReminderForm());

        const fModal = document.getElementById('reminder-form-modal');
        document.getElementById('reminder-form-close')?.addEventListener('click',  () => this.closeReminderForm());
        document.getElementById('reminder-form-cancel')?.addEventListener('click', () => this.closeReminderForm());
        fModal?.addEventListener('click', e => { if (e.target === fModal) this.closeReminderForm(); });
        document.getElementById('reminder-form-save')?.addEventListener('click',   () => this.saveReminderForm());

        // ── Seletor recorrente x pontual (data única) ──────────────────────────
        document.querySelectorAll('[data-remkind]').forEach(btn => {
            btn.addEventListener('click', () => this._setReminderKind(btn.dataset.remkind));
        });

        // ── Áudio no form de lembrete ──────────────────────────────────────────
        document.getElementById('reminder-voice-btn')?.addEventListener('click', () => {
            this._startReminderVoice();
        });
    },

    // Alterna o formulário entre lembrete recorrente (dia do mês) e pontual (data única)
    _setReminderKind(kind) {
        const pontual = kind === 'pontual';
        const input = document.getElementById('reminder-kind-input');
        if (input) input.value = kind;
        document.querySelectorAll('[data-remkind]').forEach(b => {
            const active = b.dataset.remkind === kind;
            b.className = `remkind-btn py-2.5 px-1 rounded-xl text-xs font-semibold border-2 transition-all ${active ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-gray-200 text-gray-600'}`;
        });
        document.getElementById('reminder-day-field')?.classList.toggle('hidden', pontual);
        document.getElementById('reminder-date-field')?.classList.toggle('hidden', !pontual);
        // Mês de início e Duração só fazem sentido no modo recorrente
        document.getElementById('reminder-startmonth-field')?.classList.toggle('hidden', pontual);
        document.getElementById('reminder-duration-field')?.classList.toggle('hidden', pontual);
    },

    _startReminderVoice() {
        const btn  = document.getElementById('reminder-voice-btn');
        const hint = document.getElementById('reminder-voice-hint');
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

        if (!SpeechRecognition) {
            this.showToast('⚠️ Seu navegador não suporta reconhecimento de voz', true);
            return;
        }

        if (btn._listening) return; // evita duplo clique

        const rec = new SpeechRecognition();
        rec.lang           = 'pt-BR';
        rec.interimResults = false;
        rec.maxAlternatives = 1;

        btn._listening = true;
        btn.textContent = '🔴';
        btn.classList.add('listening');
        if (hint) hint.textContent = 'Ouvindo... fale agora';

        rec.onresult = (e) => {
            const text = e.results[0][0].transcript.trim();
            if (hint) hint.textContent = `"${text}"`;
            this._fillReminderFromVoice(text);
        };

        rec.onerror = (e) => {
            const msgs = {
                'not-allowed':  'Permissão de microfone negada.',
                'no-speech':    'Nenhuma fala detectada.',
                'network':      'Erro de rede. Verifique a conexão.',
                'aborted':      'Gravação cancelada.',
            };
            const msg = msgs[e.error] || `Erro: ${e.error}`;
            this.showToast(`⚠️ ${msg}`, true);
            if (hint) hint.textContent = 'Ex: "Luz dia 10 valor 120 reais"';
        };

        rec.onend = () => {
            btn._listening  = false;
            btn.textContent = '🎤';
            btn.classList.remove('listening');
            setTimeout(() => {
                if (hint && !hint.textContent.startsWith('"'))
                    hint.textContent = 'Ex: "Luz dia 10 valor 120 reais"';
            }, 3000);
        };

        rec.start();
    },

    _fillReminderFromVoice(text) {
        const lower = text.toLowerCase();

        // ── Nome: tudo antes de "dia", "valor", "reais", número ──────────────
        const nameMatch = text.match(/^([^\d]+?)(?:\s+dia\s|\s+valor\s|\s+\d|$)/i);
        const name = nameMatch ? nameMatch[1].trim() : text.split(' ').slice(0, 3).join(' ');
        if (name) {
            const nameEl = document.getElementById('reminder-name-input');
            if (nameEl) nameEl.value = name.charAt(0).toUpperCase() + name.slice(1);
        }

        // ── Dia: "dia 10", "todo dia 5", ou número isolado 1-31 ─────────────
        const dayMatch = lower.match(/\bdia\s+(\d{1,2})\b/) || lower.match(/\b(0?[1-9]|[12]\d|3[01])\b/);
        if (dayMatch) {
            const d = parseInt(dayMatch[1]);
            if (d >= 1 && d <= 31) {
                const dayEl = document.getElementById('reminder-day-input');
                if (dayEl) dayEl.value = d;
            }
        }

        // ── Valor: "valor 120", "120 reais", "r$ 150,00" ────────────────────
        const valMatch = lower.match(/(?:valor|r\$)\s*(\d+(?:[.,]\d{1,2})?)/)
                      || lower.match(/(\d+(?:[.,]\d{1,2})?)\s*(?:reais|real)/);
        if (valMatch) {
            const v = parseFloat(valMatch[1].replace(',', '.'));
            if (!isNaN(v) && v > 0) {
                const amtEl = document.getElementById('reminder-amount-input');
                if (amtEl) amtEl.value = v.toFixed(2);
            }
        }

        // ── Categoria: via NLP ───────────────────────────────────────────────
        const cat = NLP.extractCategory(text);
        if (cat && cat !== 'Outros') {
            const catEl = document.getElementById('reminder-category-input');
            if (catEl && [...catEl.options].some(o => o.value === cat))
                catEl.value = cat;
        }

        // ── Emoji: tenta adivinhar pela categoria ────────────────────────────
        const emojiMap = {
            'Alimentação':'🍔','Transporte':'🚗','Saúde':'💊','Moradia':'🏠',
            'Educação':'📚','Lazer':'🎮','Vestuário':'👕','PIX':'💸','Salário':'💰',
        };
        if (cat && emojiMap[cat]) {
            const emojiEl = document.getElementById('reminder-emoji-input');
            if (emojiEl && emojiEl.value === '🔔') emojiEl.value = emojiMap[cat];
        }

        this.showToast('✅ Campos preenchidos por voz!');
    },

    openRemindersModal() {
        document.getElementById('reminders-modal')?.classList.remove('hidden');
        this.renderRemindersList();
        PushNotif.renderCard();
    },

    closeRemindersModal() {
        document.getElementById('reminders-modal')?.classList.add('hidden');
    },

    renderRemindersList() {
        const list = document.getElementById('reminders-list-container');
        if (!list) return;
        if (!this.reminders.length) {
            list.innerHTML = `<div class="text-center text-gray-400 py-8">
                <div class="text-3xl mb-2">🔔</div>
                <p class="text-sm">Nenhum lembrete cadastrado</p>
                <p class="text-xs mt-1">Adicione pagamentos recorrentes para não esquecer</p>
            </div>`;
            return;
        }
        list.innerHTML = this.reminders.map(r => {
            const amt = r.amount > 0 ? ` · ${this.formatCurrency(r.amount)}` : '';
            const cat = r.category ? ` · ${r.category}` : '';
            const expired = this._isReminderExpired(r);
            const installInfo = this._reminderInstallmentInfo(r);
            const opacity = expired ? 'opacity-50' : '';
            const expiredBadge = expired ? '<span class="ml-1 inline-block bg-red-100 text-red-600 text-[9px] font-bold uppercase rounded px-1.5 py-0.5">expirado</span>' : '';

            // Badge de parcela / sem prazo
            const isUnbounded = installInfo.type === 'unbounded';
            const badgeText   = isUnbounded
                ? '♾️ Sem prazo'
                : `📄 ${installInfo.current}/${installInfo.total}${installInfo.remaining > 0 ? ` · faltam ${installInfo.remaining}` : ' · última'}`;
            const badgeColors = isUnbounded
                ? 'bg-gray-100 text-gray-600'
                : (installInfo.remaining === 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-violet-50 text-violet-700');
            const installBadge = `<span class="ml-1 inline-block text-[10px] font-semibold rounded-full px-2 py-0.5 ${badgeColors}">${badgeText}</span>`;

            return `<div class="flex items-center gap-3 bg-gray-50 rounded-xl px-3 py-3 border border-gray-100 ${opacity}">
                <span class="text-2xl">${Utils.esc(r.emoji || '🔔')}</span>
                <div class="flex-1 min-w-0">
                    <div class="font-semibold text-gray-800 text-sm truncate">${Utils.esc(r.name)}${expiredBadge}${installBadge}</div>
                    <div class="text-xs text-gray-400">${r.notify_date ? '📅 ' + this._formatShortDate(r.notify_date) : 'Todo dia ' + r.day}${r.notify_time ? ' às ' + String(r.notify_time).slice(0, 5) : ''}${Utils.esc(cat)}${amt}</div>
                </div>
                <button class="reminder-edit-btn p-1.5 rounded-lg hover:bg-white text-gray-400 hover:text-emerald-600" data-id="${r.id}" title="Editar">✏️</button>
                <button class="reminder-del-btn  p-1.5 rounded-lg hover:bg-white text-gray-400 hover:text-red-500"  data-id="${r.id}" title="Excluir">🗑️</button>
            </div>`;
        }).join('');

        list.querySelectorAll('.reminder-edit-btn').forEach(btn => {
            btn.addEventListener('click', () => { const r = this.reminders.find(x => x.id === btn.dataset.id); if (r) this.openReminderForm(r); });
        });
        list.querySelectorAll('.reminder-del-btn').forEach(btn => {
            btn.addEventListener('click', () => this.deleteReminder(btn.dataset.id));
        });
    },

    // Retorna a data efetiva de início do lembrete (Date):
    // 1º) start_month explícito ('YYYY-MM' → dia 1 do mês)
    // 2º) created_at (comportamento anterior)
    // 3º) null se nenhum
    _reminderStartDate(r) {
        if (r?.start_month && /^\d{4}-\d{2}$/.test(r.start_month)) {
            const [y, m] = r.start_month.split('-').map(Number);
            return new Date(y, m - 1, 1);
        }
        if (r?.created_at) return new Date(r.created_at);
        return null;
    },

    // Verifica se o lembrete está fora do prazo configurado
    // 0 ou ausência de duration_months => "sempre" (nunca expira)
    _isReminderExpired(r, at = new Date()) {
        // Pontual (data única): expira depois do dia agendado.
        if (r?.notify_date && /^\d{4}-\d{2}-\d{2}$/.test(r.notify_date)) {
            const [y, m, d] = r.notify_date.split('-').map(Number);
            const end = new Date(y, m - 1, d); end.setHours(23, 59, 59, 999);
            return at > end;
        }
        const months = Number(r?.duration_months) || 0;
        if (months <= 0) return false; // sempre
        const start = this._reminderStartDate(r);
        if (!start) return false; // sem data → não expira
        // Dura N meses CHEIOS a partir do mês de início (ex.: mai/2026 + 8 → último mês = dez/2026).
        return at.getFullYear() * 12 + at.getMonth() > start.getFullYear() * 12 + start.getMonth() + months - 1;
    },

    // Lembrete fora da janela no MÊS VISUALIZADO (ym = 'YYYY-MM'): depois do último mês da duração,
    // ou antes do mês de início definido. (_isReminderExpired olha só para HOJE; navegando para meses
    // futuros o lembrete continuava aparecendo.)
    _reminderOutOfMonth(r, ym) {
        if (!r || !/^\d{4}-\d{2}$/.test(ym || '')) return false;
        const [vy, vm] = ym.split('-').map(Number);
        const v = vy * 12 + (vm - 1);
        const start = this._reminderStartDate(r);
        if (!start) return false;
        const s0 = start.getFullYear() * 12 + start.getMonth();
        const months = Number(r.duration_months) || 0;
        if (months > 0 && v > s0 + months - 1) return true;                       // acabou
        if (r.start_month && /^\d{4}-\d{2}$/.test(r.start_month) && v < s0) return true;   // ainda não começou
        return false;
    },

    // Retorna texto curto para mostrar a duração configurada
    _reminderDurationText(r) {
        const months = Number(r?.duration_months) || 0;
        if (months <= 0) return ''; // sempre: não exibe nada
        const start = this._reminderStartDate(r);
        if (!start) return `${months} ${months === 1 ? 'mês' : 'meses'}`;
        const end = new Date(start.getFullYear(), start.getMonth() + months - 1, 1);   // último mês
        const endStr = end.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' });
        return `até ${endStr}`;
    },

    // Retorna info de parcela do lembrete (baseado no mês visualizado)
    // - { type: 'unbounded' }                          → sem prazo determinado
    // - { type: 'bounded', current, total, remaining } → parcela X/N
    _reminderInstallmentInfo(r, viewMonth = null) {
        const total = Number(r?.duration_months) || 0;
        if (total <= 0) return { type: 'unbounded' };
        const start = this._reminderStartDate(r);
        if (!start) return { type: 'bounded', current: 1, total, remaining: total };
        // Mês visualizado (padrão = mês atual)
        const ref = viewMonth || (new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0'));
        const [vy, vm] = ref.split('-').map(Number);
        const monthsDiff = (vy - start.getFullYear()) * 12 + ((vm - 1) - start.getMonth());
        const current = Math.min(total, Math.max(1, monthsDiff + 1));
        const remaining = Math.max(0, total - current);
        return { type: 'bounded', current, total, remaining };
    },

    // Texto curto para exibir no card (♾️ Sem prazo  /  📄 Parcela 3/8)
    _reminderInstallmentBadge(r, viewMonth = null) {
        const info = this._reminderInstallmentInfo(r, viewMonth);
        if (info.type === 'unbounded') return '♾️ Sem prazo';
        return `📄 Parcela ${info.current}/${info.total}`;
    },

    openReminderForm(reminder = null) {
        this.editingReminderId = reminder?.id || null;
        document.getElementById('reminder-form-title').textContent = reminder ? 'Editar Lembrete' : 'Novo Lembrete';
        document.getElementById('reminder-name-input').value    = reminder?.name    || '';
        document.getElementById('reminder-day-input').value     = reminder?.day     || '';
        document.getElementById('reminder-amount-input').value  = reminder?.amount > 0 ? reminder.amount : '';
        document.getElementById('reminder-emoji-input').value   = reminder?.emoji   || '🔔';
        document.getElementById('reminder-category-input').value = reminder?.category || '';
        // Preenche o select de categoria com as categorias disponíveis + opção de criar
        const catSel = document.getElementById('reminder-category-input');
        this._populateReminderCatSelect(catSel, reminder?.category || '');
        // Garante que painel de nova categoria esteja fechado ao abrir o form
        const ncPanel = document.getElementById('reminder-new-cat-panel');
        if (ncPanel) ncPanel.style.display = 'none';
        // Tipo
        const typeSel = document.getElementById('reminder-type-input');
        const allTypes = [
            { id: 'saida',   name: '💸 Saída (Gasto)' },
            { id: 'entrada', name: '💰 Entrada (Receita)' },
            ...Storage.getCustomTypes().map(t => ({ id: t.id, name: `${t.emoji} ${t.name}` }))
        ];
        typeSel.innerHTML = allTypes.map(t => `<option value="${t.id}" ${reminder?.type === t.id ? 'selected' : ''}>${Utils.esc(t.name)}</option>`).join('');

        // Mês de início — preenche com start_month, ou created_at, ou mês atual
        const startInput = document.getElementById('reminder-start-month');
        if (startInput) {
            let ymDefault;
            if (reminder?.start_month && /^\d{4}-\d{2}$/.test(reminder.start_month)) {
                ymDefault = reminder.start_month;
            } else if (reminder?.created_at) {
                const d = new Date(reminder.created_at);
                ymDefault = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            } else {
                const d = new Date();
                ymDefault = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            }
            startInput.value = ymDefault;
        }

        // Duração — preenche select e campo customizado, e calcula info de "até quando"
        const durSel    = document.getElementById('reminder-duration-input');
        const durCustom = document.getElementById('reminder-duration-custom');
        const durInfo   = document.getElementById('reminder-duration-info');
        const months = Number(reminder?.duration_months || 0);
        const presets = [0, 1, 2, 3, 6, 12, 24, 36];
        if (months === 0 || presets.includes(months)) {
            durSel.value = String(months);
            durCustom.classList.add('hidden');
            durCustom.value = '';
        } else {
            durSel.value = 'custom';
            durCustom.classList.remove('hidden');
            durCustom.value = String(months);
        }
        this._updateReminderDurationInfo(reminder);

        // Bind 1x dos eventos para alternar entre preset/custom (idempotente)
        if (!durSel._bound) {
            durSel.addEventListener('change', () => {
                if (durSel.value === 'custom') {
                    durCustom.classList.remove('hidden');
                    durCustom.focus();
                } else {
                    durCustom.classList.add('hidden');
                    durCustom.value = '';
                }
                this._updateReminderDurationInfo();
            });
            durCustom.addEventListener('input', () => this._updateReminderDurationInfo());
            startInput?.addEventListener('change', () => this._updateReminderDurationInfo());
            startInput?.addEventListener('input', () => this._updateReminderDurationInfo());
            durSel._bound = true;
        }

        // Modo (recorrente x pontual) + horário + data única
        const kind = reminder?.notify_date ? 'pontual' : 'recorrente';
        this._setReminderKind(kind);
        const timeInput = document.getElementById('reminder-time-input');
        if (timeInput) timeInput.value = (reminder?.notify_time && /^\d{2}:\d{2}/.test(reminder.notify_time)) ? reminder.notify_time.slice(0, 5) : '';
        const dateInput = document.getElementById('reminder-date-input');
        if (dateInput) dateInput.value = reminder?.notify_date || '';

        document.getElementById('reminder-form-modal')?.classList.remove('hidden');
        document.getElementById('reminder-name-input').focus();
    },

    // Calcula a duração atual em meses (lendo o form) e mostra a data limite
    _readReminderDurationMonths() {
        const sel = document.getElementById('reminder-duration-input');
        if (!sel) return 0;
        if (sel.value === 'custom') {
            const v = parseInt(document.getElementById('reminder-duration-custom').value);
            return isNaN(v) || v < 1 ? 0 : v;
        }
        return parseInt(sel.value) || 0;
    },

    _updateReminderDurationInfo(reminder = null) {
        const info = document.getElementById('reminder-duration-info');
        if (!info) return;
        const months = this._readReminderDurationMonths();
        if (months === 0) {
            info.textContent = 'O lembrete aparecerá todo mês até ser excluído.';
            info.className = 'text-[10px] text-gray-400 mt-1';
            return;
        }
        // Último mês = mês de início escolhido no formulário (senão criação/hoje) + (N − 1)
        const sm = document.getElementById('reminder-start-month')?.value || '';
        const start = /^\d{4}-\d{2}$/.test(sm) ? new Date(Number(sm.slice(0, 4)), Number(sm.slice(5, 7)) - 1, 1)
                    : (reminder?.created_at ? new Date(reminder.created_at) : new Date());
        const end = new Date(start.getFullYear(), start.getMonth() + months - 1, 1);
        const endStr = end.toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
        info.textContent = `Aparecerá por ${months} ${months === 1 ? 'mês' : 'meses'} (até ${endStr}).`;
        info.className = 'text-[10px] text-emerald-600 mt-1 font-medium';
    },

    closeReminderForm() {
        document.getElementById('reminder-form-modal')?.classList.add('hidden');
        this.editingReminderId = null;
    },

    // Popula o select de categoria do form de lembrete (inclui opção "Nova categoria")
    _populateReminderCatSelect(sel, selectedName = '') {
        sel.innerHTML =
            `<option value="">— Sem categoria —</option>` +
            this.categories.map(c =>
                `<option value="${this._escHtml(c.name)}" ${c.name === selectedName ? 'selected' : ''}>${c.emoji} ${this._escHtml(c.name)}</option>`
            ).join('') +
            `<option value="__new__">➕ Nova categoria…</option>`;
    },

    // Liga os eventos do painel de nova categoria no form de lembrete
    bindReminderNewCat() {
        const sel    = document.getElementById('reminder-category-input');
        const panel  = document.getElementById('reminder-new-cat-panel');
        const nameIn = document.getElementById('reminder-cat-name');
        const emojiIn= document.getElementById('reminder-cat-emoji');
        const saveBtn= document.getElementById('reminder-cat-save');
        const cancelBtn = document.getElementById('reminder-cat-cancel');
        if (!sel || !panel) return;

        // Abre painel quando usuário escolhe "Nova categoria…"
        sel.addEventListener('change', () => {
            if (sel.value === '__new__') {
                panel.style.display = 'block';
                nameIn?.focus();
            } else {
                panel.style.display = 'none';
            }
        });

        // Cancelar — fecha painel e volta para "Sem categoria"
        cancelBtn?.addEventListener('click', () => {
            panel.style.display = 'none';
            sel.value = '';
        });

        // Salvar nova categoria
        saveBtn?.addEventListener('click', async () => {
            const name  = nameIn?.value.trim().slice(0, 40);
            const emoji = Utils.cleanEmoji(emojiIn?.value, '📦');
            if (!name) { nameIn?.focus(); return; }

            saveBtn.disabled = true;
            saveBtn.textContent = 'Criando…';
            try {
                // Verifica duplicata local
                if (this.categories.find(c => c.name.toLowerCase() === name.toLowerCase())) {
                    // Já existe — apenas seleciona
                    this._populateReminderCatSelect(sel, name);
                    panel.style.display = 'none';
                    this.showToast('✅ Categoria selecionada!');
                    return;
                }
                const cat = await Storage.createCategory(name, emoji, [], 'both');
                this.categories.push(cat);
                this.categories = this._sortCategories(this.categories);
                NLP.setCategoryMap(this.categories);
                this.renderCategorySelect();
                this.renderQuickButtons();
                // Atualiza o select do lembrete e seleciona a nova categoria
                this._populateReminderCatSelect(sel, name);
                panel.style.display = 'none';
                nameIn.value  = '';
                emojiIn.value = '';
                this.showToast('✅ Categoria criada!');
            } catch (e) {
                this.showToast('❌ ' + (e.message || 'Erro ao criar categoria'), true);
            } finally {
                saveBtn.disabled = false;
                saveBtn.textContent = 'Criar';
            }
        });

        // Enter no campo de nome também salva
        nameIn?.addEventListener('keydown', e => { if (e.key === 'Enter') saveBtn?.click(); });
    },

    async saveReminderForm() {
        const name   = document.getElementById('reminder-name-input').value.trim().slice(0, 80);
        const amount = parseFloat(document.getElementById('reminder-amount-input').value) || 0;
        const emoji  = Utils.cleanEmoji(document.getElementById('reminder-emoji-input').value, '🔔');
        const catRaw   = document.getElementById('reminder-category-input').value;
        const category = catRaw === '__new__' ? '' : catRaw; // ignora opção de nova categoria não finalizada
        const type   = document.getElementById('reminder-type-input').value || 'saida';

        const kind    = document.getElementById('reminder-kind-input')?.value || 'recorrente';
        const pontual = kind === 'pontual';
        const timeRaw     = document.getElementById('reminder-time-input')?.value || '';
        const notify_time = /^\d{2}:\d{2}/.test(timeRaw) ? timeRaw.slice(0, 5) : null;

        if (!name) { document.getElementById('reminder-name-input').focus(); return; }

        // Modo pontual: data única → deriva o "dia do mês" da data e ignora duração/recorrência.
        // Modo recorrente: dia do mês + duração + mês de início (comportamento existente).
        let day, notify_date, duration_months, start_month;
        if (pontual) {
            const dateRaw = document.getElementById('reminder-date-input')?.value || '';
            if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) { this.showToast('⚠️ Escolha uma data', true); return; }
            notify_date = dateRaw;
            day = Number(dateRaw.slice(8, 10));
            duration_months = 0;
            start_month = '';
        } else {
            day = parseInt(document.getElementById('reminder-day-input').value);
            if (!day || day < 1 || day > 31) { this.showToast('⚠️ Dia inválido (1–31)', true); return; }
            notify_date = null;
            duration_months = this._readReminderDurationMonths(); // 0 = sempre
            const startRaw = document.getElementById('reminder-start-month')?.value || '';
            start_month = /^\d{4}-\d{2}$/.test(startRaw) ? startRaw : '';
        }

        const btn = document.getElementById('reminder-form-save');
        btn.disabled = true; btn.textContent = 'Salvando...';
        try {
            const fields = { name, day, amount, emoji, category, type, duration_months, start_month, notify_time, notify_date };
            if (this.editingReminderId) {
                await Storage.updateReminder(this.editingReminderId, fields);
                const idx = this.reminders.findIndex(r => r.id === this.editingReminderId);
                if (idx !== -1) this.reminders[idx] = { ...this.reminders[idx], ...fields };
            } else {
                const r = await Storage.createReminder(fields);
                this.reminders.push(r);
            }
            this.reminders.sort((a, b) => a.day - b.day);
            this.closeReminderForm();
            this.renderRemindersList();
            this.renderRemindersHome();
            this.scheduleReminderTriggers();
            PushNotif.syncSoon(true);
            this.showToast(this.editingReminderId ? '✅ Lembrete atualizado!' : '✅ Lembrete criado!');
        } catch (e) {
            this.showToast('❌ Erro: ' + e.message, true);
        } finally {
            btn.disabled = false; btn.textContent = 'Salvar';
        }
    },

    async deleteReminder(id) {
        if (!confirm('Excluir este lembrete?')) return;
        try {
            await Storage.deleteReminder(id);
            this.reminders = this.reminders.filter(r => r.id !== id);
            this.renderRemindersList();
            this.renderRemindersHome();
            PushNotif.syncSoon(true);
            this.showToast('🗑️ Lembrete excluído');
        } catch (e) {
            this.showToast('❌ Erro: ' + e.message, true);
        }
    },

    // ─── Voz no modal de lançamento ───────────────────────────────────────────
    _startModalVoice() {
        const btn      = document.getElementById('modal-voice-btn');
        const feedback = document.getElementById('modal-voice-feedback');
        const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

        if (!SpeechRec) {
            this.showToast('⚠️ Voz não disponível neste navegador', true);
            return;
        }
        if (btn._listening) return;

        const rec = new SpeechRec();
        rec.lang            = 'pt-BR';
        rec.interimResults  = false;
        rec.maxAlternatives = 1;

        // Estado: gravando
        btn._listening = true;
        btn.innerHTML  = '<span class="text-base listening">🔴</span><span>Ouvindo...</span>';
        btn.classList.add('bg-white/40');
        if (feedback) { feedback.textContent = '🎙️ Fale o lançamento...'; feedback.classList.remove('hidden'); }

        rec.onresult = (e) => {
            const text = e.results[0][0].transcript.trim();
            // Mostra o texto reconhecido em destaque para o usuário verificar
            if (feedback) {
                feedback.innerHTML = `<span class="text-white/60 text-[10px]">Reconhecido:</span> <span class="font-semibold">"${this._escHtml(text)}"</span>`;
                feedback.classList.remove('hidden');
            }
            this._fillModalFromVoice(text);
        };

        rec.onerror = (e) => {
            const msgs = {
                'not-allowed': 'Permissão de microfone negada.',
                'no-speech':   'Nenhuma fala detectada. Tente novamente.',
                'network':     'Sem internet. A voz precisa de conexão.',
            };
            const msg = msgs[e.error] || `Erro: ${e.error}`;
            if (feedback) { feedback.textContent = `⚠️ ${msg}`; }
            this.showToast(`⚠️ ${msg}`, true);
        };

        rec.onend = () => {
            btn._listening = false;
            btn.innerHTML  = '<span class="text-base">🎤</span><span>Voz</span>';
            btn.classList.remove('bg-white/40');
            // Mantém o texto reconhecido visível por mais tempo para o usuário conferir
            setTimeout(() => { if (feedback) feedback.classList.add('hidden'); }, 6000);
        };

        rec.start();
    },

    _fillModalFromVoice(text) {
        // Usa o mesmo NLP do quick-input para extrair todos os campos
        const parsed = NLP.parse(text);

        // Descrição
        if (parsed.description) {
            document.getElementById('modal-description').value = parsed.description;
            // Dispara o listener de aprendizado de categoria
            document.getElementById('modal-description').dispatchEvent(new Event('input'));
        }

        // Valor
        if (parsed.value) {
            document.getElementById('modal-value').value = this._toMaskedCurrency(parsed.value);
        }

        // Data
        if (parsed.date) {
            document.getElementById('modal-date').value = parsed.date;
            this._updateInstallmentPreview?.();
        }

        // Categoria
        if (parsed.category && parsed.category !== 'Outros') {
            const sel = document.getElementById('modal-category');
            if (sel && [...sel.options].some(o => o.value === parsed.category)) {
                sel.value = parsed.category;
                this._catAuto = true;
                this._catIsDefault = false;
                this._catUserPicked = false; // não bloqueia sugestões futuras
            }
        }

        // Tipo
        if (parsed.type) {
            this.selectModalType(parsed.type);
        }

        this.showToast('✅ Campos preenchidos por voz!');
    },

    // ─── Voice Input ──────────────────────────────────────────────────────────
    bindVoice() {
        const btn = document.getElementById('voice-btn');
        if (!('webkitSpeechRecognition' in window) && !('SpeechRecognition' in window)) {
            btn.classList.add('opacity-40');
            btn.title = 'Voz não suportada neste navegador';
            return;
        }
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        this.recognition = new SR();
        this.recognition.lang           = 'pt-BR';
        this.recognition.continuous     = false;
        this.recognition.interimResults = false;
        this.recognition.onresult = e => {
            const transcript = e.results[0][0].transcript;
            document.getElementById('quick-input').value = transcript;
            this.stopListening();
            // Mostra brevemente o texto reconhecido para o usuário conferir
            this.showToast(`🎤 "${transcript}"`, false, 3000);
            this.processQuickInput();
        };
        this.recognition.onerror = e => {
            this.stopListening();
            const msgs = {
                'network':             'Sem internet. Digite o lançamento no campo de texto.',
                'not-allowed':         'Microfone bloqueado. Clique no 🔒 da barra de endereço e permita o microfone.',
                'no-speech':           'Nenhuma fala detectada. Tente novamente.',
                'audio-capture':       'Microfone não encontrado ou ocupado por outro app.',
                'service-not-allowed': 'Serviço de voz bloqueado. Use HTTPS ou localhost.',
            };
            const msg = msgs[e.error] || `Erro de voz: ${e.error}`;
            this.showToast('🎤 ' + msg, true);
            // Fallback: foca no campo de texto para o usuário digitar
            const input = document.getElementById('quick-input');
            if (input) {
                input.focus();
                input.placeholder = '✏️ Digite o lançamento aqui...';
                setTimeout(() => {
                    input.placeholder = 'Ex: "Gastei 50 no mercado" ou "Recebi 1500 de salário"';
                }, 4000);
            }
        };
        this.recognition.onend = () => this.stopListening();
        btn.addEventListener('click', () => {
            if (this.isListening) this.stopListening(); else this.startListening();
        });
    },

    startListening() {
        if (!navigator.onLine) {
            this.showToast('🎤 Reconhecimento de voz requer conexão com a internet.', true);
            return;
        }
        this.isListening = true;
        this.recognition.start();
        const btn = document.getElementById('voice-btn');
        btn.classList.add('listening');
        btn.innerHTML = '<span class="animate-pulse">🔴</span>';
        document.getElementById('quick-input').placeholder = 'Ouvindo...';
    },

    stopListening() {
        this.isListening = false;
        try { this.recognition.stop(); } catch (_) {}
        const btn = document.getElementById('voice-btn');
        btn.classList.remove('listening');
        btn.innerHTML = '🎤';
        document.getElementById('quick-input').placeholder = 'Ex: "Gastei 50 no mercado" ou "Recebi 200 de freela"';
    },

    // ─── Render Home ──────────────────────────────────────────────────────────
    async renderHome() {
        const [summary, allMonth] = await Promise.all([
            Storage.getSummary(this.currentMonth),
            Storage.getTransactions({ month: this.currentMonth }),
            this.loadReminders()   // sempre atualiza lembretes ao renderizar home
        ]);
        // Cacheia para isReminderPaid derivar do Supabase (não depende de localStorage)
        this._monthTransactions = allMonth;
        PushNotif.syncSoon();   // avisos com o app fechado (no-op se o usuário não ativou)
        // Garante categorias renderizadas mesmo se loadCategories ocorreu antes do DOM estar pronto
        if (document.getElementById('quick-cats-grid')?.children.length === 0) {
            this.renderQuickButtons();
        }
        // Aprendizado retroativo: processa histórico existente uma única vez
        this._retroLearn(allMonth);
        // Balance com decimal em fonte menor (estilo fintech)
        const balEl = document.getElementById('balance');
        if (balEl) {
            const formatted = this.hideValues ? `R$ ${this.HIDDEN_MONEY}` : this.formatCurrency(summary.balance);
            // Separa parte inteira e decimal: "R$ 1.234,56" → ["R$ 1.234", "56"]
            const commaIdx = formatted.lastIndexOf(',');
            const intPart  = commaIdx >= 0 ? formatted.slice(0, commaIdx) : formatted;
            const decPart  = commaIdx >= 0 ? formatted.slice(commaIdx)    : '';
            balEl.innerHTML = `${intPart}<span class="balance-decimal">${decPart}</span>`;
            // oculto: cor neutra (a cor vermelha do saldo negativo entregaria o sinal)
            balEl.className = `text-4xl font-extrabold tracking-tight leading-none ${summary.balance >= 0 || this.hideValues ? 'text-white' : 'text-red-300'}`;
        }
        document.getElementById('total-income').textContent  = this.homeMoney(summary.income);
        document.getElementById('total-expense').textContent = this.homeMoney(summary.expense);
        this._renderHideValuesBtn();
        this.renderRemindersHome();
        FavoritesUI.renderHome();      // favoritos de um toque (não bloqueia a Home)

        const q = this._homeSearch.trim().toLowerCase();
        const label = document.getElementById('home-section-label');

        if (q) {
            // Busca em TODOS os meses
            const allTxns = await Storage.getTransactions();
            const filtered = allTxns.filter(t =>
                (t.description || '').toLowerCase().includes(q) ||
                (t.category    || '').toLowerCase().includes(q)
            );
            if (label) label.textContent = filtered.length
                ? `${filtered.length} resultado${filtered.length !== 1 ? 's' : ''} encontrado${filtered.length !== 1 ? 's' : ''}`
                : 'Nenhum resultado';
            this.renderTransactionList('home-transactions', filtered, q);
        } else {
            if (label) label.textContent = 'Lançamentos do mês';
            this.renderTransactionList('home-transactions', allMonth.slice(0, 30));
        }
    },

    // ─── Bind Home Search ─────────────────────────────────────────────────────
    bindHomeSearch() {
        const toggleBtn = document.getElementById('home-search-toggle');
        const bar       = document.getElementById('home-search-bar');
        const input     = document.getElementById('home-search');
        const clearBtn  = document.getElementById('home-search-clear');
        if (!toggleBtn || !bar || !input) return;

        // Abre/fecha a barra
        toggleBtn.addEventListener('click', () => {
            const isOpen = !bar.classList.contains('hidden');
            if (isOpen) {
                // Fecha e limpa
                bar.classList.add('hidden');
                input.value = '';
                this._homeSearch = '';
                toggleBtn.classList.remove('text-emerald-600', 'bg-emerald-50');
                this.renderHome();
            } else {
                bar.classList.remove('hidden');
                toggleBtn.classList.add('text-emerald-600', 'bg-emerald-50');
                setTimeout(() => input.focus(), 50);
            }
        });

        // Digitar na busca
        input.addEventListener('input', () => {
            this._homeSearch = input.value;
            clearBtn.classList.toggle('hidden', !input.value);
            this.renderHome();
        });

        // Botão ✕ dentro do input
        clearBtn.addEventListener('click', () => {
            input.value = '';
            this._homeSearch = '';
            clearBtn.classList.add('hidden');
            input.focus();
            this.renderHome();
        });

        // ESC fecha a barra
        input.addEventListener('keydown', e => {
            if (e.key === 'Escape') toggleBtn.click();
        });
    },

    // ─── Category Learning ────────────────────────────────────────────────────
    // Estrutura do mapa: { "frase": { "Categoria": contagem, ... }, ... }
    // A categoria com maior contagem vence → robusto contra erros acidentais.

    _getLearnedMap() {
        try { return JSON.parse(localStorage.getItem(this._LEARN_KEY) || '{}'); }
        catch { return {}; }
    },

    _saveLearnedMap(map) {
        try { localStorage.setItem(this._LEARN_KEY, JSON.stringify(map)); } catch {}
    },

    // Extrai tokens aprendíveis: frase completa + bigramas + palavras individuais
    _extractTokens(normDesc) {
        const stopWords = new Set([
            // Artigos / preposições / conjunções
            'para','com','uma','umas','que','por','nao','nao','foi','ser','tem',
            'ter','das','dos','numa','num','pelo','pela','este','essa','isso',
            'meu','minha','meus','minhas','seu','sua','seus','suas','mais','muito',
            'uns','ela','ele','eles','elas','nos','nas','aos',
            // ⚠️ Temporais — aparecem em todo tipo de lançamento; não identificam categoria
            'hoje','ontem','amanha','semana','passada','proxima','agora',
            'dia','dias','mes','meses','ano','anos','manha','tarde','noite',
            'segunda','terca','quarta','quinta','sexta','sabado','domingo',
            // Verbos de transação — genéricos demais
            'gastei','paguei','comprei','recebi','ganhei','fui','fiz','fez',
            'mandei','enviei','transferi','depositei','saquei',
            // Quantificadores genéricos
            'real','reais','valor','total','gasto',
        ]);
        const words = normDesc.split(/\s+/).filter(w => w.length > 2 && !stopWords.has(w));
        const tokens = new Set();

        // Frase completa (até 5 palavras — evita frases genéricas demais)
        if (words.length >= 1 && words.length <= 5) tokens.add(normDesc);

        // Bigramas (pares de palavras consecutivas)
        for (let i = 0; i < words.length - 1; i++) {
            if (words[i].length > 2 && words[i+1].length > 2)
                tokens.add(`${words[i]} ${words[i+1]}`);
        }

        // Palavras individuais com comprimento > 3
        for (const w of words) {
            if (w.length > 3) tokens.add(w);
        }

        return [...tokens];
    },

    // Incrementa contagem de (token → categoria) no mapa com peso opcional
    _learnCategory(description, category, weight = 1) {
        if (!description || !category || Storage.isFallbackCategory(category)) return;
        const map  = this._getLearnedMap();
        const norm = str => str.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
        const normalized = norm(description);

        // PRIORIDADE MÁXIMA: descrição exata (prefixo especial)
        // Peso 10× porque match exato é muito mais confiável que tokens isolados.
        if (normalized.length >= 2) {
            const exactKey = `__exact__:${normalized}`;
            if (!map[exactKey]) map[exactKey] = {};
            map[exactKey][category] = (map[exactKey][category] || 0) + weight * 10;
        }

        // Fallback: tokens (frase completa, bigramas, palavras individuais)
        const tokens = this._extractTokens(normalized);
        for (const token of tokens) {
            if (!map[token]) map[token] = {};
            map[token][category] = (map[token][category] || 0) + weight;
        }

        this._saveLearnedMap(map);
        NLP.setLearnedMap(this._resolveLearnedMap(map));
    },

    // Usuário disse que esta descrição fica em "Outros": esquece a categoria aprendida para ela
    _forgetLearned(description) {
        const key = description.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
        const map = this._getLearnedMap();
        delete map[`__exact__:${key}`];
        delete map[key];
        this._saveLearnedMap(map);
        NLP.setLearnedMap(this._resolveLearnedMap(map));
    },

    // Converte mapa de frequências → mapa simples { token: categoriaVencedora }
    // usado pelo NLP (que espera o formato simples)
    // Para chaves __exact__:xxx, removemos o prefixo para que o NLP possa usar a
    // descrição completa como termo de busca direto.
    _resolveLearnedMap(map) {
        const resolved = {};
        for (const [token, counts] of Object.entries(map)) {
            if (!counts || typeof counts !== 'object') {
                if (typeof counts === 'string') resolved[token] = counts;
                continue;
            }
            const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
            if (!best) continue;
            // Remove prefixo das chaves exatas para que o NLP encontre a frase no texto
            const key = token.startsWith('__exact__:') ? token.slice('__exact__:'.length) : token;
            resolved[key] = best[0];
        }
        return resolved;
    },

    // Inicializa NLP com mapa resolvido (chamado no init)
    _initLearnedMap() {
        NLP.setLearnedMap(this._resolveLearnedMap(this._getLearnedMap()));
    },

    // Aprende com todos os lançamentos já existentes
    // v4: aprende com TODO o histórico (até 12 meses), prioriza descrição exata,
    //     e re-treina quando o nº de transações cresce ≥ 15 desde o último treino.
    async _retroLearn(currentMonthTxns) {
        const versionKey  = 'financas_retro_learned_v4';
        const lastCountKey = 'financas_last_train_count';
        const lastCount    = parseInt(localStorage.getItem(lastCountKey) || '0');

        // Conta total de transações disponíveis no cache local (fonte rápida)
        const cached = Storage._getCachedTx ? Storage._getCachedTx() : (currentMonthTxns || []);
        const currentCount = cached.length || (currentMonthTxns?.length || 0);

        const firstRun     = !localStorage.getItem(versionKey);
        const shouldRetrain = firstRun || (currentCount - lastCount >= 15);
        if (!shouldRetrain) return;

        // Reset: rebuilda o mapa do zero
        try { localStorage.removeItem(this._LEARN_KEY); } catch {}
        NLP.setLearnedMap({});

        // Busca transações de TODOS os meses recentes (12 meses) para treinar com histórico completo
        let allTxns = [];
        try {
            const months = [];
            let ym = this.currentMonth;
            for (let i = 0; i < 12; i++) { months.push(ym); ym = this.getPrevMonth(ym); }
            const lists = await Promise.all(months.map(m => Storage.getTransactions({ month: m })));
            allTxns = lists.flat();
        } catch (_) {
            allTxns = currentMonthTxns || [];
        }

        if (!allTxns.length) {
            localStorage.setItem(versionKey, '1');
            localStorage.setItem(lastCountKey, String(currentCount));
            return;
        }

        const map = this._getLearnedMap();
        const norm = str => str.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

        for (const t of allTxns) {
            if (!t.description || !t.category || t.category === 'Outros') continue;
            const normDesc = norm(t.description);

            // PRIORIDADE MÁXIMA: descrição exata, peso 10× para vencer tokens isolados
            if (normDesc.length >= 2) {
                const exactKey = `__exact__:${normDesc}`;
                if (!map[exactKey]) map[exactKey] = {};
                map[exactKey][t.category] = (map[exactKey][t.category] || 0) + 10;
            }

            // Fallback tradicional: tokens
            const tokens = this._extractTokens(normDesc);
            for (const token of tokens) {
                if (!map[token]) map[token] = {};
                map[token][t.category] = (map[token][t.category] || 0) + 1;
            }
        }
        this._saveLearnedMap(map);
        NLP.setLearnedMap(this._resolveLearnedMap(map));
        localStorage.setItem(versionKey, '1');
        localStorage.setItem(lastCountKey, String(currentCount));
    },

    // ─── Sugestão por HISTÓRICO RECENTE (últimos 3 meses) ─────────────────────
    // Constrói um mapa em memória a partir das transações dos últimos 3 meses.
    // Peso por RECÊNCIA: mês atual = 3, anterior = 2, dois meses atrás = 1.
    // Peso extra se a categoria ainda existe na lista atual do usuário.
    async _buildRecentCategoryMap(force = false) {
        // Rebuild no máximo a cada 60s (a menos que force=true)
        const now = Date.now();
        if (!force && this._recentCatMap && (now - this._recentCatMapLoadedAt) < 60_000) return;

        try {
            const months = [this.currentMonth];
            for (let i = 0; i < 2; i++) months.push(this.getPrevMonth(months[months.length - 1]));
            const lists = await Promise.all(months.map(m => Storage.getTransactions({ month: m })));

            const norm = str => (str || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
            const userCats = new Set((this.categories || []).map(c => c.name));

            const map = {};
            months.forEach((m, idx) => {
                const weight = 3 - idx; // 3 / 2 / 1
                for (const t of lists[idx] || []) {
                    if (!t.description || !t.category || t.category === 'Outros') continue;
                    // Só considera categorias que ainda existem para o usuário
                    if (userCats.size && !userCats.has(t.category)) continue;
                    const key = norm(t.description);
                    if (key.length < 2) continue;
                    if (!map[key]) map[key] = {};
                    map[key][t.category] = (map[key][t.category] || 0) + weight;
                }
            });

            this._recentCatMap = map;
            this._recentCatMapLoadedAt = now;
        } catch (e) {
            console.warn('_buildRecentCategoryMap:', e);
            this._recentCatMap = this._recentCatMap || {};
        }
    },

    // Consulta o mapa recente. Retorna { cat, confidence, source } ou null.
    // Faz match: 1) exato  2) o texto contém a descrição salva  3) descrição salva contém o texto
    _suggestFromRecent(text) {
        if (!text || !this._recentCatMap) return null;
        const norm = text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
        if (norm.length < 2) return null;

        // 1) Match exato — 100%
        if (this._recentCatMap[norm]) {
            const entries = Object.entries(this._recentCatMap[norm]);
            const best = entries.sort((a, b) => b[1] - a[1])[0];
            if (best) return { cat: best[0], confidence: 100, source: 'recent-exact' };
        }

        // 2/3) Substring: acumula scores de descrições que contêm/estão contidas
        const candidates = {};
        for (const [key, counts] of Object.entries(this._recentCatMap)) {
            const contains = key.includes(norm) || norm.includes(key);
            if (!contains) continue;
            // Score proporcional ao overlap × peso da entrada
            const overlap = Math.min(key.length, norm.length) / Math.max(key.length, norm.length);
            if (overlap < 0.5) continue;
            for (const [cat, count] of Object.entries(counts)) {
                candidates[cat] = (candidates[cat] || 0) + count * overlap;
            }
        }
        if (!Object.keys(candidates).length) return null;
        const best = Object.entries(candidates).sort((a, b) => b[1] - a[1])[0];
        const total = Object.values(candidates).reduce((s, v) => s + v, 0);
        const confidence = Math.round((best[1] / total) * 100);
        return { cat: best[0], confidence, source: 'recent-substring' };
    },

    // Testa se o texto tem associação aprendida; retorna { cat, confidence } ou null
    _suggestLearnedCategory(text) {
        if (!text || text.length < 2) return null;
        const map = this._getLearnedMap();
        if (!Object.keys(map).length) return null;
        const norm = text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

        // 🎯 PRIORIDADE 1: match exato de descrição (peso 10× no _learnCategory)
        // Se a descrição inteira já foi vista antes, retorna a categoria com 100% de confiança
        const exactKey = `__exact__:${norm}`;
        if (map[exactKey] && typeof map[exactKey] === 'object') {
            const best = Object.entries(map[exactKey]).sort((a, b) => b[1] - a[1])[0];
            if (best) return { cat: best[0], confidence: 100 };
        }

        // 🎯 PRIORIDADE 2: match exato com lançamentos que CONTÊM o texto (substring inversa)
        // Ex: usuário digitou "Padaria", mas tem aprendizado de "Padaria do João"
        let bestSubstring = null;
        for (const key of Object.keys(map)) {
            if (!key.startsWith('__exact__:')) continue;
            const stored = key.slice('__exact__:'.length);
            // Match em ambas direções: stored contém norm OU norm contém stored
            const contains = stored.includes(norm) || norm.includes(stored);
            if (!contains) continue;
            const counts = map[key];
            if (typeof counts !== 'object') continue;
            const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
            if (!top) continue;
            // Pesa pela "qualidade" do match: quanto maior o overlap, melhor
            const overlap = Math.min(stored.length, norm.length) / Math.max(stored.length, norm.length);
            const score = top[1] * overlap;
            if (!bestSubstring || score > bestSubstring.score) {
                bestSubstring = { cat: top[0], score, overlap };
            }
        }
        if (bestSubstring && bestSubstring.overlap >= 0.5) {
            return { cat: bestSubstring.cat, confidence: Math.round(bestSubstring.overlap * 100) };
        }

        // 🎯 PRIORIDADE 3: matching por tokens (fallback do sistema antigo)
        const candidates = {};
        const tokens = this._extractTokens(norm);
        for (const token of tokens) {
            if (token.startsWith('__exact__:')) continue;
            const counts = map[token];
            if (!counts) continue;
            if (typeof counts === 'string') {
                candidates[counts] = (candidates[counts] || 0) + token.split(' ').length;
                continue;
            }
            for (const [cat, count] of Object.entries(counts)) {
                candidates[cat] = (candidates[cat] || 0) + count * token.split(' ').length;
            }
        }
        if (!Object.keys(candidates).length) return null;
        const best = Object.entries(candidates).sort((a, b) => b[1] - a[1])[0];
        const total = Object.values(candidates).reduce((s, v) => s + v, 0);
        const confidence = Math.round((best[1] / total) * 100);
        return { cat: best[0], confidence };
    },

    // ─── Render History ───────────────────────────────────────────────────────
    async renderHistory() {
        const search = document.getElementById('history-search')?.value?.toLowerCase() || '';
        const n      = this._historyMonths || 1;
        // Quando há busca ativa, também inclui meses futuros (parcelas agendadas)
        const includesFuture = !!search;
        const months = this._buildMonthRange(this.currentMonth, n, includesFuture);

        // Busca todos os meses em paralelo
        const results = await Promise.all(months.map(m => Storage.getTransactions({ month: m })));

        // Renderiza chips de categoria com base nos dados carregados
        this._renderHistoryCatChips(results.flat());

        const container = document.getElementById('history-transactions');
        if (!container) return;

        const hasCatFilter = this._historyCategories.size > 0;

        if (n === 1) {
            // ── Modo mês único ───────────────────────────────────────────────
            let list = this._applyHistoryFilters(results[0], search);
            this.renderTransactionList('history-transactions', list, search);
        } else {
            // ── Modo multi-mês: agrupa por mês com cabeçalho ─────────────────
            container.innerHTML = '';
            const MONTH_NAMES = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho',
                                 'Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
            let anyResult = false;

            for (let i = 0; i < months.length; i++) {
                const list = this._applyHistoryFilters(results[i], search);
                if (!list.length) continue;
                anyResult = true;

                const [y, m] = months[i].split('-').map(Number);

                // Cabeçalho do mês
                const header = document.createElement('div');
                header.className = 'flex items-center gap-2 mt-5 mb-1 first:mt-0';
                header.innerHTML = `
                    <span class="text-xs font-bold text-emerald-600 uppercase tracking-widest">${MONTH_NAMES[m - 1]} ${y}</span>
                    <div class="flex-1 h-px bg-emerald-100"></div>`;
                container.appendChild(header);

                const tempId = `_hist_grp_${i}`;
                const temp   = document.createElement('div');
                temp.id      = tempId;
                container.appendChild(temp);
                this.renderTransactionList(tempId, list, search);
            }

            if (!anyResult) {
                const isEmpty = !search && !hasCatFilter;
                container.innerHTML = `
                    <div class="text-center text-gray-400 py-10">
                        <div class="text-4xl mb-2">${isEmpty ? '📭' : '🔍'}</div>
                        <p>${isEmpty ? 'Nenhum lançamento no período' : 'Nenhum resultado com esses filtros'}</p>
                        ${!isEmpty ? '<p class="text-sm mt-1">Tente ajustar a busca ou as categorias</p>' : ''}
                    </div>`;
            }
        }

        // Vincula busca (uma só vez)
        const searchEl = document.getElementById('history-search');
        if (searchEl && !searchEl._bound) {
            searchEl._bound = true;
            searchEl.addEventListener('input', () => this.renderHistory());
        }

        // Atualiza visual dos pills de período
        this._updateHistoryPills();
    },

    // Aplica filtros de texto e categoria a uma lista
    _applyHistoryFilters(list, search) {
        if (search) list = list.filter(t =>
            (t.description || '').toLowerCase().includes(search) ||
            (t.category    || '').toLowerCase().includes(search)
        );
        if (this._historyCategories.size > 0) {
            list = list.filter(t => this._historyCategories.has(t.category || ''));
        }
        return list;
    },

    // Renderiza chips de categoria no painel de filtro
    _renderHistoryCatChips(allTransactions) {
        const panel = document.getElementById('history-cat-chips');
        if (!panel) return;

        // Categorias presentes nas transações carregadas, na ordem de this.categories
        const presentNames = new Set(allTransactions.map(t => t.category || '').filter(Boolean));
        const cats = this.categories.filter(c => presentNames.has(c.name));

        // Adiciona categorias que estão nos dados mas não em this.categories (ex.: legados)
        for (const name of presentNames) {
            if (!cats.find(c => c.name === name)) cats.push({ name, emoji: '📦' });
        }

        if (!cats.length) {
            panel.innerHTML = '<span class="text-xs text-gray-400 italic py-1 px-1">Sem categorias neste período</span>';
            return;
        }

        const sel = this._historyCategories;
        panel.innerHTML = cats.map(c => {
            const active = sel.has(c.name);
            return `<button class="hist-cat-chip flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap border transition-all ${active ? 'bg-emerald-500 text-white border-emerald-600' : 'bg-gray-50 text-gray-600 border-gray-200'}" data-hcat="${this._escHtml(c.name)}">
                <span>${Utils.esc(c.emoji || '📦')}</span><span>${this._escHtml(c.name)}</span>
            </button>`;
        }).join('');

        // Botão "Limpar" quando há filtro ativo
        if (sel.size > 0) {
            panel.innerHTML += `<button id="history-cat-clear" class="flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap bg-red-50 text-red-500 border border-red-200">✕ Limpar</button>`;
        }

        // Atualiza badge e cor do botão de filtro
        const badge     = document.getElementById('history-cat-badge');
        const filterBtn = document.getElementById('history-cat-filter-btn');
        if (badge) {
            badge.textContent = sel.size || '';
            badge.style.display = sel.size > 0 ? 'flex' : 'none';
        }
        if (filterBtn) {
            filterBtn.classList.toggle('bg-emerald-100', sel.size > 0);
            filterBtn.classList.toggle('text-emerald-700', sel.size > 0);
            filterBtn.classList.toggle('bg-gray-100',  sel.size === 0);
            filterBtn.classList.toggle('text-gray-600', sel.size === 0);
        }
    },

    // Gera array de N meses retroativos a partir de baseMonth (inclusive)
    _buildMonthRange(baseMonth, n, includeFuture = false) {
        const [cy, cm] = baseMonth.split('-').map(Number);
        const months = [];
        // Sempre inclui os N meses passados (comportamento original)
        for (let i = 0; i < n; i++) {
            let year = cy, month = cm - i;
            while (month <= 0) { month += 12; year--; }
            months.push(`${year}-${String(month).padStart(2, '0')}`);
        }
        // Quando includeFuture: adiciona também os próximos N meses (parcelas agendadas)
        if (includeFuture) {
            for (let i = 1; i <= n; i++) {
                let year = cy, month = cm + i;
                while (month > 12) { month -= 12; year++; }
                months.push(`${year}-${String(month).padStart(2, '0')}`);
            }
            // Ordena decrescentemente (mais recente primeiro) para renderização correta
            months.sort((a, b) => b.localeCompare(a));
        }
        return months;
    },

    // Atualiza destaque visual dos pills de período
    _updateHistoryPills() {
        document.querySelectorAll('.history-pill').forEach(pill => {
            const active = parseInt(pill.dataset.months) === (this._historyMonths || 1);
            pill.classList.toggle('pill-active', active);
        });
    },

    // Vincula cliques nos pills de período do histórico
    bindHistoryPills() {
        document.getElementById('history-period-pills')?.addEventListener('click', async e => {
            const pill = e.target.closest('.history-pill');
            if (!pill) return;
            this._historyMonths = parseInt(pill.dataset.months) || 1;
            if (this.currentTab === 'history') await this.renderHistory();
        });
    },

    // Vincula botão de filtro e cliques nos chips de categoria
    bindHistoryCatFilter() {
        // Abre/fecha painel de chips (usa style.display para evitar conflito com classes Tailwind)
        document.getElementById('history-cat-filter-btn')?.addEventListener('click', () => {
            const panel = document.getElementById('history-cat-chips');
            if (!panel) return;
            panel.style.display = (panel.style.display === 'none' || !panel.style.display) ? 'flex' : 'none';
        });

        // Clique em chip — delegação no contêiner pai (painel re-renderiza, precisa de delegação no pai fixo)
        document.getElementById('tab-history')?.addEventListener('click', async e => {
            // Chip de categoria
            const chip = e.target.closest('.hist-cat-chip');
            if (chip) {
                const cat = chip.dataset.hcat;
                if (this._historyCategories.has(cat)) {
                    this._historyCategories.delete(cat);
                } else {
                    this._historyCategories.add(cat);
                }
                await this.renderHistory();
                return;
            }
            // Botão limpar
            if (e.target.closest('#history-cat-clear')) {
                this._historyCategories.clear();
                await this.renderHistory();
            }
        });
    },

    renderTransactionList(containerId, transactions, highlight = '') {
        const container = document.getElementById(containerId);
        if (!container) return;
        if (!transactions.length) {
            container.innerHTML = highlight
                ? `<div class="text-center text-gray-400 py-10">
                       <div class="text-4xl mb-2">🔍</div>
                       <p>Nenhum lançamento encontrado</p>
                       <p class="text-sm mt-1">Tente outro termo de busca</p>
                   </div>`
                : `<div class="text-center text-gray-400 py-10">
                       <div class="text-4xl mb-2">📭</div>
                       <p>Nenhum lançamento ainda</p>
                       <p class="text-sm mt-1">Use o campo acima para adicionar</p>
                   </div>`;
            return;
        }
        const todayStr = Utils.todayLocal();

        const grouped = {};
        for (const t of transactions) {
            const d = t.date || 'sem-data';
            if (!grouped[d]) grouped[d] = [];
            grouped[d].push(t);
        }
        let html = '';
        for (const [date, items] of Object.entries(grouped)) {
            const isFuture = date !== 'sem-data' && date > todayStr;
            // Cabeçalho do grupo de data
            html += isFuture
                ? `<div class="text-xs font-semibold text-indigo-400 uppercase mt-4 mb-1 px-1">⏳ ${this.formatDateGroup(date)}</div>`
                : `<div class="text-xs font-semibold text-gray-400 uppercase mt-4 mb-1 px-1">${this.formatDateGroup(date)}</div>`;

            for (const t of items) {
                const icon  = this.getCategoryIcon(t.category);
                const beh   = Storage.getBehavior(t.type);
                const color = beh === 'soma' ? 'text-green-600' : beh === 'subtrai' ? 'text-red-600' : 'text-gray-500';
                const sign  = beh === 'soma' ? '+' : beh === 'subtrai' ? '-' : '±';
                // Badge de lembrete vinculado
                const linkedReminder = t.reminder_id ? this.reminders.find(r => r.id === t.reminder_id) : null;
                const reminderBadge  = linkedReminder
                    ? `<span class="inline-flex items-center gap-1 text-xs bg-emerald-50 text-emerald-600 border border-emerald-100 rounded-full px-2 py-0.5 mt-0.5">
                           ${Utils.esc(linkedReminder.emoji || '🔔')} ${Utils.esc(linkedReminder.name)}
                       </span>`
                    : '';
                // Badge de parcela (parcelada finita) OU de recorrência (♾️)
                const isRecurring = t.installment_group_id && (Number(t.installment_total) === 0 || Storage.isRecurringGroup(t.installment_group_id));
                const installBadge = !t.installment_group_id ? ''
                    : isRecurring
                        ? `<span class="inline-flex items-center gap-1 text-xs bg-violet-50 text-violet-600 border border-violet-100 rounded-full px-2 py-0.5 mt-0.5">
                               🔁 Recorrente
                           </span>`
                        : `<span class="inline-flex items-center gap-1 text-xs bg-purple-50 text-purple-500 border border-purple-100 rounded-full px-2 py-0.5 mt-0.5">
                               📦 ${t.installment_current}/${t.installment_total}
                           </span>`;
                const _catName    = t.category || '';
                const catDisplay  = _catName
                    ? (highlight ? this._hlText(_catName, highlight) : this._escHtml(_catName))
                    : `<span class="text-gray-300 italic text-xs">Sem categoria</span>`;
                const descDisplay = highlight ? this._hlText(t.description, highlight) : this._escHtml(t.description);
                // Badge de tipo (Entrada / Saída / tipo customizado)
                const typeBadgeColor = beh === 'soma'    ? 'bg-green-50 text-green-600 border-green-100'
                                     : beh === 'subtrai' ? 'bg-red-50 text-red-500 border-red-100'
                                     :                     'bg-gray-100 text-gray-500 border-gray-200';
                const typeObj   = (this.transactionTypes || []).find(x => x.id === t.type);
                const typeName  = typeObj ? typeObj.name
                                : t.type === 'entrada' ? 'Entrada'
                                : t.type === 'saida'   ? 'Saída'
                                : t.type               ? this._escHtml(t.type)
                                : '';
                const typeBadge = typeName
                    ? `<span class="inline-flex items-center text-xs border rounded-full px-2 py-0.5 ${typeBadgeColor} font-medium">${this._escHtml(typeName)}</span>`
                    : '';
                // Estilo do card: futuro = fundo índigo claro; passado/hoje = branco
                const cardBg   = isFuture ? 'bg-indigo-50 border-indigo-100' : 'bg-white border-gray-100';
                const iconBg   = isFuture ? 'bg-indigo-100' : 'bg-gray-100';
                html += `
                <div class="flex items-center gap-3 ${cardBg} rounded-xl p-3 mb-2 shadow-sm border transaction-item cursor-pointer" data-id="${t.id}">
                    <div class="w-10 h-10 rounded-full ${iconBg} flex items-center justify-center text-xl flex-shrink-0">${icon}</div>
                    <div class="flex-1 min-w-0">
                        <div class="font-medium text-gray-800 truncate">${catDisplay}</div>
                        <div class="text-xs text-gray-400 truncate">${descDisplay}</div>
                        <div class="flex flex-wrap items-center gap-1 mt-0.5">${typeBadge}${reminderBadge}${installBadge}${Utils.isPendingSync(t) ? '<span class="inline-flex items-center text-xs rounded-full px-2 py-0.5 font-medium" style="background:#fef3c7;color:#92400e" title="Será enviado quando a conexão voltar">⏳ pendente de envio</span>' : ''}</div>
                        ${this.getInserterBadge(t)}
                    </div>
                    <div class="flex flex-col items-end gap-0.5">
                        ${t.installment_group_id && !isRecurring ? `<div class="text-xs text-gray-400 font-normal">Total ${this.formatCurrency(t.value * t.installment_total)}</div>` : ''}
                        <div class="font-bold ${color}">${sign}${this.formatCurrency(t.value)}</div>
                        <button class="text-xs text-gray-300 hover:text-red-400 delete-btn" data-id="${t.id}" data-reminder-id="${t.reminder_id || ''}">✕</button>
                    </div>
                </div>`;
            }
        }
        container.innerHTML = html;

        container.querySelectorAll('.transaction-item').forEach(el => {
            el.addEventListener('click', async e => {
                if (e.target.classList.contains('delete-btn')) return;
                const all = await Storage.getTransactions();
                const t   = all.find(x => x.id === el.dataset.id);
                if (t) this.openModal(t);
            });
        });

        container.querySelectorAll('.delete-btn').forEach(btn => {
            btn.addEventListener('click', async e => {
                e.stopPropagation();
                // reminder_id já está no atributo do botão — não depende de fetch
                const btnReminderId = btn.dataset.reminderId || null;
                try {
                    const all = await Storage.getTransactions();
                    const t   = all.find(x => x.id === btn.dataset.id);
                    if (t?.installment_group_id) {
                        // Lançamento parcelado: pergunta o que deletar
                        const groupTxns  = all.filter(x => x.installment_group_id === t.installment_group_id);
                        const futureTxns = groupTxns.filter(x => x.installment_current >= t.installment_current);
                        const choice = await this._showInstallmentDeleteDialog(t, futureTxns.length, groupTxns.length);
                        if (!choice) return;
                        const toDelete = choice === 'all'    ? groupTxns
                                       : choice === 'future' ? futureTxns
                                       :                       [t];
                        for (const tx of toDelete) {
                            // Usa reminder_id do próprio objeto (parcelas do grupo)
                            const rid = tx.reminder_id || (tx.id === btn.dataset.id ? btnReminderId : null);
                            if (rid) this._unmarkReminderPaid(rid);
                            await Storage.deleteTransaction(tx.id);
                        }
                    } else {
                        if (!confirm('Remover este lançamento?')) return;
                        // Usa reminder_id do atributo do botão (mais confiável que o fetch)
                        if (btnReminderId) this._unmarkReminderPaid(btnReminderId);
                        await Storage.deleteTransaction(btn.dataset.id);
                    }
                    await this.renderCurrentTab();
                    if (this.currentTab !== 'home') await this.renderHome();
                } catch (err) { this.showToast('❌ Erro ao remover', true); }
            });
        });
    },

    // ─── Render Summary ───────────────────────────────────────────────────────
    getPrevMonth(ym) {
        const [y, m] = ym.split('-').map(Number);
        const d = new Date(y, m - 2, 1);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    },

    getNextMonth(ym) {
        const [y, m] = ym.split('-').map(Number);
        const d = new Date(y, m, 1); // m é o próximo mês (Date month é 0-indexed)
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    },

    formatMonthShort(ym) {
        const [y, m] = ym.split('-');
        const names = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
        return `${names[parseInt(m) - 1]}/${y.slice(2)}`;
    },

    // Cartão "Demonstrativo do mês": entradas, fixas, variáveis, investimentos, sobra e taxa de poupança vs. 2 meses anteriores.
    async _renderStatement(txns, isPeriod) {
        const card = document.getElementById('statement-card'); if (!card) return;
        if (isPeriod) { card.classList.add('hidden'); return; }
        const deps = { behaviorOf: t => Storage.getBehavior(t), roleOf: t => Storage.getInvestRole(t) };
        const cur = Statement.compute(txns, deps);
        const month = this.currentMonth, token = (this._stmtToken = (this._stmtToken || 0) + 1);
        const draw = (hist) => {
            if (token !== this._stmtToken || month !== this.currentMonth) return;   // usuário já mudou de mês/carteira
            this._lastStatement = { cur, hist, month };
            card.innerHTML = Statement.html(cur, hist, this.formatMonthShort(month));
            card.classList.toggle('hidden', !(cur.income || cur.fixed || cur.variable || cur.invest));
            document.getElementById('statement-pdf')?.addEventListener('click', () => this.exportStatementPDF());
            this._renderReserve(cur);
        };
        draw([]);
        const hist = [];
        let ym = month;
        const prevs = [];
        for (let i = 0; i < 2; i++) { ym = this.getPrevMonth(ym); prevs.unshift(ym); }
        try {
            const lists = await Promise.all(prevs.map(m => Storage.getTransactions({ month: m })));
            lists.forEach((l, i) => { const c = Statement.compute(l, deps); hist.push({ label: this.formatMonthShort(prevs[i]), rate: c.rate, cur: c }); });
        } catch { return; }
        draw(hist);
    },

    // Cartão "Reserva de emergência": 6 meses de despesas fixas x o cofrinho cujo nome contém "reserva".
    async _renderReserve(cur) {
        const card = document.getElementById('reserve-card'); if (!card) return;
        const token = this._reserveToken = (this._reserveToken || 0) + 1;
        let data = null;
        try { data = await Cofrinhos.load(); } catch {}
        if (token !== this._reserveToken) return;
        const list = data && data.mode !== 'missing' ? data.cofrinhos : [];
        const f = Reserve.findSaved(list, c => Cofrinhos._stats(c, (data.movs || []).filter(m => m.cofrinho_id === c.id)));
        const r = Reserve.compute({ monthlyCost: cur.fixed > 0 ? cur.fixed : cur.fixed + cur.variable, saved: f.saved });
        card.innerHTML = Reserve.html(r, f.found);
        card.classList.toggle('hidden', !card.innerHTML.trim());
        document.getElementById('reserve-create')?.addEventListener('click', () => Cofrinhos.openFormWithTarget(r.target, 12, 'Reserva de emergência'));
    },

    exportStatementPDF() {
        const st = this._lastStatement; if (!st) return;
        try {
            const { jsPDF } = window.jspdf; const doc = new jsPDF();
            const brl = v => this.formatCurrency(v), c = st.cur;
            doc.setFontSize(16); doc.setFont('helvetica', 'bold'); doc.text('Demonstrativo mensal', 14, 18);
            doc.setFontSize(10); doc.setFont('helvetica', 'normal'); doc.text(`${this.activeFinanca?.name || 'Pessoal'} · ${this.formatMonth(st.month)}`, 14, 25);
            doc.autoTable({ startY: 32, head: [['Item', 'Valor']], body: [
                ['Entradas', brl(c.income)], ['Despesas fixas (lembretes)', '-' + brl(c.fixed)], ['Despesas variáveis', '-' + brl(c.variable)],
                ['Investimentos', '-' + brl(c.invest)], ['Sobra do mês', brl(c.left)], ['Taxa de poupança', c.rate == null ? '—' : c.rate.toFixed(1) + '%'],
            ], styles: { fontSize: 10 }, headStyles: { fillColor: [5, 150, 105] }, columnStyles: { 1: { halign: 'right' } } });
            doc.save(`demonstrativo-${this._walletFileSlug()}-${st.month}.pdf`);
            this.showToast('✅ PDF exportado!');
        } catch (e) { this.showToast('❌ Erro ao exportar: ' + e.message, true); }
    },

    // Cartão "Fluxo de caixa 30 dias": só no mês atual (a previsão parte de hoje) e se houver lembretes.
    _renderCashflow(summary, isPeriod) {
        const card = document.getElementById('cashflow-card'); if (!card) return;
        const isCurrent = this.currentMonth === Utils.monthKeyLocal();
        const rems = (this.reminders || []).filter(r => r.active !== false);
        if (isPeriod || !isCurrent || !rems.length) { card.classList.add('hidden'); return; }
        const p = Cashflow.project({
            reminders: rems, startBalance: summary.balance, today: new Date(),
            behaviorOf: t => Storage.getBehavior(t),
            outOfMonth: (r, ym) => this._isReminderExpired(r) || this._reminderOutOfMonth(r, ym),
            isPaidNow: r => this.isReminderPaid(r.id),
        });
        card.innerHTML = Cashflow.html(p);
        card.classList.remove('hidden');
    },

    // Cartão "Faturas futuras": parcelas dos próximos meses (só no mês atual, e só se houver parcelas).
    async _renderFutureBills(isPeriod) {
        const card = document.getElementById('future-bills-card'); if (!card) return;
        if (isPeriod || this.currentMonth !== Utils.monthKeyLocal()) { card.classList.add('hidden'); return; }
        const token = this._fbToken = (this._fbToken || 0) + 1;
        const now = new Date(), end = new Date(now.getFullYear(), now.getMonth() + FutureBills.MONTHS, 0);
        let list = [];
        try { list = await Storage.getTransactions({ from: Utils.todayLocal(), to: this._localYmd(end) }); } catch { return; }
        if (token !== this._fbToken) return;
        const r = FutureBills.compute(list, now, t => Storage.getBehavior(t.type) === 'subtrai');
        card.innerHTML = FutureBills.html(r);
        card.classList.toggle('hidden', !r.any);
    },

    // Paleta Okabe-Ito (segura para daltonismo) + textura por fatia, para não depender só da cor.
    CHART_PALETTE: ['#0072B2', '#E69F00', '#009E73', '#D55E00', '#56B4E9', '#CC79A7', '#b8a900', '#6b7280'],
    _chartPattern(color, i) {
        const kind = i % 4;                                  // 0 = liso; 1 = listras; 2 = pontos; 3 = grade
        if (kind === 0 || typeof document === 'undefined') return color;
        const c = document.createElement('canvas'); c.width = c.height = 10;
        const g = c.getContext && c.getContext('2d'); if (!g) return color;
        g.fillStyle = color; g.fillRect(0, 0, 10, 10);
        g.strokeStyle = g.fillStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 2;
        if (kind === 1) { g.beginPath(); g.moveTo(0, 10); g.lineTo(10, 0); g.stroke(); }
        else if (kind === 2) { g.beginPath(); g.arc(5, 5, 1.6, 0, 7); g.fill(); }
        else { g.strokeRect(0, 0, 10, 10); }
        return g.createPattern(c, 'repeat') || color;
    },

    async renderSummary() {
        Cofrinhos.renderSummary(); // saldos dos cofrinhos (carrega em paralelo; não bloqueia o resto)
        const rng = this._summaryRange();
        const per = rng.isPeriod ? { from: rng.from, to: rng.to } : null;
        this.syncSummaryPeriodUI();
        const prevMonth = this.getPrevMonth(this.currentMonth);

        // Fetch current + previous month + 6-month trend in parallel
        let monthsForTrend = [];
        let ym = this.currentMonth;
        if (!per) for (let i = 0; i < 6; i++) { monthsForTrend.unshift(ym); ym = this.getPrevMonth(ym); }

        let summary, catTotals, prevSummary, txns, trendSummaries;
        if (per) {
            // Período livre: uma única busca; totais e categorias saem da mesma lista
            const prevPer = this._prevPeriod(per);
            [txns, prevSummary] = await Promise.all([Storage.getTransactions(rng.filters), Storage.getSummary(prevPer)]);
            summary = Storage.summarizeList(txns);
            catTotals = Storage.categoryTotalsList(txns);
            const t = this._periodTrend(txns, per);
            monthsForTrend = t.months; trendSummaries = t.rows;
            const note = document.getElementById('sum-compare-note');
            if (note) { note.textContent = `Comparado ao período anterior (${this.formatDate(prevPer.from)} a ${this.formatDate(prevPer.to)})`; note.classList.remove('hidden'); }
        } else {
            [summary, catTotals, prevSummary, txns, ...trendSummaries] = await Promise.all([
                Storage.getSummary(this.currentMonth),
                Storage.getCategoryTotals(this.currentMonth),
                Storage.getSummary(prevMonth),
                Storage.getTransactions({ month: this.currentMonth }),
                ...monthsForTrend.map(m => Storage.getSummary(m))
            ]);
            document.getElementById('sum-compare-note')?.classList.add('hidden');
        }

        // ── Cards ──────────────────────────────────────────────────────────────
        document.getElementById('sum-income').textContent  = this.formatCurrency(summary.income);
        document.getElementById('sum-expense').textContent = this.formatCurrency(summary.expense);
        document.getElementById('sum-balance').textContent = this.formatCurrency(summary.balance);
        this._renderFutureBills(!!per);
        this._renderStatement(txns, !!per);
        this._renderCashflow(summary, !!per);

        // Banner de ajuste: pagamento de cartão excluído porque há parcelas no mês
        this._renderCardPaymentNotice(summary.cardPaymentExcluded || 0, txns);

        const cmpTag = (cur, prev, invertGood = false) => {
            if (!prev) return '';
            const diff = cur - prev;
            const pct  = ((diff / prev) * 100).toFixed(1);
            const up   = diff > 0;
            const good = invertGood ? !up : up;
            const color = good ? 'text-green-500' : 'text-red-500';
            const arrow = up ? '▲' : '▼';
            return `<span class="${color}">${arrow} ${Math.abs(pct)}%</span>`;
        };
        document.getElementById('sum-income-cmp').innerHTML  = cmpTag(summary.income,  prevSummary.income,  false);
        document.getElementById('sum-expense-cmp').innerHTML = cmpTag(summary.expense, prevSummary.expense, true);
        document.getElementById('sum-balance-cmp').innerHTML = cmpTag(summary.balance, prevSummary.balance, false);

        // ── Donut chart ────────────────────────────────────────────────────────
        const labels = [], data = [], colors = [];
        const palette = this.CHART_PALETTE;   // Okabe-Ito: distinguível por quem tem daltonismo
        let ci = 0;
        for (const [cat, totals] of Object.entries(catTotals)) {
            if (totals.expense > 0) { labels.push(cat); data.push(totals.expense); colors.push(palette[ci++ % palette.length]); }
        }
        const total = data.reduce((a, b) => a + b, 0) || 1;
        const legendLabels = labels.map((l, i) => `${l} · ${Math.round((data[i] / total) * 100)}%`);

        if (this.chart) this.chart.destroy();
        const wrap = document.getElementById('expense-chart-wrap');
        if (data.length) {
            wrap.innerHTML = '<canvas id="expense-chart"></canvas>';
            this.chart = new Chart(document.getElementById('expense-chart'), {
                type: 'doughnut',
                data: { labels: legendLabels, datasets: [{ data, backgroundColor: colors.map((c, i) => this._chartPattern(c, i)), borderWidth: 2, borderColor: '#fff' }] },
                options: {
                    responsive: true,
                    plugins: {
                        legend: { position: 'bottom', labels: { padding: 12, font: { size: 14, weight: '600' }, usePointStyle: true, pointStyle: 'rectRounded' } },
                        tooltip: { callbacks: { label: ctx => ` ${ctx.label}: ${this.formatCurrency(ctx.parsed)}` } }
                    }
                }
            });
        } else {
            wrap.innerHTML = `<div class="text-center text-gray-400 py-8">Sem gastos neste ${per ? 'período' : 'mês'}</div>`;
        }

        // ── Trend bar chart ────────────────────────────────────────────────────
        // Mês: últimos 6 meses. Período: um mês por barra (só aparece se o período cobre 2+ meses).
        if (this.trendChart) { this.trendChart.destroy(); this.trendChart = null; }
        const showTrend = !per || monthsForTrend.length >= 2;
        document.querySelector('#tab-summary [data-section-id="trend"]')?.classList.toggle('hidden', !showTrend);
        const trendTitle = document.getElementById('trend-title');
        if (trendTitle) trendTitle.textContent = per ? 'Evolução por mês no período' : 'Evolução dos últimos 6 meses';
        if (showTrend) this.trendChart = new Chart(document.getElementById('trend-chart'), {
            type: 'bar',
            data: {
                labels: monthsForTrend.map(m => this.formatMonthShort(m)),
                datasets: [
                    { label: 'Entradas', data: trendSummaries.map(s => s.income),  backgroundColor: '#22c55e99', borderColor: '#22c55e', borderWidth: 1, borderRadius: 4 },
                    { label: 'Saídas',   data: trendSummaries.map(s => s.expense), backgroundColor: '#ef444499', borderColor: '#ef4444', borderWidth: 1, borderRadius: 4 }
                ]
            },
            options: {
                responsive: true,
                plugins: { legend: { position: 'top', labels: { font: { size: 11 }, padding: 10 } } },
                scales: {
                    y: { beginAtZero: true, ticks: { font: { size: 10 }, callback: v => v >= 1000 ? 'R$' + (v/1000).toFixed(0) + 'k' : 'R$' + v } },
                    x: { ticks: { font: { size: 10 } } }
                }
            }
        });

        // ── Custom types chart ─────────────────────────────────────────────────
        this.renderCustomTypesChart(txns);

        // ── 💡 Insights inteligentes ──────────────────────────────────────────
        // Insights de fim de mês, metas mensais e pendências só existem para um mês
        const goalsCard = document.getElementById('goals-card');
        if (per) {
            for (const id of ['insights-card', 'goals-card', 'reconcile-card']) document.getElementById(id)?.classList.add('hidden');
        } else {
            goalsCard?.classList.remove('hidden');
            this.renderInsightsSection(txns, prevSummary, trendSummaries);
            this.renderGoalsSection(txns);
            this.renderReconcileSection(txns);
        }

        // ── Person breakdown ───────────────────────────────────────────────────
        this.renderPersonBreakdown(txns);

        // ── Category breakdown (accordion) ────────────────────────────────────
        const totalExp = Object.values(catTotals).reduce((s, t) => s + t.expense, 0);

        // Group txns by category for quick lookup
        const txnsByCat = {};
        for (const t of txns) {
            if (!txnsByCat[t.category]) txnsByCat[t.category] = [];
            txnsByCat[t.category].push(t);
        }

        // Sort categories by expense descending
        const sortedCats = Object.entries(catTotals).sort((a, b) => b[1].expense - a[1].expense);

        let html = '';
        for (const [cat, totals] of sortedCats) {
            const pct     = totalExp > 0 && totals.expense > 0 ? ((totals.expense / totalExp) * 100).toFixed(1) : null;
            const catTxns = (txnsByCat[cat] || []).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
            const icon    = this.getCategoryIcon(cat);

            // Group by date for the panel
            const byDate = {};
            for (const t of catTxns) { const d = t.date || ''; if (!byDate[d]) byDate[d] = []; byDate[d].push(t); }

            let panelHtml = '';
            for (const [date, items] of Object.entries(byDate)) {
                panelHtml += `<div class="text-[10px] font-semibold text-emerald-500 uppercase pt-2 pb-0.5 px-1">${this.formatDateGroup(date)}</div>`;
                for (const t of items) {
                    const isIncome = Storage.getBehavior(t.type) === 'soma';
                    const badge    = this.getInserterBadge(t);
                    panelHtml += `
                    <div class="flex items-center gap-2 bg-white rounded-lg px-2.5 py-1.5 mb-1 border border-emerald-100">
                        <span class="text-base flex-shrink-0">${icon}</span>
                        <div class="flex-1 min-w-0">
                            <div class="text-xs font-medium text-gray-800 truncate">${Utils.esc(t.description || cat)}</div>
                            ${badge ? `<div class="mt-0.5">${badge}</div>` : ''}
                        </div>
                        <div class="text-xs font-bold flex-shrink-0 ${isIncome ? 'text-green-600' : 'text-red-600'}">
                            ${isIncome ? '+' : '-'}${this.formatCurrency(t.value)}
                        </div>
                    </div>`;
                }
            }
            if (!panelHtml) panelHtml = '<p class="text-xs text-gray-400 py-2 text-center">Sem lançamentos</p>';

            const barColor = totals.income > totals.expense ? 'bg-green-400' : 'bg-red-400';

            html += `
            <div class="border-b border-gray-100 last:border-0">
                <div class="flex justify-between items-center py-3 cursor-pointer select-none cat-breakdown-row" data-cat="${Utils.esc(cat)}">
                    <div class="flex items-center gap-2">
                        <div class="w-9 h-9 rounded-full bg-gray-100 flex items-center justify-center text-lg flex-shrink-0">${icon}</div>
                        <div>
                            <div class="text-sm font-semibold text-gray-800">${Utils.esc(cat)}</div>
                            <div class="text-xs text-gray-400">${catTxns.length} lançamento${catTxns.length !== 1 ? 's' : ''}${pct ? ` · ${pct}%` : ''}</div>
                        </div>
                    </div>
                    <div class="flex items-center gap-3">
                        <div class="text-right">
                            ${totals.expense > 0 ? `<div class="text-sm font-bold text-red-600">-${this.formatCurrency(totals.expense)}</div>` : ''}
                            ${totals.income  > 0 ? `<div class="text-sm font-bold text-green-600">+${this.formatCurrency(totals.income)}</div>`  : ''}
                        </div>
                        <div class="cat-chevron w-7 h-7 rounded-full bg-gray-100 flex items-center justify-center text-gray-400 text-xs transition-transform duration-200 flex-shrink-0">▼</div>
                    </div>
                </div>
                ${pct ? `<div class="w-full bg-gray-100 rounded-full h-1.5 -mt-1 mb-2"><div class="${barColor} h-1.5 rounded-full" style="width:${pct}%"></div></div>` : ''}
                <div class="cat-txn-panel hidden bg-emerald-50 rounded-2xl px-3 pt-1 pb-3 mb-2">
                    ${panelHtml}
                </div>
            </div>`;
        }
        const bd = document.getElementById('category-breakdown');
        bd.innerHTML = html || '<div class="text-gray-400 text-center py-4">Sem dados</div>';
        bd.querySelectorAll('.cat-breakdown-row').forEach(el => {
            el.addEventListener('click', () => {
                const panel   = el.parentElement.querySelector('.cat-txn-panel');
                const chevron = el.querySelector('.cat-chevron');
                const open    = !panel.classList.contains('hidden');
                panel.classList.toggle('hidden', open);
                chevron.style.transform = open ? '' : 'rotate(180deg)';
            });
        });
    },

    // ─── Investimentos: carteira por produto + meta de aporte ─────────────────
    // Abre o modal de novo lançamento já com um tipo de "aporte" pré-selecionado.
    _newAporte() {
        const aporteType = Storage.getCustomTypes().find(t => t.investRole === 'aporte');
        if (aporteType) {
            this.openModal({ type: aporteType.id });
        } else {
            this.openModal();
            this.showToast('Marque um tipo como "Aporte" em Gerenciar tipos', false);
        }
    },

    // Detecta o tipo da chave PIX (só para exibir um rótulo amigável)
    _pixKeyType(key) {
        const k = (key || '').trim();
        if (!k) return '';
        if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(k)) return 'e-mail';
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k)) return 'chave aleatória';
        if (k.startsWith('+') || /[()\-\s]/.test(k)) return 'telefone';   // formatação de telefone
        if (/^\d{11}$/.test(k)) return 'CPF';
        if (/^\d{14}$/.test(k)) return 'CNPJ';
        if (/^\d{10,13}$/.test(k)) return 'telefone';
        return 'chave';
    },

    // HTML do card "Chave PIX para aporte" (usado na aba Investir)
    _pixCardHtml() {
        const info = Storage.getPixInfo();
        const type = info.key ? this._pixKeyType(info.key) : '';
        const has  = !!info.key;
        const detalhe = (info.name || info.bank)
            ? `${info.name ? '👤 ' + this._escHtml(info.name) : ''}${info.name && info.bank ? ' · ' : ''}${info.bank ? '🏦 ' + this._escHtml(info.bank) : ''}`
            : (type ? 'Tipo: ' + type : '');
        return `
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
                <div class="flex items-center justify-between mb-1">
                    <span class="text-sm font-semibold text-gray-700">🔑 Chave PIX para aporte</span>
                    ${has ? `<div class="flex items-center gap-3">
                        <button id="inv-pix-copy" class="text-[11px] text-emerald-600 font-semibold">📋 Copiar</button>
                        <button id="inv-pix-edit" class="text-[11px] text-gray-400 font-semibold">Editar</button>
                        <button id="inv-pix-delete" class="text-[11px] text-red-400 hover:text-red-600 font-semibold">Excluir</button>
                    </div>` : ''}
                </div>
                ${has ? `
                <div class="bg-emerald-50 border border-emerald-100 rounded-xl p-3">
                    <div class="text-sm font-mono text-gray-800 break-all">${this._escHtml(info.key)}</div>
                    ${detalhe ? `<div class="text-[11px] text-gray-500 mt-1">${detalhe}</div>` : ''}
                </div>` : ''}
                <div id="inv-pix-editor" class="${has ? 'hidden ' : ''}mt-2 space-y-2">
                    <p class="text-[11px] text-gray-400">Salve a chave PIX da conta onde você deposita os aportes. O nome e o banco são opcionais (o app não consulta esses dados automaticamente).</p>
                    <input id="inv-pix-key" type="text" placeholder="Chave PIX (CPF, e-mail, telefone ou aleatória)" value="${this._escHtml(info.key)}"
                        class="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-300">
                    <div class="flex gap-2">
                        <input id="inv-pix-name" type="text" placeholder="Nome do titular (opcional)" value="${this._escHtml(info.name)}"
                            class="flex-1 min-w-0 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-300">
                        <input id="inv-pix-bank" type="text" placeholder="Banco (opcional)" value="${this._escHtml(info.bank)}"
                            class="flex-1 min-w-0 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-300">
                    </div>
                    <button id="inv-pix-save" class="w-full py-2 rounded-xl bg-emerald-600 text-white text-sm font-semibold">Salvar chave PIX</button>
                </div>
            </div>`;
    },

    // Liga os botões do card de chave PIX (salvar / copiar / editar)
    _bindInvestPix() {
        document.getElementById('inv-pix-save')?.addEventListener('click', () => {
            const key  = document.getElementById('inv-pix-key')?.value.trim() || '';
            const name = document.getElementById('inv-pix-name')?.value.trim() || '';
            const bank = document.getElementById('inv-pix-bank')?.value.trim() || '';
            Storage.setPixInfo({ key, name, bank });
            this.showToast(key ? '🔑 Chave PIX salva!' : 'Chave PIX removida');
            this.renderInvestmentsTab();
        });
        document.getElementById('inv-pix-delete')?.addEventListener('click', () => {
            if (!confirm('Excluir a chave PIX salva?\n\n(O nome do titular e o banco continuam guardados.)')) return;
            const cur = Storage.getPixInfo();
            Storage.setPixInfo({ key: '', name: cur.name, bank: cur.bank });   // só a chave; nome e banco ficam
            this.showToast('🗑️ Chave PIX excluída');
            this.renderInvestmentsTab();
        });
        document.getElementById('inv-pix-edit')?.addEventListener('click', () => {
            document.getElementById('inv-pix-editor')?.classList.toggle('hidden');
        });
        document.getElementById('inv-pix-copy')?.addEventListener('click', async () => {
            const key = Storage.getPixInfo().key;
            if (!key) return;
            try {
                await navigator.clipboard.writeText(key);
                this.showToast('📋 Chave PIX copiada!');
            } catch (_) {
                const inp = document.getElementById('inv-pix-key');
                if (inp) { inp.focus(); inp.select(); try { document.execCommand('copy'); } catch (__) {} }
                this.showToast('📋 Chave PIX copiada!');
            }
        });
    },

    // ─── Aba Investimentos ────────────────────────────────────────────────────
    async renderInvestmentsTab() {
        const body = document.getElementById('investments-tab-body');
        if (!body) return;

        // Subvisão "Cofrinhos" (objetivos de poupança) — módulo js/cofrinhos.js
        Cofrinhos.syncChrome();
        if (Cofrinhos.view === 'cofrinhos') { await Cofrinhos.render(body); return; }

        // Chave PIX vem da nuvem (igual em todos os aparelhos); não trava a tela se demorar
        // Sincroniza a chave PIX; se a nuvem responder depois do timeout e mudar algo, redesenha a aba
        const pixSync = Storage.syncPixFromCloud(true).catch(() => false);
        const pixLate = Symbol('late');
        const pixRes = await Promise.race([pixSync, new Promise(r => setTimeout(() => r(pixLate), 2500))]);
        if (pixRes === pixLate) {
            pixSync.then(changed => {
                if (changed && this.currentTab === 'investments') this.renderInvestmentsTab();
            });
        }

        let portfolio;
        try { portfolio = await Storage.getInvestmentPortfolio(this.currentMonth); }
        catch { body.innerHTML = '<p class="text-center text-gray-400 py-8 text-sm">Não foi possível carregar a carteira.</p>'; return; }

        const goal = Storage.getInvestGoal();
        const txns = portfolio.transactions || [];

        // Card da chave PIX para aporte (usado no estado vazio e no normal)
        const pixCard = this._pixCardHtml();

        // Estado vazio: nenhum tipo de investimento configurado / sem lançamentos
        if (!txns.length && !goal) {
            body.innerHTML = `
                <div class="bg-white rounded-2xl border border-gray-100 text-center text-gray-400 py-10 px-6">
                    <div class="text-4xl mb-3">📈</div>
                    <p class="text-sm font-semibold text-gray-500">Sua carteira está vazia</p>
                    <p class="text-xs mt-2 leading-relaxed">Em <b>Gerenciar tipos</b>, marque um tipo como <b>Aporte</b> (ex.: "Investimento", "Inclusão CDB") e outro como <b>Resgate</b>. Depois lance seus aportes usando a <b>categoria</b> como o produto (ex.: "CDB Banco X").</p>
                    <button id="inv-manage-types" class="mt-4 px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-semibold">Gerenciar tipos</button>
                </div>
                ${pixCard}`;
            document.getElementById('inv-manage-types')?.addEventListener('click', () => this.openTypesModal());
            this._bindInvestPix();
            return;
        }

        // ── Evolução: saldo investido acumulado por mês (últimos 12) ────────────
        const monthlyNet = {};
        for (const t of txns) {
            const ym = (t.date || '').slice(0, 7); if (!ym) continue;
            const role = Storage.getInvestRole(t.type);
            const v = Number(t.value) || 0;
            monthlyNet[ym] = (monthlyNet[ym] || 0) + (role === 'aporte' ? v : -v);
        }
        const yms = Object.keys(monthlyNet).sort();
        let acc = 0; const evoLabels = [], evoData = [];
        for (const ym of yms) { acc += monthlyNet[ym]; evoLabels.push(this.formatMonthShort(ym)); evoData.push(acc); }
        const s = Math.max(0, evoLabels.length - 12);
        const evL = evoLabels.slice(s), evD = evoData.slice(s);

        // ── Carteira por produto ────────────────────────────────────────────────
        const prodRows = portfolio.products.map(p => {
            const icon = this.getCategoryIcon(p.name);
            const pct  = portfolio.totalInvested > 0 ? Math.max(0, (p.invested / portfolio.totalInvested) * 100) : 0;
            const resgTxt = p.resgates > 0 ? ` · resgates ${this.formatCurrency(p.resgates)}` : '';
            return `
            <div class="py-2 border-b border-gray-50 last:border-0">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2 min-w-0">
                        <span class="text-base flex-shrink-0">${icon}</span>
                        <div class="min-w-0">
                            <div class="text-sm font-medium text-gray-800 truncate">${this._escHtml(p.name)}</div>
                            <div class="text-[10px] text-gray-400 truncate">${p.count} mov. · aportes ${this.formatCurrency(p.aportes)}${resgTxt}</div>
                        </div>
                    </div>
                    <div class="text-sm font-bold ${p.invested >= 0 ? 'text-emerald-600' : 'text-red-600'} flex-shrink-0">${this.formatCurrency(p.invested)}</div>
                </div>
                ${pct > 0 ? `<div class="w-full bg-gray-100 rounded-full h-1.5 mt-1"><div class="bg-emerald-500 h-1.5 rounded-full" style="width:${pct.toFixed(1)}%"></div></div>` : ''}
            </div>`;
        }).join('') || '<p class="text-xs text-gray-400 text-center py-2">Nenhum produto ainda.</p>';

        // ── Movimentos recentes (últimos 8) ─────────────────────────────────────
        const recent = [...txns].sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 8);
        const recentRows = recent.map(t => {
            const isAporte = Storage.getInvestRole(t.type) === 'aporte';
            const sign  = isAporte ? '+' : '−';
            const color = isAporte ? 'text-emerald-600' : 'text-amber-600';
            const dateTxt = t.date ? t.date.slice(8, 10) + '/' + this._monthAbbr(t.date) : '';
            return `
            <div class="inv-recent-item flex items-center gap-2 py-2 border-b border-gray-50 last:border-0 cursor-pointer hover:bg-gray-50 rounded-lg px-1" data-id="${t.id}">
                <span class="text-base flex-shrink-0">${Utils.esc(this.getCategoryIcon(t.category))}</span>
                <div class="flex-1 min-w-0">
                    <div class="text-sm text-gray-800 truncate">${this._escHtml(t.description || t.category || '—')}</div>
                    <div class="text-[10px] text-gray-400 truncate">${this._escHtml(t.category || 'Sem produto')}${dateTxt ? ' · ' + dateTxt : ''} · ${isAporte ? 'Aporte' : 'Resgate'}</div>
                </div>
                <div class="text-sm font-bold ${color} flex-shrink-0">${sign}${this.formatCurrency(t.value)}</div>
            </div>`;
        }).join('');

        // ── Meta de aporte mensal ───────────────────────────────────────────────
        const metaPct   = goal > 0 ? Math.min(100, (portfolio.monthAportes / goal) * 100) : 0;
        const metaColor = metaPct >= 100 ? 'bg-emerald-500' : 'bg-emerald-400';
        const metaBlock = `
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
                <div class="flex items-center justify-between mb-1">
                    <span class="text-sm font-semibold text-gray-700">🎯 Meta de aporte do mês</span>
                    <button id="invest-goal-edit" class="text-[11px] text-emerald-600 font-semibold">${goal > 0 ? 'Editar' : 'Definir'}</button>
                </div>
                ${goal > 0 ? `
                    <div class="flex items-center justify-between text-xs text-gray-500 mb-1">
                        <span>${this.formatCurrency(portfolio.monthAportes)} de ${this.formatCurrency(goal)}</span>
                        <span class="font-semibold ${metaPct >= 100 ? 'text-emerald-600' : 'text-gray-600'}">${metaPct.toFixed(0)}%</span>
                    </div>
                    <div class="w-full bg-gray-100 rounded-full h-2"><div class="${metaColor} h-2 rounded-full" style="width:${metaPct}%"></div></div>
                ` : `<p class="text-[11px] text-gray-400">Defina quanto quer aportar por mês para acompanhar o progresso.</p>`}
                <div id="invest-goal-editor" class="hidden mt-2 flex gap-2">
                    <input id="invest-goal-input" type="number" step="0.01" min="0" placeholder="Ex: 500" value="${goal > 0 ? goal : ''}"
                        class="flex-1 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-300">
                    <button id="invest-goal-save" class="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-semibold">OK</button>
                </div>
            </div>`;

        const tile = (label, value, color) => `
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-3 text-center">
                <div class="text-[10px] text-gray-400 uppercase tracking-wide">${label}</div>
                <div class="text-sm font-bold ${color} mt-0.5">${this.formatCurrency(value)}</div>
            </div>`;

        body.innerHTML = `
            <!-- Total investido -->
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 text-center">
                <div class="text-[11px] text-gray-400 uppercase tracking-wide">Total investido</div>
                <div class="text-2xl font-extrabold ${portfolio.totalInvested >= 0 ? 'text-emerald-600' : 'text-red-600'} mt-1">${this.formatCurrency(portfolio.totalInvested)}</div>
            </div>
            <div class="grid grid-cols-2 gap-2">
                ${tile('Total aportado', portfolio.totalAportes, 'text-emerald-600')}
                ${tile('Total resgatado', portfolio.totalResgates, 'text-amber-600')}
            </div>
            ${metaBlock}
            ${Simulator.html(goal)}
            ${pixCard}
            ${evD.length > 1 ? `
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
                <p class="text-sm font-semibold text-gray-700 mb-2">Evolução da carteira</p>
                <canvas id="invest-evo-chart" height="160"></canvas>
            </div>` : ''}
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
                <p class="text-sm font-semibold text-gray-700 mb-2">Carteira por produto</p>
                ${prodRows}
            </div>
            ${recentRows ? `
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
                <p class="text-sm font-semibold text-gray-700 mb-2">Movimentos recentes</p>
                ${recentRows}
            </div>` : ''}
            <button id="inv-new-aporte" class="w-full py-3 rounded-2xl bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 transition-colors">+ Novo aporte</button>`;

        // ── Gráfico de evolução ─────────────────────────────────────────────────
        if (evD.length > 1 && window.Chart) {
            if (this.investChart) this.investChart.destroy();
            this.investChart = new Chart(document.getElementById('invest-evo-chart'), {
                type: 'line',
                data: { labels: evL, datasets: [{ label: 'Investido', data: evD, borderColor: '#10b981', backgroundColor: '#10b98122', fill: true, tension: 0.3, pointRadius: 2 }] },
                options: {
                    responsive: true,
                    plugins: { legend: { display: false } },
                    scales: {
                        y: { beginAtZero: true, ticks: { font: { size: 10 }, callback: v => v >= 1000 ? 'R$' + (v / 1000).toFixed(0) + 'k' : 'R$' + v } },
                        x: { ticks: { font: { size: 10 } } }
                    }
                }
            });
        }

        // ── Binds ────────────────────────────────────────────────────────────────
        this._bindInvestPix();
        Simulator.bind();
        document.getElementById('sim-make-cofrinho')?.addEventListener('click', () => {
            const r = Simulator.update(); if (r) Cofrinhos.openFormWithTarget(r.target, r.need);
        });
        document.getElementById('inv-new-aporte')?.addEventListener('click', () => this._newAporte());
        document.getElementById('invest-goal-edit')?.addEventListener('click', () => {
            document.getElementById('invest-goal-editor')?.classList.toggle('hidden');
        });
        document.getElementById('invest-goal-save')?.addEventListener('click', () => {
            const v = parseFloat(document.getElementById('invest-goal-input').value) || 0;
            Storage.setInvestGoal(v);
            this.showToast(v > 0 ? '🎯 Meta de aporte salva!' : 'Meta de aporte removida');
            this.renderInvestmentsTab();
        });
        body.querySelectorAll('.inv-recent-item').forEach(el => {
            el.addEventListener('click', () => {
                const t = (portfolio.transactions || []).find(x => x.id === el.dataset.id);
                if (t) this.openModal(t);
            });
        });
    },

    // ─── Person Breakdown ─────────────────────────────────────────────────────
    renderPersonBreakdown(txns) {
        const wrap = document.getElementById('person-breakdown-wrap');
        const bd   = document.getElementById('person-breakdown');
        const myEmail = (Auth.user?.email || '').toLowerCase();

        // Tipos marcados como "não atribuir a uma pessoa" (ex.: retirada de investimento)
        // ficam de fora do Resumo por pessoa: não são atribuídos a ninguém, não entram no
        // valor, no % nem na contagem de lançamentos. Continuam contando nas demais telas.
        const npCats = new Set((this.categories || []).filter(c => c.no_person).map(c => (c.name || '').trim().toLowerCase()));
        const attributable = txns.filter(t => !Storage.isNoPerson(t.type)
            && !npCats.has((t.category || '').trim().toLowerCase()));

        // Group by email (fall back to current user for transactions with no inserter)
        // Usa o BEHAVIOR do tipo (soma / subtrai / neutro) para classificar corretamente.
        // Tipos neutros (ex: investimento, transferência) não contam como gasto nem entrada.
        const byPerson = {};
        for (const t of attributable) {
            const email = (t.inserted_by_email || myEmail).toLowerCase();
            if (!byPerson[email]) byPerson[email] = { email, income: 0, expense: 0 };
            const beh = Storage.getBehavior(t.type);
            if (beh === 'soma')         byPerson[email].income  += Number(t.value) || 0;
            else if (beh === 'subtrai') byPerson[email].expense += Number(t.value) || 0;
            // neutro: ignora totalmente nas somas (mas continua aparecendo no painel detalhado)
        }

        const people = Object.values(byPerson);

        // Exibe para todos os perfis, desde que haja ao menos um lançamento
        if (!people.length) { wrap.classList.add('hidden'); return; }
        wrap.classList.remove('hidden');

        // Sort by expense descending
        people.sort((a, b) => b.expense - a.expense);

        const totalExp = people.reduce((s, p) => s + p.expense, 0);

        const avatarPalettes = [
            ['bg-emerald-500', 'text-white'],
            ['bg-purple-500',  'text-white'],
            ['bg-orange-500',  'text-white'],
            ['bg-teal-500',    'text-white'],
            ['bg-pink-500',    'text-white'],
            ['bg-indigo-500',  'text-white'],
        ];

        // Group txns by person for panel
        const txnsByPerson = {};
        for (const t of attributable) {
            const key = (t.inserted_by_email || myEmail).toLowerCase();
            if (!txnsByPerson[key]) txnsByPerson[key] = [];
            txnsByPerson[key].push(t);
        }

        let html = '';
        for (const p of people) {
            const isMe     = p.email === myEmail;
            const label    = isMe ? 'Você' : (p.email.split('@')[0] || p.email || 'Você');
            const pct      = totalExp > 0 ? ((p.expense / totalExp) * 100).toFixed(1) : 0;
            const seed     = (p.email.charCodeAt(0) || 0) + (p.email.charCodeAt(1) || 0);   // e-mail vazio (modo local) não pode virar NaN
            const [bgCls, txtCls] = avatarPalettes[seed % avatarPalettes.length];
            const initials = label.slice(0, 2).toUpperCase();
            const barColor = isMe ? 'bg-emerald-500' : ['bg-purple-400','bg-orange-400','bg-teal-400','bg-pink-400','bg-indigo-400'][seed % 5];

            // Monta painel inline de transações
            const personTxns = (txnsByPerson[p.email] || []).sort((a, b) => (b.date || '').localeCompare(a.date || ''));

            // Helper: renderiza um item de lançamento (usado por ambas as visões)
            const renderItem = (t) => {
                const beh      = Storage.getBehavior(t.type);
                const isIncome = beh === 'soma';
                const sign     = isIncome ? '+' : beh === 'subtrai' ? '-' : '±';
                const color    = isIncome ? 'text-green-600' : beh === 'subtrai' ? 'text-red-600' : 'text-gray-500';
                const badge    = this.getInserterBadge(t);
                const catIcon  = this.getCategoryIcon(t.category);
                return `
                <div class="person-panel-item flex items-center gap-2 bg-white rounded-lg px-2.5 py-1.5 mb-1 border border-emerald-100 cursor-pointer hover:bg-emerald-50 transition-colors" data-id="${t.id}">
                    <span class="text-base flex-shrink-0">${catIcon}</span>
                    <div class="flex-1 min-w-0">
                        <div class="text-xs font-medium text-gray-800 truncate">${Utils.esc(t.description || t.category || '—')}</div>
                        <div class="text-[10px] text-gray-400 truncate">${Utils.esc(t.category || '')}${t.date ? ' · ' + t.date.slice(8) + '/' + this._monthAbbr(t.date) : ''}</div>
                        ${badge ? `<div class="mt-0.5">${badge}</div>` : ''}
                    </div>
                    <div class="text-xs font-bold flex-shrink-0 ${color}">${sign}${this.formatCurrency(t.value)}</div>
                </div>`;
            };

            // VISÃO 1: agrupada por data (padrão)
            const byDate = {};
            for (const t of personTxns) { const d = t.date || ''; if (!byDate[d]) byDate[d] = []; byDate[d].push(t); }
            let byDateHtml = '';
            for (const [date, items] of Object.entries(byDate)) {
                byDateHtml += `<div class="text-[10px] font-semibold text-emerald-500 uppercase pt-2 pb-0.5 px-1">${this.formatDateGroup(date)}</div>`;
                for (const t of items) byDateHtml += renderItem(t);
            }

            // VISÃO 2: agrupada por categoria — soma por categoria (apenas saídas para o ranking),
            //          mas exibe entradas/neutros também. Categorias ordenadas por total gasto desc.
            const byCat = {};
            for (const t of personTxns) {
                const cat = t.category || 'Sem categoria';
                if (!byCat[cat]) byCat[cat] = { items: [], expense: 0, income: 0 };
                byCat[cat].items.push(t);
                const beh = Storage.getBehavior(t.type);
                if (beh === 'subtrai') byCat[cat].expense += Number(t.value) || 0;
                else if (beh === 'soma') byCat[cat].income += Number(t.value) || 0;
            }
            const catsSorted = Object.entries(byCat).sort((a, b) => b[1].expense - a[1].expense);
            // Categorias recolhidas pelo usuário (lembradas entre as atualizações da tela)
            this._personCatCollapsed = this._personCatCollapsed || new Set();
            let byCatHtml = '';
            for (const [cat, info] of catsSorted) {
                const catIcon = this.getCategoryIcon(cat);
                const totalLine = info.expense > 0
                    ? `<span class="text-red-600 font-bold">-${this.formatCurrency(info.expense)}</span>`
                    : info.income > 0 ? `<span class="text-green-600 font-bold">+${this.formatCurrency(info.income)}</span>`
                    : '';
                const key = p.email + '::' + cat;
                const collapsed = this._personCatCollapsed.has(key);
                // Itens da categoria, do maior valor para o menor
                const sortedItems = [...info.items].sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0));
                byCatHtml += `
                <div class="person-cat-group" data-cat-key="${this._escHtml(key)}">
                    <div class="person-cat-head flex items-center justify-between pt-2 pb-0.5 px-1 cursor-pointer select-none" role="button" tabindex="0" aria-expanded="${!collapsed}" aria-label="${collapsed ? 'Expandir' : 'Recolher'} categoria ${this._escHtml(cat)}">
                        <div class="text-[10px] font-semibold text-emerald-600 uppercase flex items-center gap-1">
                            <span class="person-cat-chevron inline-block text-[9px] text-emerald-500 transition-transform duration-200" style="transform:${collapsed ? 'rotate(-90deg)' : 'none'}">▼</span>
                            <span class="text-sm">${catIcon}</span>${this._escHtml(cat)}
                            <span class="text-gray-400 normal-case">· ${info.items.length}</span>
                        </div>
                        <div class="text-[11px]">${totalLine}</div>
                    </div>
                    <div class="person-cat-items${collapsed ? ' hidden' : ''}">${sortedItems.map(renderItem).join('')}</div>
                </div>`;
            }

            // Toggle de visualização (apenas se houver lançamentos)
            let panelHtml = '';
            if (personTxns.length) {
                panelHtml = `
                <div class="flex gap-1 bg-white rounded-full p-1 mb-2 sticky top-0 z-10" data-view-toggle>
                    <button class="view-btn flex-1 text-[11px] font-semibold py-1.5 px-2 rounded-full transition-all bg-emerald-500 text-white" data-view="date">📅 Por data</button>
                    <button class="view-btn flex-1 text-[11px] font-semibold py-1.5 px-2 rounded-full transition-all text-gray-500 hover:bg-emerald-50" data-view="cat">🏷️ Por categoria</button>
                </div>
                <div data-view-content="date">${byDateHtml}</div>
                <div data-view-content="cat" class="hidden">
                    <div class="flex justify-end px-1 pt-1"><button type="button" class="person-cat-all text-[10px] font-semibold text-emerald-600 hover:underline">Recolher todas</button></div>
                    ${byCatHtml}
                </div>`;
            } else {
                panelHtml = '<p class="text-xs text-gray-400 py-2 text-center">Sem lançamentos</p>';
            }

            html += `
            <div class="border-b border-gray-100 last:border-0">
                <div class="flex justify-between items-center py-3 cursor-pointer select-none person-breakdown-row">
                    <div class="flex items-center gap-2">
                        <div class="w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 text-xs font-bold ${bgCls} ${txtCls}">${initials}</div>
                        <div>
                            <div class="text-sm font-semibold text-gray-800">${Utils.esc(label)}${isMe ? ' <span class="text-xs text-emerald-500 font-normal">(você)</span>' : ''}</div>
                            <div class="text-xs text-gray-400">${personTxns.length} lançamento${personTxns.length !== 1 ? 's' : ''}${pct > 0 ? ` · ${pct}%` : ''}</div>
                        </div>
                    </div>
                    <div class="flex items-center gap-3">
                        <div class="text-right">
                            ${p.expense > 0 ? `<div class="text-sm font-bold text-red-600">-${this.formatCurrency(p.expense)}</div>` : ''}
                            ${p.income  > 0 ? `<div class="text-sm font-bold text-green-600">+${this.formatCurrency(p.income)}</div>`  : ''}
                        </div>
                        <div class="person-chevron w-7 h-7 rounded-full bg-gray-100 flex items-center justify-center text-gray-400 text-xs transition-transform duration-200 flex-shrink-0">▼</div>
                    </div>
                </div>
                ${pct > 0 ? `<div class="w-full bg-gray-100 rounded-full h-1.5 -mt-1 mb-2"><div class="${barColor} h-1.5 rounded-full" style="width:${pct}%"></div></div>` : ''}
                <div class="person-txn-panel hidden bg-emerald-50 rounded-2xl px-3 pt-1 pb-3 mb-2" data-person-email="${Utils.esc(p.email)}">
                    ${panelHtml}
                </div>
            </div>`;
        }

        bd.innerHTML = html || '<div class="text-gray-400 text-center py-4">Sem dados</div>';

        // Accordion toggle
        bd.querySelectorAll('.person-breakdown-row').forEach(el => {
            el.addEventListener('click', () => {
                const panel   = el.parentElement.querySelector('.person-txn-panel');
                const chevron = el.querySelector('.person-chevron');
                const open    = !panel.classList.contains('hidden');
                panel.classList.toggle('hidden', open);
                chevron.style.transform = open ? '' : 'rotate(180deg)';
            });
        });

        // Toggle de visualização (Por data / Por categoria) dentro do painel
        bd.querySelectorAll('.view-btn').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation();
                const view  = btn.dataset.view;
                const panel = btn.closest('.person-txn-panel');
                if (!panel) return;
                // Alterna botões
                panel.querySelectorAll('.view-btn').forEach(b => {
                    const active = b.dataset.view === view;
                    b.classList.toggle('bg-emerald-500', active);
                    b.classList.toggle('text-white', active);
                    b.classList.toggle('text-gray-500', !active);
                });
                // Alterna conteúdo
                panel.querySelectorAll('[data-view-content]').forEach(c => {
                    c.classList.toggle('hidden', c.dataset.viewContent !== view);
                });
            });
        });

        // Categorias (visão "Por categoria"): clicar no cabeçalho recolhe/expande os lançamentos
        const setGroup = (group, collapsed) => {
            group.querySelector('.person-cat-items').classList.toggle('hidden', collapsed);
            const head = group.querySelector('.person-cat-head');
            head.setAttribute('aria-expanded', String(!collapsed));
            head.setAttribute('aria-label', (collapsed ? 'Expandir' : 'Recolher') + ' categoria ' + (group.dataset.catKey.split('::')[1] || ''));
            group.querySelector('.person-cat-chevron').style.transform = collapsed ? 'rotate(-90deg)' : 'none';
            this._personCatCollapsed[collapsed ? 'add' : 'delete'](group.dataset.catKey);
        };
        const syncAllBtn = (panel) => {
            const btn = panel.querySelector('.person-cat-all');
            if (!btn) return;
            const anyOpen = [...panel.querySelectorAll('.person-cat-items')].some(el => !el.classList.contains('hidden'));
            btn.textContent = anyOpen ? 'Recolher todas' : 'Expandir todas';
        };
        bd.querySelectorAll('.person-txn-panel').forEach(panel => syncAllBtn(panel));
        bd.querySelectorAll('.person-cat-head').forEach(head => {
            const toggle = (e) => {
                e.stopPropagation();
                const group = head.closest('.person-cat-group');
                setGroup(group, !group.querySelector('.person-cat-items').classList.contains('hidden'));
                syncAllBtn(head.closest('.person-txn-panel'));
            };
            head.addEventListener('click', toggle);
            head.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e); } });
        });
        bd.querySelectorAll('.person-cat-all').forEach(btn => {
            btn.addEventListener('click', e => {
                e.stopPropagation();
                const panel = btn.closest('.person-txn-panel');
                const anyOpen = [...panel.querySelectorAll('.person-cat-items')].some(el => !el.classList.contains('hidden'));
                panel.querySelectorAll('.person-cat-group').forEach(g => setGroup(g, anyOpen));
                syncAllBtn(panel);
            });
        });

        // Clique em item do painel → abre modal de edição
        bd.querySelectorAll('.person-panel-item').forEach(el => {
            el.addEventListener('click', e => {
                e.stopPropagation();
                const email   = el.closest('.person-txn-panel').dataset.personEmail;
                const allTxns = txnsByPerson[email] || [];
                const t = allTxns.find(x => x.id === el.dataset.id);
                if (t) this.openModal(t);
            });
        });
    },

    // ═══════════════════════════════════════════════════════════════════════
    // ─── 💡 INSIGHTS, METAS E RECONCILIAÇÃO ───────────────────────────────
    // ═══════════════════════════════════════════════════════════════════════

    // ─── Aviso: pagamento de cartão excluído do saldo ─────────────────────────
    _renderCardPaymentNotice(excluded, allTxns) {
        const wrap   = document.getElementById('card-payment-notice');
        const title  = document.getElementById('card-payment-notice-title');
        const detail = document.getElementById('card-payment-notice-detail');
        const btn    = document.getElementById('card-payment-notice-toggle');
        if (!wrap) return;

        if (!excluded || excluded <= 0) {
            wrap.classList.add('hidden');
            return;
        }

        const cardPayments  = allTxns.filter(t => Storage.isCardPayment(t) && Storage.getBehavior(t.type) === 'subtrai');
        const installCount  = allTxns.filter(t => t.installment_group_id).length;

        title.textContent = `Pagamento de cartão (${this.formatCurrency(excluded)}) não contado no saldo`;
        detail.textContent = `Detectei ${cardPayments.length} pagamento${cardPayments.length !== 1 ? 's' : ''} de cartão e ${installCount} parcela${installCount !== 1 ? 's' : ''} no mês. As parcelas já representam o gasto real — o pagamento foi descontado para evitar dupla contagem.`;
        wrap.classList.remove('hidden');

        // Toggle "Ver/Ocultar" — mostra a lista de transações excluídas
        let existingList = document.getElementById('card-payment-notice-list');
        if (existingList) existingList.remove();
        btn.onclick = () => {
            const open = document.getElementById('card-payment-notice-list');
            if (open) { open.remove(); btn.textContent = 'Ver'; return; }
            const html = cardPayments.map(t => `
                <div class="flex justify-between items-center text-[11px] py-1 border-t border-blue-100">
                    <span class="truncate text-blue-700">${this._escHtml(t.description || t.category)}</span>
                    <span class="font-semibold text-blue-800 ml-2">${this.formatCurrency(t.value)}</span>
                </div>
            `).join('');
            wrap.insertAdjacentHTML('beforeend', `<div id="card-payment-notice-list" class="w-full mt-2">${html}</div>`);
            btn.textContent = 'Ocultar';
        };
        btn.textContent = 'Ver';
    },

    // ─── Insights & Previsão ──────────────────────────────────────────────────
    async renderInsightsSection(currTxns, prevSummary, trendSummaries) {
        const card = document.getElementById('insights-card');
        const sumEl = document.getElementById('insights-summary');
        const projEl = document.getElementById('insights-projection');
        if (!card || !sumEl) return;

        try {
            // Resumo mensal: compara com mês anterior
            const prevMonth = this.getPrevMonth(this.currentMonth);
            const prevTxns  = await Storage.getTransactions({ month: prevMonth });
            const monthly   = Insights.monthlySummary(currTxns, prevTxns, this.currentMonth, prevMonth);

            if (monthly.sentences.length) {
                sumEl.innerHTML = monthly.sentences.map(s => `<p>• ${this._escHtml(s)}</p>`).join('');
                card.classList.remove('hidden');
            } else {
                sumEl.innerHTML = '<p class="text-gray-400">Sem dados suficientes para comparar.</p>';
                card.classList.remove('hidden');
            }

            // Projeção de fechamento
            const proj = Insights.projectMonthEnd(currTxns, this.currentMonth);
            if (proj.isCurrent && proj.message) {
                const goals = Storage.getGoals();
                const totalGoal = Object.values(goals).reduce((s, v) => s + Number(v || 0), 0);
                let metaTxt = '';
                if (totalGoal > 0) {
                    const overPct = ((proj.projection - totalGoal) / totalGoal) * 100;
                    if (overPct > 5)       metaTxt = ` <span class="text-red-600 font-semibold">(${overPct.toFixed(0)}% acima da meta)</span>`;
                    else if (overPct < -5) metaTxt = ` <span class="text-green-600 font-semibold">(${(-overPct).toFixed(0)}% abaixo da meta)</span>`;
                }
                projEl.innerHTML = `<p>🔮 <strong>Previsão:</strong> ${this._escHtml(proj.message)}${metaTxt}</p>`;
            } else {
                projEl.innerHTML = '';
            }

            // Recorrentes sem lembrete (busca em 6 meses)
            this._renderRecurringSuggestions();
        } catch (e) { console.warn('renderInsightsSection:', e); }
    },

    async _renderRecurringSuggestions() {
        try {
            const months = [];
            let ym = this.currentMonth;
            for (let i = 0; i < 6; i++) { months.push(ym); ym = this.getPrevMonth(ym); }
            const allTxns = (await Promise.all(months.map(m => Storage.getTransactions({ month: m })))).flat();
            const reminders = await Storage.getReminders();
            const recur = Insights.findRecurringWithoutReminder(allTxns, reminders);

            const projEl = document.getElementById('insights-projection');
            if (!projEl) return;
            if (!recur.length) return;

            const rHtml = recur.map((r, i) => `
                <div class="mt-2 bg-white rounded-xl p-2.5 border border-violet-100 flex items-center gap-2">
                    <span class="text-base">🔁</span>
                    <div class="flex-1 min-w-0">
                        <p class="text-xs font-semibold text-gray-700 truncate">${this._escHtml(r.description || r.category || '—')}</p>
                        <p class="text-[10px] text-gray-400">Aparece todo mês ≈ dia ${r.day} · média ${Insights._money(r.avgValue)}</p>
                    </div>
                    <button class="recur-create-btn text-[10px] font-semibold bg-violet-100 text-violet-700 px-2.5 py-1.5 rounded-full"
                            data-name="${this._escHtml(r.description || r.category)}"
                            data-day="${r.day}"
                            data-value="${r.avgValue.toFixed(2)}"
                            data-cat="${this._escHtml(r.category || '')}">Criar lembrete</button>
                </div>
            `).join('');

            // Estado de minimização persistido no localStorage
            const collapsedKey = 'recurring_section_collapsed';
            const isCollapsed  = localStorage.getItem(collapsedKey) === '1';
            projEl.insertAdjacentHTML('beforeend', `
                <div class="mt-2" id="recurring-section">
                    <button id="recurring-toggle" class="w-full flex items-center justify-between text-xs text-violet-700 font-semibold mt-3 mb-1 px-1 hover:bg-violet-100 rounded-md py-1 transition-colors">
                        <span>🔁 Recorrências sem lembrete (${recur.length})</span>
                        <span id="recurring-chevron" class="text-[10px] transition-transform" style="transform:${isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)'}">▼</span>
                    </button>
                    <div id="recurring-body" class="${isCollapsed ? 'hidden' : ''}">${rHtml}</div>
                </div>
            `);

            // Toggle minimizar/expandir
            document.getElementById('recurring-toggle')?.addEventListener('click', (e) => {
                e.stopPropagation();
                const body    = document.getElementById('recurring-body');
                const chevron = document.getElementById('recurring-chevron');
                const collapsedNow = body.classList.toggle('hidden');
                chevron.style.transform = collapsedNow ? 'rotate(-90deg)' : 'rotate(0deg)';
                try { localStorage.setItem(collapsedKey, collapsedNow ? '1' : '0'); } catch {}
            });

            // Liga handlers de criar lembrete
            projEl.querySelectorAll('.recur-create-btn').forEach(btn => {
                btn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    try {
                        await Storage.createReminder({
                            name:     btn.dataset.name,
                            day:      parseInt(btn.dataset.day),
                            amount:   parseFloat(btn.dataset.value),
                            category: btn.dataset.cat || 'Outros',
                            type:     'saida',
                            emoji:    '🔔',
                        });
                        this.showToast('✅ Lembrete criado!');
                        await this.loadReminders();
                        await this.renderSummary();
                    } catch (err) { this.showToast('❌ Erro ao criar lembrete', true); }
                });
            });
        } catch (e) { console.warn('_renderRecurringSuggestions:', e); }
    },

    // ─── Metas ────────────────────────────────────────────────────────────────
    renderGoalsSection(currTxns) {
        const goals = Storage.getGoals();
        const listEl     = document.getElementById('goals-list');
        const alertsEl   = document.getElementById('goals-alerts');
        const suggestBtn = document.getElementById('goals-suggest-btn');
        if (!listEl) return;

        const goalEntries = Object.entries(goals);

        // Alertas (apenas mês atual)
        const alerts = Insights.goalAlerts(currTxns, goals, this.currentMonth);
        alertsEl.innerHTML = alerts.map(a => {
            const colors = a.level === 'danger'    ? 'bg-red-50 border-red-200 text-red-700'
                         : a.level === 'warning'   ? 'bg-orange-50 border-orange-200 text-orange-700'
                         :                           'bg-yellow-50 border-yellow-200 text-yellow-700';
            const icon   = a.level === 'danger' ? '🚨' : a.level === 'warning' ? '⚠️' : '📈';
            return `<div class="${colors} border rounded-xl p-2.5 text-xs">${icon} ${this._escHtml(a.message)}</div>`;
        }).join('');

        // Lista de metas com barra de progresso
        if (!goalEntries.length) {
            listEl.innerHTML = '<p class="text-xs text-gray-400 text-center py-2">Nenhuma meta definida.</p>';
            suggestBtn.classList.remove('hidden');
        } else {
            const expByCat = Insights._expenseByCategory(currTxns);
            listEl.innerHTML = goalEntries.map(([cat, limit]) => {
                const spent = expByCat[cat] || 0;
                const pct   = Math.min(100, (spent / limit) * 100);
                const barColor = pct >= 100 ? 'bg-red-500' : pct >= 80 ? 'bg-orange-500' : 'bg-emerald-500';
                const txtColor = pct >= 100 ? 'text-red-600' : pct >= 80 ? 'text-orange-600' : 'text-emerald-700';
                return `<div>
                    <div class="flex justify-between items-center text-xs mb-1">
                        <span class="font-medium text-gray-700">${this._escHtml(cat)}</span>
                        <span class="${txtColor} font-semibold">${Insights._money(spent)} / ${Insights._money(limit)}</span>
                    </div>
                    <div class="bg-gray-100 rounded-full h-1.5"><div class="${barColor} h-1.5 rounded-full" style="width:${pct}%"></div></div>
                </div>`;
            }).join('');
            suggestBtn.classList.remove('hidden');
        }
    },

    // Sugere metas pelo histórico (mediana dos últimos 3 meses)
    async suggestAndApplyGoals() {
        try {
            const history = await Storage.getHistoryByMonth(3);
            const suggested = Insights.suggestGoals(history);
            if (!Object.keys(suggested).length) {
                this.showToast('Histórico insuficiente para sugerir metas (precisa ≥ 2 meses)', true, 4000);
                return;
            }
            // Funde com metas existentes (não sobrescreve as já definidas)
            const current = Storage.getGoals();
            const merged = { ...suggested, ...current };
            Storage.setGoals(merged);
            this.showToast(`✨ ${Object.keys(suggested).length} meta${Object.keys(suggested).length !== 1 ? 's' : ''} sugerida${Object.keys(suggested).length !== 1 ? 's' : ''} com base no histórico`, false, 3500);
            await this.renderSummary();
        } catch (e) { this.showToast('❌ Erro ao sugerir metas', true); }
    },

    openGoalsModal() {
        const modal = document.getElementById('goals-modal');
        const list  = document.getElementById('goals-modal-list');
        if (!modal || !list) return;
        const goals = Storage.getGoals();
        const cats  = this.categories || [];
        list.innerHTML = cats.map(c => {
            const val = goals[c.name] || '';
            return `<div class="flex items-center gap-2">
                <span class="text-lg">${Utils.esc(c.emoji || '📦')}</span>
                <span class="flex-1 text-sm text-gray-700">${this._escHtml(c.name)}</span>
                <div class="flex items-center gap-1">
                    <span class="text-xs text-gray-400">R$</span>
                    <input type="number" inputmode="decimal" class="goal-input w-24 border border-gray-200 rounded-lg px-2 py-1.5 text-sm text-right" placeholder="0" value="${val}" data-cat="${this._escHtml(c.name)}">
                </div>
            </div>`;
        }).join('');
        modal.classList.remove('hidden');
    },

    saveGoalsModal() {
        const inputs = document.querySelectorAll('#goals-modal-list .goal-input');
        const goals = {};
        for (const inp of inputs) {
            const v = parseFloat(inp.value);
            if (!isNaN(v) && v > 0) goals[inp.dataset.cat] = v;
        }
        Storage.setGoals(goals);
        document.getElementById('goals-modal').classList.add('hidden');
        this.showToast('✅ Metas atualizadas');
        this.renderSummary();
    },

    // ─── Reconciliação ────────────────────────────────────────────────────────
    // Gera chave estável para cada pendência (usada para "dispensar")
    _pendingKey(type, identifier) { return `${type}::${identifier}`; },

    async renderReconcileSection(monthTxns) {
        const card = document.getElementById('reconcile-card');
        const list = document.getElementById('reconcile-list');
        if (!card || !list) return;

        const dupes = Insights.findDuplicates(monthTxns);

        // Parcelas faltantes — varre 24 meses para trás + 24 para frente
        // (parcelamentos podem estar tanto no passado quanto agendados no futuro)
        const months = [];
        let ymBack = this.currentMonth;
        for (let i = 0; i < 24; i++) { months.push(ymBack); ymBack = this.getPrevMonth(ymBack); }
        let ymFwd = this.getNextMonth(this.currentMonth);
        for (let i = 0; i < 24; i++) { months.push(ymFwd); ymFwd = this.getNextMonth(ymFwd); }
        const allTxns = (await Promise.all(months.map(m => Storage.getTransactions({ month: m })))).flat();
        const missing = Insights.findMissingInstallments(allTxns);

        // Mal categorizadas (no mês atual) — só sugere categorias que o usuário possui
        const userCats = new Set((this.categories || []).map(c => c.name));
        const miscategorized = Insights.findMiscategorized(
            monthTxns,
            (text) => NLP.extractCategoryStatic(text),
            userCats
        );

        // Filtra pendências já dispensadas
        const filteredDupes  = dupes.filter(g => !Storage.isPendingDismissed(this._pendingKey('dupe', [...g.map(t => t.id)].sort().join('|'))));
        const filteredMiss   = missing.filter(m => !Storage.isPendingDismissed(this._pendingKey('miss', m.group_id)));
        const filteredMiscat = miscategorized.filter(it => !Storage.isPendingDismissed(this._pendingKey('miscat', it.tx.id)));

        const blocks = [];

        if (filteredDupes.length) {
            const dupHtml = filteredDupes.map(group => {
                const key = this._pendingKey('dupe', [...group.map(t => t.id)].sort().join('|'));
                return `
                <div class="relative bg-yellow-50 border border-yellow-200 rounded-xl p-2.5">
                    <button class="pending-dismiss absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-white border border-yellow-200 text-yellow-700 text-xs flex items-center justify-center hover:bg-yellow-100"
                            title="Dispensar este aviso" data-dismiss-key="${this._escHtml(key)}">×</button>
                    <p class="font-semibold text-yellow-800 mb-1 pr-7">🔁 ${group.length} lançamentos similares em ${group[0].date}</p>
                    ${group.map(t => `
                        <div class="flex items-center justify-between mt-1">
                            <span class="text-gray-700 truncate">${this._escHtml(t.description || t.category || '')}</span>
                            <span class="font-semibold text-red-600 ml-2">${Insights._money(t.value)}</span>
                        </div>
                    `).join('')}
                    <button class="dupe-del-btn mt-2 w-full text-[10px] font-semibold bg-red-500 text-white py-1.5 rounded-lg" data-ids="${group.slice(1).map(t => t.id).join(',')}">
                        Remover ${group.length - 1} duplicata${group.length - 1 > 1 ? 's' : ''}
                    </button>
                </div>`;
            }).join('');
            blocks.push(dupHtml);
        }

        if (filteredMiss.length) {
            const missHtml = filteredMiss.map(m => {
                const key = this._pendingKey('miss', m.group_id);
                return `
                <div class="relative bg-orange-50 border border-orange-200 rounded-xl p-2.5">
                    <button class="pending-dismiss absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-white border border-orange-200 text-orange-700 text-xs flex items-center justify-center hover:bg-orange-100"
                            title="Dispensar este aviso" data-dismiss-key="${this._escHtml(key)}">×</button>
                    <p class="font-semibold text-orange-800 mb-1 pr-7">📦 Parcela faltando: ${this._escHtml(m.description || '')}</p>
                    <p class="text-gray-600">${m.missing.length} de ${m.total} parcelas não foram lançadas</p>
                    <p class="text-[10px] text-gray-500">Faltando: ${m.missing.map(g => `${g.num}/${m.total}`).join(', ')}</p>
                    <button class="miss-create-btn mt-2 w-full text-[10px] font-semibold bg-orange-500 text-white py-1.5 rounded-lg"
                            data-group="${m.group_id}">Criar parcelas faltantes</button>
                </div>`;
            }).join('');
            blocks.push(missHtml);
        }

        if (filteredMiscat.length) {
            const miscatKeys = filteredMiscat.map(it => this._pendingKey('miscat', it.tx.id)).join(',');
            blocks.push(`
                <div class="relative bg-violet-50 border border-violet-200 rounded-xl">
                    <button class="pending-dismiss absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-white border border-violet-200 text-violet-700 text-xs flex items-center justify-center hover:bg-violet-100"
                            title="Dispensar todos estes avisos" data-dismiss-key="${this._escHtml(miscatKeys)}">×</button>
                    <button id="open-recat-btn" class="w-full text-violet-700 p-2.5 text-left font-semibold pr-9">
                        🤖 ${filteredMiscat.length} lançamento${filteredMiscat.length !== 1 ? 's' : ''} podem estar mal categorizado${filteredMiscat.length !== 1 ? 's' : ''} — revisar
                    </button>
                </div>`);
        }

        // Botão "Mostrar dispensadas" — se houver alguma escondida
        const totalHidden = (dupes.length - filteredDupes.length) + (missing.length - filteredMiss.length) + (miscategorized.length - filteredMiscat.length);
        if (totalHidden > 0) {
            blocks.push(`<button id="pendings-restore-btn" class="w-full text-[11px] text-gray-500 hover:text-gray-700 py-1.5">
                ↩️ Mostrar ${totalHidden} aviso${totalHidden !== 1 ? 's' : ''} dispensado${totalHidden !== 1 ? 's' : ''}
            </button>`);
        }

        list.innerHTML = blocks.join('');
        if (blocks.length) card.classList.remove('hidden');
        else card.classList.add('hidden');

        // Handlers
        this._miscategorizedCache = filteredMiscat;
        this._missingInstallmentsCache = filteredMiss;

        list.querySelectorAll('.dupe-del-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (!confirm('Remover duplicatas?')) return;
                const ids = btn.dataset.ids.split(',').filter(Boolean);
                for (const id of ids) {
                    try { await Storage.deleteTransaction(id); } catch (_) {}
                }
                this.showToast(`✅ ${ids.length} duplicata${ids.length !== 1 ? 's' : ''} removida${ids.length !== 1 ? 's' : ''}`);
                await this.renderCurrentTab();
            });
        });

        list.querySelectorAll('.miss-create-btn').forEach(btn => {
            btn.addEventListener('click', () => this._createMissingInstallments(btn.dataset.group));
        });

        document.getElementById('open-recat-btn')?.addEventListener('click', () => this.openRecategorizeModal());

        // Botão "×" → dispensa o aviso (sem confirmação, é não-destrutivo e reversível)
        list.querySelectorAll('.pending-dismiss').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const keys = btn.dataset.dismissKey.split(',').filter(Boolean);
                for (const k of keys) Storage.dismissPending(k);
                this.showToast(`Aviso dispensado${keys.length > 1 ? 's' : ''}`, false, 1500);
                this.renderReconcileSection(monthTxns);
            });
        });

        // Botão "Mostrar dispensadas" → restaura todas
        document.getElementById('pendings-restore-btn')?.addEventListener('click', () => {
            Storage.clearAllDismissedPendings();
            this.showToast('Avisos restaurados', false, 1500);
            this.renderReconcileSection(monthTxns);
        });
    },

    async _createMissingInstallments(groupId) {
        const m = this._missingInstallmentsCache?.find(x => x.group_id === groupId);
        if (!m) return;
        if (!confirm(`Criar ${m.missing.length} parcela(s) faltante(s) de "${m.description}"?`)) return;
        let created = 0;
        for (const gap of m.missing) {
            try {
                await Storage.addTransaction({
                    value: m.value,
                    type: m.type,
                    category: m.category,
                    description: `${m.description.replace(/\s*\(\d+\/\d+\)\s*$/, '')} (${gap.num}/${m.total})`,
                    date: gap.expectedDate,
                    notes: 'Criado via reconciliação',
                    installment_group_id: groupId,
                    installment_current: gap.num,
                    installment_total: m.total,
                });
                created++;
            } catch (_) {}
        }
        this.showToast(`✅ ${created} parcela${created !== 1 ? 's' : ''} criada${created !== 1 ? 's' : ''}`);
        await this.renderCurrentTab();
    },

    openRecategorizeModal() {
        const items = this._miscategorizedCache || [];
        if (!items.length) return;
        const modal = document.getElementById('recat-modal');
        const list  = document.getElementById('recat-modal-list');

        // Constrói lista de categorias disponíveis para o usuário escolher
        const allCats = (this.categories || []).map(c => c.name);
        const buildOptions = (selectedName) => allCats.map(name => {
            const cat = this.categories.find(c => c.name === name);
            const emoji = cat?.emoji || '📦';
            const sel = name === selectedName ? 'selected' : '';
            return `<option value="${this._escHtml(name)}" ${sel}>${Utils.esc(emoji)} ${this._escHtml(name)}</option>`;
        }).join('');

        list.innerHTML = items.map((it, i) => `
            <div class="recat-item relative flex items-start gap-2 bg-gray-50 rounded-xl p-2.5" data-idx="${i}" data-tx-id="${this._escHtml(it.tx.id)}">
                <input type="checkbox" id="recat-check-${i}" class="recat-check mt-1" data-idx="${i}" checked>
                <div class="flex-1 min-w-0 pr-7">
                    <label for="recat-check-${i}" class="block cursor-pointer">
                        <p class="text-sm font-semibold text-gray-800 truncate">${this._escHtml(it.tx.description)}</p>
                        <p class="text-[11px] text-gray-500">${Insights._money(it.tx.value)} · ${it.tx.date || ''}</p>
                    </label>
                    <div class="flex items-center gap-1.5 text-xs mt-1.5 flex-wrap">
                        <span class="text-gray-400 line-through whitespace-nowrap">${this._escHtml(it.current)}</span>
                        <span class="text-gray-400">→</span>
                        <select class="recat-cat-select bg-white border border-violet-300 rounded-lg px-1.5 py-0.5 text-violet-700 font-semibold text-xs focus:outline-none focus:ring-2 focus:ring-violet-200" data-idx="${i}">
                            ${buildOptions(it.suggested)}
                        </select>
                    </div>
                </div>
                <button class="recat-dismiss-btn absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-white border border-gray-200 text-gray-500 text-xs flex items-center justify-center hover:bg-red-50 hover:text-red-500 hover:border-red-200"
                        title="Dispensar esta sugestão (não voltará a aparecer)" data-idx="${i}">×</button>
            </div>
        `).join('');

        // Quando o usuário escolhe outra categoria no dropdown, atualiza o cache
        // para que applyRecategorize use o valor escolhido (não o sugerido original)
        list.querySelectorAll('.recat-cat-select').forEach(sel => {
            sel.addEventListener('change', e => {
                const idx = parseInt(sel.dataset.idx);
                if (items[idx]) items[idx].suggested = sel.value;
                // Marca o checkbox automaticamente (usuário interagiu)
                const cb = list.querySelector(`#recat-check-${idx}`);
                if (cb) cb.checked = true;
                e.stopPropagation();
            });
            // Impede que o clique no select propague para o label/checkbox
            sel.addEventListener('click', e => e.stopPropagation());
        });
        modal.classList.remove('hidden');

        // Handler do botão × — dispensa a sugestão individual
        list.querySelectorAll('.recat-dismiss-btn').forEach(btn => {
            btn.addEventListener('click', e => {
                e.preventDefault();
                e.stopPropagation();
                const idx  = parseInt(btn.dataset.idx);
                const item = items[idx];
                if (!item) return;
                Storage.dismissPending(this._pendingKey('miscat', item.tx.id));
                btn.closest('.recat-item').remove();
                this.showToast('Sugestão dispensada', false, 1200);
                // Se não restou nenhuma sugestão, fecha modal e re-renderiza
                if (!list.querySelectorAll('.recat-item').length) {
                    modal.classList.add('hidden');
                    this.renderSummary();
                }
            });
        });
    },

    async applyRecategorize() {
        const items   = this._miscategorizedCache || [];
        const checked = document.querySelectorAll('#recat-modal-list .recat-check:checked');
        let updated = 0;
        for (const cb of checked) {
            const it = items[parseInt(cb.dataset.idx)];
            if (!it) continue;
            try {
                await Storage.updateTransaction(it.tx.id, { category: it.suggested });
                updated++;
            } catch (_) {}
        }
        document.getElementById('recat-modal').classList.add('hidden');
        this.showToast(`✅ ${updated} lançamento${updated !== 1 ? 's' : ''} recategorizado${updated !== 1 ? 's' : ''}`);
        await this.renderCurrentTab();
    },

    // ─── Comandos compostos por voz ───────────────────────────────────────────
    handleCompoundCommand(text) {
        const segments = NLP.splitCompoundCommand(text);
        if (segments.length <= 1) return false; // não é composto
        const parsedList = segments.map(s => { const p = NLP.parse(s); return { ...p, category: this._categoryOrDefault(Storage.isFallbackCategory(p.category) ? '' : p.category, this.categories, p.type) }; });
        // Só vale a pena se ≥2 segmentos tiverem valor
        const validCount = parsedList.filter(p => p.value && p.value > 0).length;
        if (validCount < 2) return false;

        this._compoundDraft = parsedList;
        this._renderCompoundModal();
        return true;
    },

    _renderCompoundModal() {
        const modal = document.getElementById('compound-modal');
        const list  = document.getElementById('compound-modal-list');
        const drafts = this._compoundDraft || [];

        if (!drafts.length) {
            list.innerHTML = '<p class="text-sm text-gray-400 text-center py-6">Nenhum lançamento. Cancele para sair.</p>';
            modal.classList.remove('hidden');
            this._bindCompoundItemHandlers();
            return;
        }

        // Opções de categoria (todas do usuário)
        const catOptions = (selected) => (this.categories || []).map(c => {
            const sel = c.name === selected ? 'selected' : '';
            return `<option value="${this._escHtml(c.name)}" ${sel}>${Utils.esc(c.emoji || '📦')} ${this._escHtml(c.name)}</option>`;
        }).join('');

        // Opções de tipo (fixos + customizados)
        const typeOptions = (selected) => (this.transactionTypes || []).map(t => {
            const sel = t.id === selected ? 'selected' : '';
            return `<option value="${this._escHtml(t.id)}" ${sel}>${Utils.esc(t.emoji || '')} ${this._escHtml(t.name)}</option>`;
        }).join('');

        const todayStr = Utils.todayLocal();

        list.innerHTML = drafts.map((p, i) => `
            <div class="compound-item relative bg-gray-50 rounded-xl p-3 border border-gray-200" data-idx="${i}">
                <div class="flex items-center gap-2 mb-2">
                    <span class="text-xs font-semibold text-indigo-600">#${i + 1}</span>
                    <span class="text-[10px] text-gray-400 truncate flex-1 italic">"${this._escHtml(p.original || '')}"</span>
                    <button class="compound-del-btn w-6 h-6 rounded-full bg-white border border-red-200 text-red-500 text-xs flex items-center justify-center hover:bg-red-50"
                            title="Remover este lançamento" data-idx="${i}">×</button>
                </div>
                <div class="space-y-1.5">
                    <div>
                        <label class="text-[10px] text-gray-500">Descrição</label>
                        <input type="text" class="compound-desc w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm bg-white"
                               placeholder="Descrição" value="${this._escHtml(p.description || '')}" data-idx="${i}">
                    </div>
                    <div class="grid grid-cols-2 gap-1.5">
                        <div>
                            <label class="text-[10px] text-gray-500">Valor (R$)</label>
                            <input type="number" step="0.01" min="0" class="compound-val w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm bg-white text-right font-semibold"
                                   placeholder="0,00" value="${p.value ? p.value.toFixed(2) : ''}" data-idx="${i}">
                        </div>
                        <div>
                            <label class="text-[10px] text-gray-500">Data</label>
                            <input type="date" class="compound-date w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm bg-white"
                                   value="${p.date || todayStr}" data-idx="${i}">
                        </div>
                    </div>
                    <div class="grid grid-cols-2 gap-1.5">
                        <div>
                            <label class="text-[10px] text-gray-500">Tipo</label>
                            <select class="compound-type w-full border border-gray-200 rounded-lg px-1.5 py-1.5 text-sm bg-white" data-idx="${i}">
                                ${typeOptions(p.type || 'saida')}
                            </select>
                        </div>
                        <div>
                            <label class="text-[10px] text-gray-500">Categoria</label>
                            <select class="compound-cat w-full border border-gray-200 rounded-lg px-1.5 py-1.5 text-sm bg-white" data-idx="${i}">
                                ${catOptions(p.category || 'Outros')}
                            </select>
                        </div>
                    </div>
                </div>
            </div>
        `).join('');

        modal.classList.remove('hidden');
        this._bindCompoundItemHandlers();
    },

    _bindCompoundItemHandlers() {
        const list = document.getElementById('compound-modal-list');
        if (!list) return;

        // Atualiza draft conforme o usuário edita os campos
        const updateField = (field, idx, value) => {
            if (!this._compoundDraft?.[idx]) return;
            this._compoundDraft[idx][field] = value;
        };
        list.querySelectorAll('.compound-desc').forEach(inp => {
            inp.addEventListener('input', e => updateField('description', parseInt(inp.dataset.idx), inp.value));
        });
        list.querySelectorAll('.compound-val').forEach(inp => {
            inp.addEventListener('input', e => {
                const v = parseFloat(inp.value);
                updateField('value', parseInt(inp.dataset.idx), isNaN(v) ? null : v);
            });
        });
        list.querySelectorAll('.compound-date').forEach(inp => {
            inp.addEventListener('change', e => updateField('date', parseInt(inp.dataset.idx), inp.value));
        });
        list.querySelectorAll('.compound-type').forEach(sel => {
            sel.addEventListener('change', e => updateField('type', parseInt(sel.dataset.idx), sel.value));
        });
        list.querySelectorAll('.compound-cat').forEach(sel => {
            sel.addEventListener('change', e => updateField('category', parseInt(sel.dataset.idx), sel.value));
        });

        // Botão × — remove o lançamento do rascunho
        list.querySelectorAll('.compound-del-btn').forEach(btn => {
            btn.addEventListener('click', e => {
                e.preventDefault();
                e.stopPropagation();
                const idx = parseInt(btn.dataset.idx);
                if (isNaN(idx) || !this._compoundDraft) return;
                this._compoundDraft.splice(idx, 1);
                this._renderCompoundModal(); // re-renderiza com índices atualizados
                this.showToast('Lançamento removido', false, 1200);
            });
        });
    },

    async saveCompoundCommand() {
        const drafts = this._compoundDraft || [];
        // Valida: precisa ter ao menos 1 com valor > 0
        const valid = drafts.filter(p => p.value && p.value > 0);
        if (!valid.length) {
            this.showToast('⚠️ Nenhum lançamento válido (valor obrigatório)', true, 2500);
            return;
        }

        let saved = 0;
        const todayStr = Utils.todayLocal();
        for (const p of valid) {
            try {
                await Storage.addTransaction({
                    value:       p.value,
                    type:        p.type || 'saida',
                    category:    p.category || 'Outros',
                    description: p.description || 'Sem descrição',
                    date:        p.date || todayStr,
                    notes:       'Voz (composto)',
                });
                saved++;
            } catch (_) {}
        }
        document.getElementById('compound-modal').classList.add('hidden');
        this._compoundDraft = null;
        this.showToast(`✅ ${saved} lançamento${saved !== 1 ? 's' : ''} criado${saved !== 1 ? 's' : ''}!`);
        await this.renderCurrentTab();
    },

    // Liga handlers das modais e botões (chamado no init)
    bindInsightsHandlers() {
        document.getElementById('goals-edit-btn')?.addEventListener('click', () => this.openGoalsModal());
        document.getElementById('goals-modal-close')?.addEventListener('click', () => document.getElementById('goals-modal').classList.add('hidden'));
        document.getElementById('goals-modal-save')?.addEventListener('click', () => this.saveGoalsModal());
        document.getElementById('goals-suggest-btn')?.addEventListener('click', () => this.suggestAndApplyGoals());
        document.getElementById('recat-modal-close')?.addEventListener('click', () => document.getElementById('recat-modal').classList.add('hidden'));
        document.getElementById('recat-modal-cancel')?.addEventListener('click', () => document.getElementById('recat-modal').classList.add('hidden'));
        document.getElementById('recat-modal-apply')?.addEventListener('click', () => this.applyRecategorize());
        document.getElementById('compound-modal-close')?.addEventListener('click', () => document.getElementById('compound-modal').classList.add('hidden'));
        document.getElementById('compound-modal-cancel')?.addEventListener('click', () => {
            document.getElementById('compound-modal').classList.add('hidden');
            this._compoundDraft = null;
        });
        document.getElementById('compound-modal-save')?.addEventListener('click', () => this.saveCompoundCommand());
        // 🧰 Editor de layout do dashboard
        document.getElementById('dashboard-edit-btn')?.addEventListener('click', () => this._toggleDashboardEdit());
        // Aplica ordem persistida das seções (se houver)
        this._applyDashboardOrder();
    },

    // ═══════════════════════════════════════════════════════════════════════
    // ─── 🧰 EDITOR DE LAYOUT DO DASHBOARD ──────────────────────────────────
    // ═══════════════════════════════════════════════════════════════════════
    _DASHBOARD_ORDER_KEY: 'dashboard_section_order',

    _loadDashboardOrder() {
        try { return JSON.parse(localStorage.getItem(this._DASHBOARD_ORDER_KEY) || '[]'); } catch { return []; }
    },
    _saveDashboardOrder(order) {
        try { localStorage.setItem(this._DASHBOARD_ORDER_KEY, JSON.stringify(order || [])); } catch {}
    },
    _computeDashboardOrder() {
        const container = document.getElementById('summary-sections');
        if (!container) return [];
        return [...container.querySelectorAll(':scope > [data-section-id]')].map(el => el.dataset.sectionId);
    },
    _applyDashboardOrder() {
        const container = document.getElementById('summary-sections');
        if (!container) return;
        const savedOrder = this._loadDashboardOrder();
        if (!savedOrder.length) return;

        const byId = {};
        for (const el of container.querySelectorAll(':scope > [data-section-id]')) {
            byId[el.dataset.sectionId] = el;
        }
        // Reorganiza: primeiro os IDs na ordem salva, depois qualquer novo ID não presente
        const knownIds = Object.keys(byId);
        const ordered  = [
            ...savedOrder.filter(id => byId[id]),
            ...knownIds.filter(id => !savedOrder.includes(id)),
        ];
        for (const id of ordered) container.appendChild(byId[id]);
    },

    _toggleDashboardEdit() {
        const container = document.getElementById('summary-sections');
        const btn       = document.getElementById('dashboard-edit-btn');
        if (!container || !btn) return;

        const editing = container.classList.toggle('editing');
        if (editing) {
            btn.innerHTML = '<span>✓ Concluir</span>';
            btn.classList.remove('text-emerald-600');
            btn.classList.add('text-emerald-800', 'bg-emerald-100', 'px-3', 'py-1.5', 'rounded-full');
            this._bindAllSectionDrag();
            this.showToast('🎯 Arraste pelo ⋮⋮ para reordenar', false, 3000);
        } else {
            btn.innerHTML = '<span>✏️ Editar layout</span>';
            btn.classList.add('text-emerald-600');
            btn.classList.remove('text-emerald-800', 'bg-emerald-100', 'px-3', 'py-1.5', 'rounded-full');
            this._unbindAllSectionDrag();
            const order = this._computeDashboardOrder();
            this._saveDashboardOrder(order);
            this.showToast('✅ Layout salvo', false, 1500);
        }
    },

    _bindAllSectionDrag() {
        const container = document.getElementById('summary-sections');
        if (!container) return;
        this._sectionDragHandlers = [];
        for (const section of container.querySelectorAll(':scope > [data-section-id]')) {
            const handler = this._makeSectionDragHandler(section, container);
            section.addEventListener('pointerdown', handler);
            this._sectionDragHandlers.push({ section, handler });
        }
    },
    _unbindAllSectionDrag() {
        for (const { section, handler } of (this._sectionDragHandlers || [])) {
            section.removeEventListener('pointerdown', handler);
        }
        this._sectionDragHandlers = [];
    },

    // Retorna um handler de pointerdown para uma seção específica.
    // Só ativa arraste se o clique for na área do handle (::before, top-right).
    _makeSectionDragHandler(section, container) {
        return (e) => {
            // Só arrasta quando o pointer está sobre o handle (canto superior direito)
            const rect = section.getBoundingClientRect();
            const dx = rect.right - e.clientX;
            const dy = e.clientY - rect.top;
            const inHandle = dx >= 0 && dx <= 40 && dy >= 0 && dy <= 40;
            if (!inHandle) return;

            e.preventDefault();
            const startY = e.clientY;
            const initialRect = section.getBoundingClientRect();
            let placeholder = document.createElement('div');
            placeholder.className = 'section-placeholder';
            placeholder.style.height = initialRect.height + 'px';
            container.insertBefore(placeholder, section);
            section.classList.add('dragging');
            section.style.position = 'relative';

            const onMove = (ev) => {
                const dy = ev.clientY - startY;
                section.style.transform = `translateY(${dy}px)`;
                // Detecta seção sob o cursor e move o placeholder
                const others = [...container.querySelectorAll(':scope > [data-section-id]')].filter(el => el !== section);
                for (const other of others) {
                    const r = other.getBoundingClientRect();
                    if (ev.clientY >= r.top && ev.clientY <= r.bottom) {
                        const mid = r.top + r.height / 2;
                        if (ev.clientY < mid) container.insertBefore(placeholder, other);
                        else                  container.insertBefore(placeholder, other.nextSibling);
                        break;
                    }
                }
            };
            const onUp = () => {
                container.insertBefore(section, placeholder);
                placeholder.remove();
                section.classList.remove('dragging');
                section.style.transform = '';
                section.style.position = '';
                document.removeEventListener('pointermove', onMove);
                document.removeEventListener('pointerup', onUp);
                document.removeEventListener('pointercancel', onUp);
                // Salva a nova ordem imediatamente (persiste mesmo se sair do modo edição)
                const order = this._computeDashboardOrder();
                this._saveDashboardOrder(order);
            };
            document.addEventListener('pointermove', onMove);
            document.addEventListener('pointerup', onUp);
            document.addEventListener('pointercancel', onUp);
        };
    },

    // ─── Custom Types Chart ───────────────────────────────────────────────────
    renderCustomTypesChart(txns) {
        const wrap = document.getElementById('custom-types-chart-wrap');
        if (!wrap) return;

        // Usa todos os tipos de todos os perfis para encontrar lançamentos com tipos customizados
        const customs = Storage.getAllCustomTypesForChart();
        if (!customs.length) { wrap.classList.add('hidden'); return; }

        // Agrupa total por tipo customizado
        const totals = {};
        for (const t of txns) {
            if (!customs.find(c => c.id === t.type)) continue;
            totals[t.type] = (totals[t.type] || 0) + Number(t.value);
        }

        if (!Object.keys(totals).length) { wrap.classList.add('hidden'); return; }
        wrap.classList.remove('hidden');

        // Cards resumo por tipo
        const cardsEl = document.getElementById('custom-types-cards');
        if (cardsEl) {
            cardsEl.innerHTML = customs
                .filter(ct => totals[ct.id])
                .map(ct => {
                    const hex = this._getTypeColorHex(ct.color);
                    const behaviorIcon = ct.behavior === 'soma' ? '➕' : ct.behavior === 'subtrai' ? '➖' : '⬜';
                    return `<div class="flex items-center gap-2 px-3 py-2 rounded-xl border-2 text-sm font-semibold"
                        style="border-color:${hex};color:${hex};background:${hex}18">
                        <span>${Utils.esc(ct.emoji)}</span>
                        <span>${Utils.esc(ct.name)}</span>
                        <span class="font-bold">${this.formatCurrency(totals[ct.id])}</span>
                        <span class="text-xs font-normal opacity-70">${behaviorIcon}</span>
                    </div>`;
                }).join('');
        }

        // Gráfico de barras horizontais
        const labels = [], data = [], colors = [];
        for (const ct of customs) {
            if (!totals[ct.id]) continue;
            labels.push(ct.emoji + ' ' + ct.name);
            data.push(totals[ct.id]);
            colors.push(this._getTypeColorHex(ct.color));
        }

        if (this.customTypesChart) this.customTypesChart.destroy();
        document.getElementById('custom-types-chart-inner').innerHTML = '<canvas id="custom-types-chart"></canvas>';
        this.customTypesChart = new Chart(document.getElementById('custom-types-chart'), {
            type: 'bar',
            data: {
                labels,
                datasets: [{
                    data,
                    backgroundColor: colors.map(c => c + '44'),
                    borderColor: colors,
                    borderWidth: 2,
                    borderRadius: 6
                }]
            },
            options: {
                indexAxis: 'y',
                responsive: true,
                plugins: {
                    legend: { display: false },
                    tooltip: { callbacks: { label: ctx => ' ' + this.formatCurrency(ctx.parsed.x) } }
                },
                scales: {
                    x: { beginAtZero: true, ticks: { font: { size: 10 }, callback: v => v >= 1000 ? 'R$' + (v / 1000).toFixed(0) + 'k' : 'R$' + v } },
                    y: { ticks: { font: { size: 12 } } }
                }
            }
        });
    },

    // ─── Category Detail ──────────────────────────────────────────────────────
    async openCategoryDetail(cat) {
        const modal = document.getElementById('cat-detail-modal');
        modal.classList.remove('hidden');

        const icon = this.getCategoryIcon(cat);
        document.getElementById('cat-detail-title').textContent  = `${icon} ${cat}`;
        document.getElementById('cat-detail-month').textContent  = this.formatMonth(this.currentMonth);
        document.getElementById('cat-detail-list').innerHTML     = '<div class="text-center text-gray-400 py-8 text-sm">Carregando...</div>';
        document.getElementById('cat-detail-totals').innerHTML   = '';

        const all = await Storage.getTransactions({ month: this.currentMonth });
        const txns = all.filter(t => t.category === cat).sort((a, b) => b.date.localeCompare(a.date));

        const income  = txns.filter(t => Storage.getBehavior(t.type) === 'soma').reduce((s, t) => s + Number(t.value), 0);
        const expense = txns.filter(t => Storage.getBehavior(t.type) === 'subtrai').reduce((s, t) => s + Number(t.value), 0);

        document.getElementById('cat-detail-totals').innerHTML = `
            ${expense > 0 ? `<span class="px-3 py-1 bg-red-50 text-red-600 rounded-full text-xs font-semibold">Saídas: ${this.formatCurrency(expense)}</span>` : ''}
            ${income  > 0 ? `<span class="px-3 py-1 bg-green-50 text-green-600 rounded-full text-xs font-semibold">Entradas: ${this.formatCurrency(income)}</span>` : ''}`;

        if (!txns.length) {
            document.getElementById('cat-detail-list').innerHTML = '<div class="text-center text-gray-400 py-8 text-sm">Nenhum lançamento</div>';
            return;
        }

        const listEl = document.getElementById('cat-detail-list');
        listEl.innerHTML = txns.map(t => {
            const beh   = Storage.getBehavior(t.type);
            const sign  = beh === 'soma' ? '+' : beh === 'subtrai' ? '-' : '±';
            const color = beh === 'soma' ? 'text-green-600' : beh === 'subtrai' ? 'text-red-600' : 'text-gray-500';
            const badge = this.getInserterBadge(t);
            return `
            <div class="flex items-center gap-3 py-2.5 border-b border-gray-50 last:border-0 cursor-pointer hover:bg-gray-50 rounded-xl px-1 -mx-1 cat-detail-item" data-id="${t.id}">
                <div class="text-center flex-shrink-0 w-10">
                    <div class="text-xs font-bold text-gray-600">${t.date.slice(8)}</div>
                    <div class="text-xs text-gray-400">${this._monthAbbr(t.date)}</div>
                </div>
                <div class="flex-1 min-w-0">
                    <div class="text-sm text-gray-700 truncate">${Utils.esc(t.description)}</div>
                    ${badge ? `<div class="mt-0.5">${badge}</div>` : ''}
                </div>
                <div class="font-bold text-sm ${color} flex-shrink-0">${sign}${this.formatCurrency(t.value)}</div>
            </div>`;
        }).join('');

        listEl.querySelectorAll('.cat-detail-item').forEach(el => {
            el.addEventListener('click', () => {
                const t = txns.find(x => x.id === el.dataset.id);
                if (t) { this.closeCategoryDetail(); this.openModal(t); }
            });
        });
    },

    closeCategoryDetail() {
        document.getElementById('cat-detail-modal').classList.add('hidden');
    },

    // O ✕/fundo de #person-detail-modal já chamavam isto, mas a função não existia (erro no console ao clicar)
    closePersonDetail() {
        document.getElementById('person-detail-modal')?.classList.add('hidden');
    },

    _monthAbbr(dateStr) {
        const m = parseInt((dateStr || '').slice(5, 7)) - 1;
        return ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'][m] || '';
    },

    // ─── Export ───────────────────────────────────────────────────────────────
    bindExportButtons() {
        document.getElementById('export-excel-btn')?.addEventListener('click',  () => this.exportExcel());
        document.getElementById('export-pdf-btn')?.addEventListener('click',    () => this.exportPDF());
        document.getElementById('export-backup-btn')?.addEventListener('click', () => this.exportFullBackup());
    },

    async exportExcel() {
        const btn = document.getElementById('export-excel-btn');
        btn.disabled = true; btn.textContent = 'Gerando...';
        try {
            const rng          = this._summaryRange();
            const transactions = await Storage.getTransactions(rng.filters);
            const summary      = await Storage.getSummary(rng.arg);

            // Sheet 1: transactions
            const rows = transactions.map(t => {
                const beh = Storage.getBehavior(t.type);
                return {
                    'Data':         t.date,
                    'Tipo':         this._resolveTypeName(t.type),
                    'Categoria':    t.category,
                    'Descrição':    t.description,
                    'Valor (R$)':   beh === 'soma' ? Number(t.value) : beh === 'subtrai' ? -Number(t.value) : Number(t.value),
                    'Inserido por': t.inserted_by_email || ''
                };
            });

            // Sheet 2: summary
            const sumRows = [
                { 'Resumo': 'Entradas', 'Valor (R$)': summary.income  },
                { 'Resumo': 'Saídas',   'Valor (R$)': summary.expense },
                { 'Resumo': 'Saldo',    'Valor (R$)': summary.balance }
            ];

            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows),    'Lançamentos');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sumRows), 'Resumo');
            XLSX.writeFile(wb, `lancamentos-${this._walletFileSlug()}-${rng.slug}.xlsx`);
            this.showToast('✅ Excel exportado!');
        } catch (e) {
            this.showToast('❌ Erro ao exportar: ' + e.message, true);
        } finally {
            btn.disabled = false; btn.textContent = '📊 Exportar Excel';
        }
    },

    async exportPDF() {
        const btn = document.getElementById('export-pdf-btn');
        btn.disabled = true; btn.textContent = 'Gerando...';
        try {
            const { jsPDF } = window.jspdf;
            const doc          = new jsPDF();
            const rng          = this._summaryRange();
            const transactions = await Storage.getTransactions(rng.filters);
            const summary      = await Storage.getSummary(rng.arg);
            const monthLabel   = rng.label;

            // Header
            doc.setFillColor(37, 99, 235);
            doc.rect(0, 0, 210, 30, 'F');
            doc.setTextColor(255, 255, 255);
            doc.setFontSize(18); doc.setFont('helvetica', 'bold');
            doc.text('Relatório Financeiro', 14, 13);
            doc.setFontSize(11); doc.setFont('helvetica', 'normal');
            doc.text(monthLabel, 14, 22);

            // Summary cards
            doc.setTextColor(0, 0, 0);
            doc.setFontSize(10);
            const cardY = 38;
            const cardData = [
                { label: 'Entradas', value: this.formatCurrency(summary.income),  color: [22, 163, 74]  },
                { label: 'Saídas',   value: this.formatCurrency(summary.expense), color: [220, 38, 38]  },
                { label: 'Saldo',    value: this.formatCurrency(summary.balance), color: [37, 99, 235]  }
            ];
            cardData.forEach((c, i) => {
                const x = 14 + i * 62;
                doc.setFillColor(...c.color);
                doc.roundedRect(x, cardY, 58, 18, 3, 3, 'F');
                doc.setTextColor(255, 255, 255);
                doc.setFontSize(8); doc.text(c.label, x + 4, cardY + 6);
                doc.setFontSize(10); doc.setFont('helvetica', 'bold');
                doc.text(c.value, x + 4, cardY + 14);
                doc.setFont('helvetica', 'normal');
            });

            // Transactions table
            doc.setTextColor(0, 0, 0);
            doc.setFontSize(11); doc.setFont('helvetica', 'bold');
            doc.text('Lançamentos', 14, cardY + 28);
            doc.setFont('helvetica', 'normal');

            doc.autoTable({
                startY: cardY + 32,
                head: [['Data', 'Tipo', 'Categoria', 'Descrição', 'Valor', 'Inserido por']],
                body: transactions.map(t => {
                    const beh  = Storage.getBehavior(t.type);
                    const sign = beh === 'soma' ? '+' : beh === 'subtrai' ? '-' : '±';
                    return [t.date, this._resolveTypeName(t.type), t.category, t.description, sign + this.formatCurrency(Number(t.value)), t.inserted_by_email || ''];
                }),
                styles:      { fontSize: 7, cellPadding: 2 },
                headStyles:  { fillColor: [37, 99, 235], textColor: 255, fontStyle: 'bold' },
                columnStyles: { 4: { halign: 'right' }, 5: { textColor: [100, 100, 100] } },
                alternateRowStyles: { fillColor: [248, 250, 252] }
            });

            doc.save(`lancamentos-${this._walletFileSlug()}-${rng.slug}.pdf`);
            this.showToast('✅ PDF exportado!');
        } catch (e) {
            this.showToast('❌ Erro ao exportar: ' + e.message, true);
        } finally {
            btn.disabled = false; btn.textContent = '📄 Exportar PDF';
        }
    },

    // ─── Full Backup Export ───────────────────────────────────────────────────
    async exportFullBackup() {
        const btn = document.getElementById('export-backup-btn');
        btn.disabled = true; btn.textContent = 'Gerando backup...';
        try {
            const financa = this.activeFinanca;
            const fname   = financa?.name || 'Pessoal';
            const today   = Utils.todayLocal();

            // 1. Todos os lançamentos (sem filtro de mês)
            const allTxns = await Storage.getTransactions({});
            const txRows  = allTxns.map(t => {
                const beh = Storage.getBehavior(t.type);
                return {
                    'Data':            t.date,
                    'Tipo':            this._resolveTypeName(t.type),
                    'Categoria':       t.category,
                    'Descrição':       t.description,
                    'Valor (R$)':      beh === 'soma' ? Number(t.value) : beh === 'subtrai' ? -Number(t.value) : Number(t.value),
                    'Inserido por':    t.inserted_by_email || '',
                    'ID Lembrete':     t.reminder_id || '',
                    'ID':              t.id,
                    'Criado em':       t.created_at || ''
                };
            });

            // 2. Resumo mensal
            const months = [...new Set(allTxns.map(t => t.date?.slice(0, 7)).filter(Boolean))].sort();
            const monthSummaries = await Promise.all(months.map(async m => {
                const s = await Storage.getSummary(m);
                return {
                    'Mês':         m,
                    'Entradas (R$)': s.income,
                    'Saídas (R$)':   s.expense,
                    'Saldo (R$)':    s.balance
                };
            }));

            // 3. Categorias
            const catRows = this.categories.map(c => ({
                'Nome':       c.name,
                'Emoji':      c.emoji,
                'Tipo':       c.type,
                'Palavras-chave': (c.keywords || []).join(', ')
            }));

            // 4. Lembretes
            const remRows = this.reminders.map(r => ({
                'Nome':       r.name,
                'Emoji':      r.emoji,
                'Dia':        r.day,
                'Valor (R$)': r.amount || 0,
                'Categoria':  r.category || '',
                'Tipo':       this._resolveTypeName(r.type),
                'Ativo':      r.active !== false ? 'Sim' : 'Não'
            }));

            // 5. Info do perfil
            const infoRows = [
                { 'Campo': 'Nome',           'Valor': financa?.name  || 'Pessoal' },
                { 'Campo': 'Tipo',           'Valor': financa?.type  || 'individual' },
                { 'Campo': 'Emoji',          'Valor': financa?.emoji || '💰' },
                { 'Campo': 'Data do backup', 'Valor': today },
                { 'Campo': 'Total lançamentos', 'Valor': allTxns.length },
                { 'Campo': 'Total categorias',  'Valor': this.categories.length },
                { 'Campo': 'Total lembretes',   'Valor': this.reminders.length }
            ];

            // Monta o workbook com todas as abas
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(txRows.length        ? txRows        : [{ '': 'Sem dados' }]), 'Lançamentos');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(monthSummaries.length ? monthSummaries : [{ '': 'Sem dados' }]), 'Resumo Mensal');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(catRows.length        ? catRows        : [{ '': 'Sem dados' }]), 'Categorias');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(remRows.length        ? remRows        : [{ '': 'Sem dados' }]), 'Lembretes');
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(infoRows),                                                       'Info');

            XLSX.writeFile(wb, `backup-${this._walletFileSlug()}-${today}.xlsx`);
            this.showToast(`✅ Backup exportado — ${allTxns.length} lançamentos`);
        } catch (e) {
            this.showToast('❌ Erro ao gerar backup: ' + e.message, true);
        } finally {
            btn.disabled = false; btn.textContent = '📦 Backup completo';
        }
    },

    // ─── Import Excel ─────────────────────────────────────────────────────────
    _importRawRows: [],
    _importColumns: [],

    bindImportUI() {
        document.getElementById('import-excel-btn')?.addEventListener('click', () => this.openImportModal());
        document.getElementById('download-template-btn')?.addEventListener('click', () => this.downloadImportTemplate());

        const modal = document.getElementById('import-modal');
        document.getElementById('import-modal-close')?.addEventListener('click', () => this.closeImportModal());
        modal?.addEventListener('click', e => { if (e.target === modal) this.closeImportModal(); });

        const dropzone = document.getElementById('import-dropzone');
        const fileInput = document.getElementById('import-file');
        dropzone?.addEventListener('click', () => fileInput.click());
        dropzone?.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('border-emerald-500', 'bg-emerald-50'); });
        dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('border-emerald-500', 'bg-emerald-50'));
        dropzone?.addEventListener('drop', e => {
            e.preventDefault();
            dropzone.classList.remove('border-emerald-500', 'bg-emerald-50');
            if (e.dataTransfer.files[0]) this.handleImportFile(e.dataTransfer.files[0]);
        });
        fileInput?.addEventListener('change', e => { if (e.target.files[0]) this.handleImportFile(e.target.files[0]); });

        document.getElementById('import-download-template')?.addEventListener('click', () => this.downloadImportTemplate());
        document.getElementById('import-back')?.addEventListener('click', () => this.importShowStep(1));
        document.getElementById('import-confirm')?.addEventListener('click', () => this.confirmImport());

        // Botão trocar perfil no import
        document.getElementById('import-change-financa-btn')?.addEventListener('click', () => {
            this.openFinancaSelectModal(selectedId => {
                this._importFinancaId = selectedId;
                const f = selectedId ? this.financas.find(x => x.id === selectedId) : null;
                document.getElementById('import-financa-emoji').textContent = f?.emoji || this.activeFinanca?.emoji || '💰';
                document.getElementById('import-financa-name').textContent  = f?.name  || this.activeFinanca?.name  || 'Pessoal';
                document.getElementById('import-financa-type').textContent  = this.walletTypeText(f || this.activeFinanca);
            });
        });
    },

    openImportModal() {
        document.getElementById('import-modal').classList.remove('hidden');
        this._importFinancaId = null; // reseta ao abrir
        this.importShowStep(1);
    },

    closeImportModal() {
        document.getElementById('import-modal').classList.add('hidden');
        document.getElementById('import-file').value = '';
    },

    importShowStep(step) {
        document.getElementById('import-step-upload').classList.toggle('hidden',  step !== 1);
        document.getElementById('import-step-preview').classList.toggle('hidden', step !== 2);
        if (step === 2) this._renderImportFinancaBanner();
    },

    _renderImportFinancaBanner() {
        const f = this.activeFinanca;
        if (!f) return;
        const emojiEl = document.getElementById('import-financa-emoji');
        const nameEl  = document.getElementById('import-financa-name');
        const typeEl  = document.getElementById('import-financa-type');
        if (emojiEl) emojiEl.textContent = f.emoji || '💰';
        if (nameEl)  nameEl.textContent  = f.name  || 'Pessoal';
        if (typeEl)  typeEl.textContent  = this.walletTypeText(f);
    },

    async handleImportFile(file) {
        try {
            const buf  = await file.arrayBuffer();
            const wb   = XLSX.read(buf, { type: 'array', cellDates: true });
            const ws   = wb.Sheets[wb.SheetNames[0]];
            const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

            if (rows.length < 2) { this.showToast('❌ Planilha vazia ou sem dados', true); return; }

            const headers = rows[0].map(h => String(h).trim());
            const isExample = r => r.some(c => typeof c === 'string' && c.trim().toLowerCase().startsWith(this._IMPORT_EXAMPLE_MARK));
            this._importRawRows = rows.slice(1).filter(r => r.some(c => c !== '') && !isExample(r));   // ignora as linhas de exemplo do modelo
            this._importColumns = headers;

            this.renderImportMapping(headers);
            this.importShowStep(2);
        } catch (e) {
            this.showToast('❌ Erro ao ler arquivo: ' + e.message, true);
        }
    },

    _importFieldLabels: { date: 'Data', type: 'Tipo', category: 'Categoria', description: 'Descrição', value: 'Valor', inserter: 'Inserido por' },
    _importAutoDetect: {
        date:        ['data','date','dt','competencia','vencimento','lancamento'],
        type:        ['tipo','type','natureza','operacao','operação','movimentação','movimentacao'],
        category:    ['categoria','category','grupo','classificacao','classificação'],
        description: ['descrição','descricao','description','historico','histórico','memo','referencia','referência','obs','observacao','observação'],
        value:       ['valor','value','quantia','montante','amount','vlr','total','r$'],
        inserter:    ['inserido por','inseridor','inserido','responsavel','responsável','usuario','usuário','user','email','por']
    },

    renderImportMapping(headers) {
        const norm = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const optHtml = ['(ignorar)', ...headers].map(h => `<option value="${h}">${h}</option>`).join('');

        const mapEl = document.getElementById('import-column-map');
        mapEl.innerHTML = Object.entries(this._importFieldLabels).map(([field, label]) => {
            // Auto-detect best match
            const keywords = this._importAutoDetect[field];
            const match    = headers.find(h => keywords.some(k => norm(h).includes(k))) || '(ignorar)';
            return `
            <div class="flex items-center gap-2">
                <span class="text-xs text-gray-600 w-24 flex-shrink-0">${label}</span>
                <select id="import-map-${field}" class="flex-1 border border-gray-200 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:border-emerald-500">
                    ${optHtml}
                </select>
            </div>`;
        }).join('');

        // Set auto-detected values
        Object.keys(this._importFieldLabels).forEach(field => {
            const keywords = this._importAutoDetect[field];
            const match    = headers.find(h => keywords.some(k => norm(h).includes(k)));
            if (match) document.getElementById(`import-map-${field}`).value = match;
        });

        // Re-render preview when mapping changes
        Object.keys(this._importFieldLabels).forEach(field => {
            document.getElementById(`import-map-${field}`)?.addEventListener('change', () => this.renderImportPreview());
        });

        this.renderImportPreview();
    },

    _parseImportValue(raw) {
        if (typeof raw === 'number') return raw;
        if (!raw) return 0;
        const n = Utils.parseMoneyBR(raw);   // regra única pt-BR (js/utils.js); ambíguo/ inválido → 0
        return Number.isFinite(n) ? n : 0;
    },

    _parseImportDate(raw) {
        const today = Utils.todayLocal();
        const clamp = (y, m, d) => {
            const last = new Date(Number(y), Number(m), 0).getDate(); // último dia do mês
            const dd   = Math.min(Math.max(1, Number(d)), last);
            return `${y}-${String(m).padStart(2,'0')}-${String(dd).padStart(2,'0')}`;
        };
        if (!raw) return today;
        if (raw instanceof Date) {
            if (isNaN(raw)) return today;
            return clamp(raw.getFullYear(), raw.getMonth() + 1, raw.getDate());
        }
        // Excel serial number (SheetJS with cellDates:false fallback)
        if (typeof raw === 'number') {
            const d = new Date(Math.round((raw - 25569) * 86400000));
            if (!isNaN(d)) return clamp(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
            return today;
        }
        const s = String(raw).trim();
        // DD/MM/AAAA ou DD-MM-AAAA ou DD.MM.AAAA
        const dmy = s.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
        if (dmy) {
            const y = dmy[3].length === 2 ? '20' + dmy[3] : dmy[3];
            return clamp(y, dmy[2], dmy[1]);
        }
        // AAAA-MM-DD ou AAAA/MM/DD
        const ymd = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
        if (ymd) return clamp(ymd[1], ymd[2], ymd[3]);
        // Tenta Date nativo como último recurso
        const d = new Date(s);
        if (!isNaN(d)) return clamp(d.getFullYear(), d.getMonth() + 1, d.getDate());
        return today;
    },

    _parseImportType(raw, value) {
        if (raw) {
            const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            const v = norm(raw);
            // 1. Tipos customizados (verificados primeiro para não confundir com fixos)
            for (const ct of Storage.getCustomTypes()) {
                const ctv = norm(ct.name);
                if (ctv.length >= 2 && (v === ctv || v.includes(ctv) || ctv.includes(v))) return ct.id;
            }
            // 2. Tipos fixos
            if (['entrada','credito','credit','receita','income'].some(k => v.includes(k))) return 'entrada';
            if (['saida','debito','debit','despesa','expense','gasto'].some(k => v.includes(k))) return 'saida';
        }
        return 'saida'; // fallback seguro — não adivinha pelo sinal do valor
    },

    _getMapping() {
        const get = f => document.getElementById(`import-map-${f}`)?.value || '(ignorar)';
        return { date: get('date'), type: get('type'), category: get('category'), description: get('description'), value: get('value'), inserter: get('inserter') };
    },

    _rowToTransaction(row, map) {
        const col = name => name === '(ignorar)' ? '' : row[this._importColumns.indexOf(name)] ?? '';
        const rawVal  = this._parseImportValue(col(map.value));
        const absVal  = Math.abs(rawVal);
        const rawType = String(col(map.type) || '').trim();
        const type    = this._parseImportType(rawType, rawVal);
        const inserter = String(col(map.inserter) || '').trim();
        return {
            date:        this._parseImportDate(col(map.date)),
            type,
            _rawType:    rawType,
            category:    String(col(map.category) || 'Outros').trim().slice(0, 40) || 'Outros',
            description: String(col(map.description) || '').trim().slice(0, 300) || 'Importado',
            value:       absVal || 0,
            ...(inserter ? { inserted_by_email: inserter } : {})
        };
    },

    // Chave de comparação de categorias: sem acento, sem maiúsculas e com espaços normalizados.
    _catKey(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim(); },

    // Unifica os nomes de categoria da importação: usa o nome EXATO da categoria já existente
    // ("alimentacao" → "Alimentação") e, entre as novas, a primeira grafia vista. Evita duplicatas.
    // Retorna a lista (sem repetição) das categorias que serão CRIADAS.
    _canonImportCategories(txns) {
        const canon = new Map();
        for (const c of (this.categories || [])) if (c?.name) canon.set(this._catKey(c.name), { name: c.name, isNew: false });
        for (const t of txns) {
            const key = this._catKey(t.category);
            if (!key || key === 'outros') { t.category = 'Outros'; continue; }
            if (!canon.has(key)) canon.set(key, { name: String(t.category).replace(/\s+/g, ' ').trim(), isNew: true });
            t.category = canon.get(key).name;
        }
        return [...new Set(txns.map(t => t.category))].filter(n => canon.get(this._catKey(n))?.isNew);
    },

    renderImportPreview() {
        const map   = this._getMapping();
        const txns  = this._importRawRows.map(r => this._rowToTransaction(r, map)).filter(t => t.value > 0);
        const newCatNames = this._canonImportCategories(txns);
        const shown = txns.slice(0, 6);

        document.getElementById('import-count').textContent = `${txns.length} lançamento${txns.length !== 1 ? 's' : ''} encontrado${txns.length !== 1 ? 's' : ''}`;
        const email = Auth?.user?.email ?? 'usuário atual';
        document.getElementById('import-inserter-email').textContent = email;

        const tbody = document.getElementById('import-preview-body');
        const fallbackEmail = Auth?.user?.email || '';
        tbody.innerHTML = shown.map((t, i) => {
            const inserter = t.inserted_by_email || fallbackEmail;
            const inserterDisplay = inserter ? (inserter.split('@')[0] || inserter) : '—';
            const beh    = Storage.getBehavior(t.type);
            const tColor = beh === 'soma' ? 'text-green-600' : beh === 'subtrai' ? 'text-red-600' : 'text-gray-500';
            const tArrow = beh === 'soma' ? '↓' : beh === 'subtrai' ? '↑' : '±';
            const tName  = (() => {
                // Se é um tipo customizado já cadastrado, mostra o nome resolvido
                if (t.type !== 'saida' && t.type !== 'entrada') return this._resolveTypeName(t.type);
                // Se tem rawType e NÃO é palavra-chave de saída/entrada padrão, mostra o nome bruto
                if (t._rawType) {
                    const n = t._rawType.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
                    const isStdSaida   = ['saida','debito','debit','despesa','expense','gasto'].some(k => n.includes(k));
                    const isStdEntrada = ['entrada','credito','credit','receita','income'].some(k => n.includes(k));
                    if (!isStdSaida && !isStdEntrada) return t._rawType; // ex: "Nubank", "Cartão"
                }
                return this._resolveTypeName(t.type);
            })();
            return `<tr class="${i % 2 === 0 ? '' : 'bg-gray-50'}">
                <td class="px-2 py-1.5 text-gray-700">${t.date}</td>
                <td class="px-2 py-1.5 ${tColor}">${tArrow} ${tName}</td>
                <td class="px-2 py-1.5 text-gray-700">${Utils.esc(t.category)}</td>
                <td class="px-2 py-1.5 text-gray-500 max-w-[80px] truncate">${Utils.esc(t.description)}</td>
                <td class="px-2 py-1.5 text-right font-medium ${tColor}">${this.formatCurrency(t.value)}</td>
                <td class="px-2 py-1.5 text-gray-400 text-xs truncate max-w-[80px]">${inserterDisplay}</td>
            </tr>`;
        }).join('');

        const more = txns.length - shown.length;
        document.getElementById('import-more').textContent = more > 0 ? `+ ${more} lançamento${more > 1 ? 's' : ''} não exibido${more > 1 ? 's' : ''}` : '';

        // Store for confirm
        this._importParsed = txns;

        // Aviso de categorias novas que serão criadas automaticamente
        const newCatsWrap = document.getElementById('import-new-cats');
        if (newCatsWrap) {
            newCatsWrap.classList.toggle('hidden', !newCatNames.length);
            document.getElementById('import-new-cats-list').textContent = newCatNames.join(', ');
        }

        // Aviso de tipos novos que serão criados automaticamente
        const newTypesWrap = document.getElementById('import-new-types');
        if (newTypesWrap) {
            const normStr = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
            const knownTypeNorms = new Set([
                ...Storage.getCustomTypes().map(t => normStr(t.name)),
                'entrada', 'saida'
            ]);
            const newTypeNames = [...new Set(
                txns.map(t => t._rawType).filter(raw => {
                    if (!raw) return false;
                    const n = normStr(raw);
                    if (['entrada','credito','receita','income'].some(k => n.includes(k))) return false;
                    if (['saida','debito','despesa','expense','gasto'].some(k => n.includes(k))) return false;
                    return !knownTypeNorms.has(n);
                })
            )];
            if (newTypeNames.length) {
                newTypesWrap.classList.remove('hidden');
                document.getElementById('import-new-types-list').textContent = newTypeNames.join(', ');
            } else {
                newTypesWrap.classList.add('hidden');
            }
        }

        // Aviso de emails novos (só em finanças compartilhadas)
        const newEmailsWrap = document.getElementById('import-new-emails');
        if (newEmailsWrap) {
            const isShared = this.activeFinanca?.type === 'compartilhada' && Storage.isCloud;
            const myEmail  = (Auth?.user?.email || '').toLowerCase();
            const uniqueEmails = [...new Set(txns.map(t => t.inserted_by_email).filter(Boolean))]
                .map(e => e.toLowerCase().trim())
                .filter(e => e && e !== myEmail);

            if (isShared && uniqueEmails.length) {
                newEmailsWrap.classList.remove('hidden');
                document.getElementById('import-new-emails-list').textContent = uniqueEmails.join(', ');
            } else {
                newEmailsWrap.classList.add('hidden');
            }
        }
    },

    async confirmImport() {
        const parsedAll = this._importParsed;
        if (!parsedAll?.length) { this.showToast('Nenhum lançamento válido encontrado', true); return; }

        const f    = this.activeFinanca;
        const nome = f ? `${f.emoji || '💰'} ${f.name}` : 'Pessoal';
        const tipo = f?.type === 'compartilhada' ? ' (Compartilhada)' : ' (Individual)';

        // Ignora o que já existe na carteira de destino (evita duplicar ao restaurar um backup)
        let split = { fresh: parsedAll, dup: [] };
        try {
            const prev = Storage.activeFinancaId;
            if (this._importFinancaId !== null && this._importFinancaId !== undefined) Storage.activeFinancaId = this._importFinancaId;
            let existing = [];
            try { existing = await Storage.getTransactions({}); } finally { Storage.activeFinancaId = prev; }
            split = Restore.split(parsedAll, existing);
        } catch (_) { /* sem como comparar: importa tudo, como antes */ }
        if (!split.fresh.length) { this.showToast(`♻️ Os ${parsedAll.length} lançamentos já existem nessa carteira. Nada a importar.`); return; }
        const txns = split.fresh;
        if (!confirm(Restore.message(parsedAll.length, split, nome + tipo))) return;

        const btn = document.getElementById('import-confirm');
        btn.disabled = true; btn.textContent = 'Preparando...';
        try {
            // Auto-criar categorias que não existem ainda
            const existingKeys = new Set(this.categories.map(c => this._catKey(c.name)));
            const newNames = [...new Set(txns.map(t => t.category))]
                .filter(name => name && name !== 'Outros' && !existingKeys.has(this._catKey(name)));

            if (newNames.length) {
                btn.textContent = `Criando ${newNames.length} categoria${newNames.length > 1 ? 's' : ''}...`;
                const emojis = ['🏷️','📌','💡','🔖','📎','🗂️','📁','🏦','💳','🛒'];
                for (let i = 0; i < newNames.length; i++) {
                    try {
                        const cat = await Storage.createCategory(newNames[i], emojis[i % emojis.length], [], 'both');
                        this.categories.push(cat);
                    } catch (_) { /* ignora se já existir por race condition */ }
                }
                this.categories = this._sortCategories(this.categories);
                NLP.setCategoryMap(this.categories);
                this.renderCategorySelect();
                this.renderQuickButtons();
            }

            // Auto-criar tipos customizados não reconhecidos
            const normStr = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
            const fixedIds = new Set(['entrada', 'saida']);
            const knownTypeNorms = new Set([
                ...Storage.getCustomTypes().map(t => normStr(t.name)),
                ...Storage.getCustomTypes().map(t => t.id)
            ]);
            const unknownTypeNames = [...new Set(
                txns.map(t => t._rawType).filter(raw => {
                    if (!raw) return false;
                    const n = normStr(raw);
                    if (fixedIds.has(n)) return false;
                    if (['entrada','credito','receita','income'].some(k => n.includes(k))) return false;
                    if (['saida','debito','despesa','expense','gasto'].some(k => n.includes(k))) return false;
                    return !knownTypeNorms.has(n);
                })
            )];
            if (unknownTypeNames.length) {
                btn.textContent = `Criando ${unknownTypeNames.length} tipo${unknownTypeNames.length > 1 ? 's' : ''}...`;
                const typeEmojis = ['🏷️','💳','📋','🔖','📌','💡','🗂️','📁'];
                const typeColors = ['gray','purple','teal','orange','indigo','pink','yellow'];
                for (let i = 0; i < unknownTypeNames.length; i++) {
                    const name = unknownTypeNames[i];
                    try {
                        const ct = await Storage.createTransactionType(name, 'subtrai', typeEmojis[i % typeEmojis.length], typeColors[i % typeColors.length]);
                        // Remapeia transações para usar o novo ID
                        const nName = normStr(name);
                        for (const t of txns) {
                            if (t._rawType && normStr(t._rawType) === nName) t.type = ct.id;
                        }
                    } catch (_) {}
                }
                this.transactionTypes = await Storage.getTransactionTypes();
            }

            // Auto-convidar emails não cadastrados (só em finanças compartilhadas)
            let inviteCount = 0;
            if (Storage.isCloud && this.activeFinanca?.type === 'compartilhada' && this.activeFinanca?.id) {
                const myEmail = (Auth?.user?.email || '').toLowerCase();
                const emailsInImport = [...new Set(txns.map(t => t.inserted_by_email).filter(Boolean))]
                    .map(e => e.toLowerCase().trim())
                    .filter(e => e && e !== myEmail);

                if (emailsInImport.length) {
                    btn.textContent = 'Verificando membros...';
                    let knownEmails = new Set([myEmail]);
                    try {
                        const [members, invites] = await Promise.all([
                            Storage.getMembers(this.activeFinanca.id),
                            Storage.getPendingInvites(this.activeFinanca.id)
                        ]);
                        members.forEach(m => m.email && knownEmails.add(m.email.toLowerCase()));
                        invites.forEach(i => i.email && knownEmails.add(i.email.toLowerCase()));
                    } catch (_) {}

                    const toInvite = emailsInImport.filter(e => !knownEmails.has(e));
                    if (toInvite.length) {
                        btn.textContent = `Convidando ${toInvite.length} usuário${toInvite.length > 1 ? 's' : ''}...`;
                        for (const email of toInvite) {
                            try {
                                await Storage.inviteMember(this.activeFinanca.id, email, 'membro');
                                inviteCount++;
                            } catch (_) {}
                        }
                    }
                }
            }

            btn.textContent = `Importando ${txns.length}...`;
            // Se o usuário trocou o perfil no import, sobrescreve temporariamente
            const prevFinancaId = Storage.activeFinancaId;
            if (this._importFinancaId !== null && this._importFinancaId !== undefined) {
                Storage.activeFinancaId = this._importFinancaId;
            }
            await Storage.bulkAddTransactions(txns);
            Storage.activeFinancaId = prevFinancaId; // restaura
            this.closeImportModal();
            await this.renderCurrentTab();
            const catMsg     = newNames.length  ? ` · ${newNames.length} categoria${newNames.length > 1 ? 's' : ''} criada${newNames.length > 1 ? 's' : ''}` : '';
            const inviteMsg  = inviteCount       ? ` · ${inviteCount} convite${inviteCount > 1 ? 's' : ''} enviado${inviteCount > 1 ? 's' : ''}` : '';
            this.showToast(`✅ ${txns.length} lançamento${txns.length > 1 ? 's' : ''} importado${txns.length > 1 ? 's' : ''}${catMsg}${inviteMsg}!`);
        } catch (e) {
            this.showToast('❌ Erro ao importar: ' + e.message, true);
        } finally {
            btn.disabled = false; btn.textContent = 'Importar';
        }
    },

    // Linhas de exemplo do modelo começam com este texto e são ignoradas ao importar.
    _IMPORT_EXAMPLE_MARK: '(exemplo)',

    // Baixa a planilha-modelo: aba "Lançamentos" (para preencher), "Instruções" e "Listas" (tipos e categorias válidos).
    downloadImportTemplate() {
        if (typeof XLSX === 'undefined') { this.showToast('❌ Não foi possível gerar a planilha agora (sem conexão com a biblioteca de Excel).', true); return; }
        const mark    = this._IMPORT_EXAMPLE_MARK;
        const wb      = XLSX.utils.book_new();
        const customs = Storage.getCustomTypes();
        const cats    = (this.categories || []).map(c => c.name).filter(Boolean);
        const catEx   = i => cats[i] || ['Alimentação', 'Salário', 'Transporte', 'Moradia'][i] || 'Outros';
        const d = (dd, mm, yy) => new Date(Date.UTC(yy, mm - 1, dd, 12));
        const hoje = new Date();
        const y = hoje.getFullYear(), m = hoje.getMonth() + 1;

        // 1) Lançamentos
        const rows = [
            ['Data', 'Tipo', 'Categoria', 'Descrição', 'Valor', 'Inserido por'],
            [d(5, m, y),  'saída',   catEx(0), `${mark} Mercado da semana`,  150.00, ''],
            [d(10, m, y), 'entrada', catEx(1), `${mark} Salário`,           3000.00, ''],
            [d(12, m, y), 'saída',   catEx(2), `${mark} Uber`,                25.50, ''],
        ];
        const ws = XLSX.utils.aoa_to_sheet(rows, { cellDates: true });
        [2, 3, 4].forEach(r => { if (ws['A' + r]) ws['A' + r].z = 'dd/mm/yyyy'; if (ws['E' + r]) ws['E' + r].z = '#,##0.00'; });
        ws['!cols'] = [{ wch: 14 }, { wch: 14 }, { wch: 18 }, { wch: 34 }, { wch: 14 }, { wch: 26 }];
        XLSX.utils.book_append_sheet(wb, ws, 'Lançamentos');

        // 2) Instruções
        const info = [
            ['Como preencher a planilha (aba "Lançamentos")'],
            [''],
            ['• Apague as 3 linhas de exemplo (as que começam com "' + mark + '") e escreva os seus lançamentos, um por linha, a partir da linha 2.'],
            ['• Data: DD/MM/AAAA (ex.: 05/10/2026). Se o Excel converter para data, tudo bem.'],
            ['• Tipo: "entrada" (receita) ou "saída" (gasto)' + (customs.length ? ', ou um destes tipos seus: ' + customs.map(t => t.name).join(', ') : '') + '.'],
            ['• Categoria: use um nome da aba "Listas". Se escrever uma categoria nova, ela é criada na importação.'],
            ['• Descrição: texto livre (ex.: Mercado, Aluguel).'],
            ['• Valor: número positivo, com vírgula ou ponto (ex.: 150,00). Valor negativo vira saída automaticamente.'],
            ['• Inserido por: opcional. Em carteira compartilhada, pode ser o e-mail de quem fez o gasto.'],
            [''],
            ['• Não mude os nomes das colunas da linha 1 e deixe "Lançamentos" como a primeira aba.'],
            ['• Depois: no app, vá em Resumo → Importar planilha, escolha este arquivo e confira a prévia antes de confirmar.'],
        ];
        const wsI = XLSX.utils.aoa_to_sheet(info);
        wsI['!cols'] = [{ wch: 120 }];
        XLSX.utils.book_append_sheet(wb, wsI, 'Instruções');

        // 3) Listas (tipos e categorias válidos)
        const tipos = ['entrada', 'saída', ...customs.map(t => t.name)];
        const n = Math.max(tipos.length, cats.length);
        const listas = [['Tipos válidos', 'Categorias da carteira ativa']];
        for (let i = 0; i < n; i++) listas.push([tipos[i] || '', cats[i] || '']);
        const wsL = XLSX.utils.aoa_to_sheet(listas);
        wsL['!cols'] = [{ wch: 22 }, { wch: 30 }];
        XLSX.utils.book_append_sheet(wb, wsL, 'Listas');

        XLSX.writeFile(wb, 'modelo-importacao-minhas-carteiras.xlsx');
        this.showToast('✅ Modelo baixado! Preencha a aba "Lançamentos" e importe.');
    },

    // ─── Notificação persistente "Novo Lançamento" ────────────────────────────
    async _setupQuickAddNotification() {
        if (!('serviceWorker' in navigator) || !('Notification' in window)) return;

        // Pede permissão se ainda não concedida
        let perm = Notification.permission;
        if (perm === 'default') perm = await Notification.requestPermission();
        if (perm !== 'granted') return;

        // Com permissão concedida, (re)agenda os gatilhos de horário dos lembretes
        this.scheduleReminderTriggers();

        // Mostra agora e re-mostra toda vez que o app voltar ao foco
        await this._showQuickAddNotification();

        document.addEventListener('visibilitychange', async () => {
            if (document.visibilityState !== 'visible') return;
            // Verifica se a notificação ainda existe; se não, recria
            try {
                const reg   = await navigator.serviceWorker.ready;
                const notifs = await reg.getNotifications({ tag: 'quick-add' });
                if (!notifs.length) await this._showQuickAddNotification();
            } catch (_) {}
        });

        window.addEventListener('focus', async () => {
            try {
                const reg   = await navigator.serviceWorker.ready;
                const notifs = await reg.getNotifications({ tag: 'quick-add' });
                if (!notifs.length) await this._showQuickAddNotification();
            } catch (_) {}
        });
    },

    async _showQuickAddNotification() {
        try {
            const reg = await navigator.serviceWorker.ready;
            await reg.showNotification('💰 Minhas Carteiras', {
                body:               'Toque para adicionar um novo lançamento',
                icon:               'icons/icon-192.png',
                badge:              'icons/badge-96.png',
                tag:                'quick-add',
                renotify:           false,
                silent:             true,
                requireInteraction: false,
                data:               { action: 'new-transaction' },
                actions:            [{ action: 'new-transaction', title: '➕ Novo Lançamento' }],
            });
        } catch (_) {}
    },

    // ─── Escuta mensagens do Service Worker ───────────────────────────────────
    _bindSwMessages() {
        if (!('serviceWorker' in navigator)) return;
        navigator.serviceWorker.addEventListener('message', event => {
            const action = event.data?.action;
            if (action === 'new-transaction') {
                // Pequeno delay para a janela estar em foco
                setTimeout(() => {
                    if (document.getElementById('modal-overlay')?.classList.contains('hidden')) {
                        this.openModal();
                    }
                }, 200);
            } else if (action === 'open-reminders') {
                setTimeout(() => this.openRemindersModal(), 200);
            }
        });
    },

    // ─── Handler de URL action ────────────────────────────────────────────────
    _handleUrlAction() {
        const params = new URLSearchParams(window.location.search);
        const action = params.get('action');
        if (action === 'new-transaction') {
            // Limpa o parâmetro da URL sem recarregar
            const clean = window.location.pathname;
            window.history.replaceState({}, '', clean);
            // Aguarda a UI estar pronta e abre o modal
            setTimeout(() => this.openModal(), 400);
        } else if (action === 'open-reminders') {
            const clean = window.location.pathname;
            window.history.replaceState({}, '', clean);
            setTimeout(() => this.openRemindersModal(), 400);
        }
    },

    // ─── Atalho volume-down × 3 → novo lançamento ────────────────────────────
    bindVolumeShortcut() {
        let count = 0;
        let timer = null;

        const showHint = (remaining) => {
            let el = document.getElementById('volume-shortcut-hint');
            if (!el) {
                el = document.createElement('div');
                el.id = 'volume-shortcut-hint';
                el.style.cssText = [
                    'position:fixed','bottom:90px','left:50%',
                    'transform:translateX(-50%)',
                    'background:rgba(0,0,0,0.75)','color:#fff',
                    'font-size:13px','font-weight:600',
                    'padding:8px 18px','border-radius:999px',
                    'z-index:9999','pointer-events:none',
                    'transition:opacity .3s',
                ].join(';');
                document.body.appendChild(el);
            }
            el.textContent = remaining > 0
                ? `🔉 +${remaining} para novo lançamento`
                : '✅ Abrindo lançamento...';
            el.style.opacity = '1';
            clearTimeout(el._hide);
            el._hide = setTimeout(() => { el.style.opacity = '0'; }, 1200);
        };

        document.addEventListener('keydown', (e) => {
            if (e.key !== 'AudioVolumeDown' && e.key !== 'VolumeDown') return;

            count++;
            clearTimeout(timer);

            if (count === 3) {
                count = 0;
                showHint(0);
                setTimeout(() => {
                    if (!document.getElementById('modal-overlay')?.classList.contains('hidden')) return;
                    this.openModal();
                }, 300);
                return;
            }

            showHint(3 - count);

            // Reset se o usuário demorar mais de 1,5s entre pressões
            timer = setTimeout(() => { count = 0; }, 1500);
        });
    },

    // Virada de mês com o app aberto: quem estava vendo o "mês atual" passa a ver o novo mês
    // (antes o app ficava no mês antigo e escondia os lembretes, que só aparecem do mês atual em diante).
    _watchMonthRollover() {
        this._realMonth = Utils.monthKeyLocal();
        const check = async () => {
            const now = Utils.monthKeyLocal();
            if (now === this._realMonth) return;
            const followed = this.currentMonth === this._realMonth;
            this._realMonth = now;
            if (!followed) return;
            this.currentMonth = now;
            try {
                this.refreshMonthDisplay();
                await this.loadReminders();
                await this.renderCurrentTab();
            } catch (_) {}
        };
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
        window.addEventListener('focus', check);
        setInterval(check, 60000);
    },

    // ─── Month navigation ─────────────────────────────────────────────────────
    bindMonthNav() {
        document.querySelectorAll('[data-month-prev]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const [y, m] = this.currentMonth.split('-').map(Number);
                const d = new Date(y, m - 2, 1);
                this.currentMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
                this.refreshMonthDisplay();
                await this.renderCurrentTab();
            });
        });
        document.querySelectorAll('[data-month-next]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const [y, m] = this.currentMonth.split('-').map(Number);
                const d = new Date(y, m, 1);
                this.currentMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
                this.refreshMonthDisplay();
                await this.renderCurrentTab();
            });
        });
    },

    refreshMonthDisplay() {
        document.querySelectorAll('.month-display').forEach(el => {
            el.textContent = this.formatMonth(this.currentMonth);
        });
    },

    // ─── Resumo: período livre (qualquer intervalo de datas) ───────────────────
    // Por padrão o Resumo mostra um mês; em "Período" o usuário escolhe de/até (ou um
    // atalho: 7/30/90 dias, este ano). Só o Resumo usa isso; as outras abas seguem o mês.
    _SUMMARY_PERIOD_KEY: 'summary_period',
    _SUMMARY_PERIOD_MAX_DAYS: 366 * 5,

    _localYmd(d) {
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    },
    _addDays(ymd, n) {
        const [y, m, d] = ymd.split('-').map(Number);
        return this._localYmd(new Date(y, m - 1, d + n));
    },
    // Dias do intervalo, contando os dois extremos
    _periodDays(per) {
        const a = per.from.split('-').map(Number), b = per.to.split('-').map(Number);
        return Math.round((new Date(b[0], b[1] - 1, b[2]) - new Date(a[0], a[1] - 1, a[2])) / 86400000) + 1;
    },
    // Atalhos são recalculados a cada uso ("30 dias" sempre termina hoje)
    _resolvePeriod(p) {
        if (!p) return null;
        const today = this._localYmd(new Date());
        if (p.preset === 'year') return { from: today.slice(0, 4) + '-01-01', to: today };
        if (/^\d+$/.test(String(p.preset || ''))) return { from: this._addDays(today, -(Number(p.preset) - 1)), to: today };
        return { from: p.from, to: p.to };
    },
    _validatePeriod(per) {
        if (!per || !per.from || !per.to) return 'Informe a data inicial e a final.';
        if (per.from > per.to) return 'A data inicial não pode ser depois da final.';
        if (this._periodDays(per) > this._SUMMARY_PERIOD_MAX_DAYS) return 'O período pode ter no máximo 5 anos.';
        return '';
    },
    // Período imediatamente anterior, com a mesma duração (para o comparativo)
    _prevPeriod(per) {
        const n = this._periodDays(per);
        const to = this._addDays(per.from, -1);
        return { from: this._addDays(to, -(n - 1)), to };
    },
    // O que o Resumo está mostrando agora: o mês selecionado ou o período livre.
    // filters → para Storage.getTransactions; arg → para Storage.getSummary/getCategoryTotals.
    _summaryRange() {
        const per = this.summaryPeriod ? this._resolvePeriod(this.summaryPeriod) : null;
        if (per && !this._validatePeriod(per)) {
            const days = this._periodDays(per);
            return {
                isPeriod: true, from: per.from, to: per.to, days,
                filters: { from: per.from, to: per.to }, arg: { from: per.from, to: per.to },
                label: `${this.formatDate(per.from)} a ${this.formatDate(per.to)}`,
                slug: `${per.from}_a_${per.to}`
            };
        }
        const [y, m] = this.currentMonth.split('-').map(Number);
        return {
            isPeriod: false, from: `${this.currentMonth}-01`, to: this._localYmd(new Date(y, m, 0)), days: new Date(y, m, 0).getDate(),
            filters: { month: this.currentMonth }, arg: this.currentMonth,
            label: this.formatMonth(this.currentMonth), slug: this.currentMonth
        };
    },

    _loadSummaryPeriod() {
        try {
            const v = JSON.parse(localStorage.getItem(this._SUMMARY_PERIOD_KEY) || 'null');
            if (v && (v.preset || (v.from && v.to))) this.summaryPeriod = v;
        } catch {}
    },
    // p = null volta ao mês; senão { preset } (atalho) ou { from, to } (datas escolhidas)
    setSummaryPeriod(p) {
        if (p) this._lastSummaryPeriod = p;
        this.summaryPeriod = p || null;
        try {
            if (p) localStorage.setItem(this._SUMMARY_PERIOD_KEY, JSON.stringify(p));
            else   localStorage.removeItem(this._SUMMARY_PERIOD_KEY);
        } catch {}
        this.syncSummaryPeriodUI();
        return this.renderSummary();
    },

    syncSummaryPeriodUI(error = '') {
        const isPeriod = !!this.summaryPeriod;
        const on  = 'flex-1 py-2 rounded-xl text-sm font-semibold bg-white text-emerald-700 shadow-sm transition-colors';
        const off = 'flex-1 py-2 rounded-xl text-sm font-semibold text-gray-500 transition-colors';
        const bm = document.getElementById('sum-mode-month'), bp = document.getElementById('sum-mode-period');
        if (bm) { bm.className = isPeriod ? off : on; bm.setAttribute('aria-selected', String(!isPeriod)); }
        if (bp) { bp.className = isPeriod ? on : off; bp.setAttribute('aria-selected', String(isPeriod)); }
        document.getElementById('sum-month-nav')?.classList.toggle('hidden', isPeriod);
        document.getElementById('sum-period-panel')?.classList.toggle('hidden', !isPeriod);
        if (!isPeriod) return;

        const per = this._resolvePeriod(this.summaryPeriod) || {};
        const fromEl = document.getElementById('sum-period-from'), toEl = document.getElementById('sum-period-to');
        // Com erro de validação NÃO sobrescreve os campos: o usuário está no meio da digitação
        // (ex.: avançou a data inicial e ainda vai ajustar a final)
        if (!error) {
            if (fromEl && per.from) fromEl.value = per.from;
            if (toEl && per.to)     toEl.value   = per.to;
        }
        document.querySelectorAll('[data-period-preset]').forEach(b => {
            const active = String(this.summaryPeriod.preset || '') === b.dataset.periodPreset;
            b.className = 'px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ' +
                (active ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50');
        });
        const hint = document.getElementById('sum-period-hint');
        if (hint) {
            const err = error || this._validatePeriod(per);
            hint.className = 'text-xs ' + (err ? 'text-red-600 font-medium' : 'text-gray-500');
            hint.textContent = err || `${this.formatDate(per.from)} a ${this.formatDate(per.to)} · ${this._periodDays(per)} ${this._periodDays(per) === 1 ? 'dia' : 'dias'}`;
        }
    },

    bindSummaryPeriod() {
        document.getElementById('sum-mode-month')?.addEventListener('click', () => this.setSummaryPeriod(null));
        document.getElementById('sum-mode-period')?.addEventListener('click', () => {
            if (!this.summaryPeriod) this.setSummaryPeriod(this._lastSummaryPeriod || { preset: '30' });
        });
        document.querySelectorAll('[data-period-preset]').forEach(b =>
            b.addEventListener('click', () => this.setSummaryPeriod({ preset: b.dataset.periodPreset })));
        // Datas escolhidas à mão: só aplica quando o intervalo é válido
        const onDates = () => {
            const from = document.getElementById('sum-period-from').value;
            const to   = document.getElementById('sum-period-to').value;
            const err = this._validatePeriod({ from, to });
            if (err) { this.syncSummaryPeriodUI(err); return; }
            this.setSummaryPeriod({ preset: null, from, to });
        };
        document.getElementById('sum-period-from')?.addEventListener('change', onDates);
        document.getElementById('sum-period-to')?.addEventListener('change', onDates);
        this.syncSummaryPeriodUI();
    },

    // Evolução por mês dentro do período (só os dias do período contam em cada mês)
    _periodTrend(txns, per) {
        let [y, m] = per.from.split('-').map(Number);
        const [ey, em] = per.to.split('-').map(Number);
        const months = [];
        while (y < ey || (y === ey && m <= em)) {
            months.push(`${y}-${String(m).padStart(2, '0')}`);
            if (++m > 12) { m = 1; y++; }
        }
        const last = months.slice(-24); // no máximo 24 barras
        return { months: last, rows: last.map(mm => Storage.summarizeList(txns.filter(t => (t.date || '').startsWith(mm)))) };
    },

    // ─── Offline Cache Warm-up ────────────────────────────────────────────────
    async _warmOfflineCache() {
        if (!Storage.isCloud) return;
        try { await Storage.warmCache(); } catch (e) { console.warn('Cache warm-up failed:', e.message); }
    },

    // ─── Offline Sync ─────────────────────────────────────────────────────────
    bindOfflineSync() {
        window.addEventListener('online',  () => this.onReconnect());
        window.addEventListener('offline', () => this.onDisconnect());
        document.getElementById('offline-sync-btn')?.addEventListener('click', () => this.onReconnect());
        this.updateOfflineBar();
    },

    updateOfflineBar() {
        const bar     = document.getElementById('offline-bar');
        const textEl  = document.getElementById('offline-bar-text');
        const syncBtn = document.getElementById('offline-sync-btn');
        if (!bar) return;
        const pending = Storage.pendingCount();
        if (!navigator.onLine) {
            const label = pending > 0 ? `Offline — ${pending} lançamento${pending > 1 ? 's' : ''} pendente${pending > 1 ? 's' : ''}` : 'Sem conexão — modo offline';
            if (textEl) textEl.textContent = label;
            if (syncBtn) syncBtn.classList.add('hidden');
            bar.classList.remove('hidden');
        } else if (pending > 0) {
            if (textEl) textEl.textContent = `${pending} lançamento${pending > 1 ? 's' : ''} para sincronizar`;
            if (syncBtn) syncBtn.classList.remove('hidden');
            bar.classList.remove('hidden');
        } else {
            bar.classList.add('hidden');
        }
    },

    onDisconnect() {
        this.updateOfflineBar();
        this.showToast('📵 Sem conexão — modo offline ativo');
    },

    async onReconnect() {
        // Aguarda até 3 s para navigator.onLine ser confiável (race condition do evento "online")
        if (!navigator.onLine) {
            await new Promise(r => setTimeout(r, 800));
            if (!navigator.onLine) return; // ainda offline — desiste
        }

        const pending = Storage.pendingCount();
        if (pending > 0) {
            this.updateOfflineBar();
            this.showToast(`🔄 Sincronizando ${pending} lançamento${pending > 1 ? 's' : ''}...`);
            const result = await Storage.syncPendingOps();
            if (result.synced > 0) {
                this.showToast(`✅ ${result.synced} lançamento${result.synced > 1 ? 's sincronizados' : ' sincronizado'}!`);
                await this.renderCurrentTab();
            }
            if (result.failed > 0) {
                this.showToast(`⚠️ ${result.failed} lançamento${result.failed > 1 ? 's' : ''} não sincronizado${result.failed > 1 ? 's' : ''} — tente novamente`, true);
            }
        } else if (navigator.onLine) {
            this.showToast('✅ Conexão restaurada');
        }
        this.updateOfflineBar();
    },

    async renderCurrentTab() {
        if      (this.currentTab === 'home')        await this.renderHome();
        else if (this.currentTab === 'history')     await this.renderHistory();
        else if (this.currentTab === 'summary')     await this.renderSummary();
        else if (this.currentTab === 'investments') await this.renderInvestmentsTab();
    },

    // ─── Helpers ──────────────────────────────────────────────────────────────

    // Escapa caracteres HTML perigosos em texto puro
    // Mantido por compatibilidade: delega ao helper único (js/utils.js)
    _escHtml(str) { return Utils.esc(str); },

    // Destaca todas as ocorrências de `query` em `str` (case-insensitive)
    _hlText(str, query) {
        if (!str || !query) return this._escHtml(str);
        const safe  = this._escHtml(str);
        const safeQ = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return safe.replace(new RegExp(`(${safeQ})`, 'gi'),
            '<mark class="bg-yellow-200 text-yellow-900 rounded-sm px-0.5 not-italic">$1</mark>');
    },

    // ── Ocultar valores na tela inicial (preferência deste aparelho, guardada em localStorage) ──────────────
    HIDDEN_MONEY: '•••••',
    get hideValues() { try { return localStorage.getItem('hide_values') === '1'; } catch (_) { return false; } },
    // Valor da tela inicial: formatado, ou máscara quando "ocultar valores" está ligado
    homeMoney(value) { return this.hideValues ? this.HIDDEN_MONEY : this.formatCurrency(value); },
    _HV_ICONS: {
        eye:    '<svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>',
        eyeOff: '<svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.9 10.9 0 0112 20C5 20 1 12 1 12a18.5 18.5 0 015.06-5.94M9.9 4.24A9.1 9.1 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19M14.12 14.12a3 3 0 11-4.24-4.24"/><path d="M1 1l22 22"/></svg>',
    },
    // Estado do botão (ícone, aria-pressed e rótulo)
    _renderHideValuesBtn() {
        const b = document.getElementById('hide-values-btn');
        if (!b) return;
        const on = this.hideValues;
        b.innerHTML = on ? this._HV_ICONS.eyeOff : this._HV_ICONS.eye;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        const t = on ? 'Mostrar valores' : 'Ocultar valores';
        b.setAttribute('aria-label', t); b.title = t;
    },
    async toggleHideValues() {
        try { localStorage.setItem('hide_values', this.hideValues ? '0' : '1'); } catch (_) { this._hvMem = !this._hvMem; }
        this._renderHideValuesBtn();
        await this.renderHome();
    },

    formatCurrency(value) {
        return Utils.roundMoney(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    },

    formatDate(dateStr) {
        if (!dateStr) return '';
        const [y, m, d] = dateStr.split('-');
        return `${d}/${m}/${y}`;
    },

    formatDateGroup(dateStr) {
        if (!dateStr || dateStr === 'sem-data') return 'Sem data';
        const today     = Utils.todayLocal();
        const _n = new Date(), yesterday = Utils.localDateStr(new Date(_n.getFullYear(), _n.getMonth(), _n.getDate() - 1));
        if (dateStr === today)     return 'Hoje';
        if (dateStr === yesterday) return 'Ontem';
        const [y, m, d] = dateStr.split('-');
        return `${d}/${m}/${y}`;
    },

    formatMonth(ym) {
        const [y, m] = ym.split('-');
        const months = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
        return `${months[parseInt(m) - 1]} ${y}`;
    },

    // ─── Categories ───────────────────────────────────────────────────────────
    _sortCategories(cats) {
        return [...cats].sort((a, b) => {
            if (Storage.isFallbackCategory(a.name)) return 1;
            if (Storage.isFallbackCategory(b.name)) return -1;
            return a.name.localeCompare(b.name, 'pt-BR');
        });
    },

    async loadCategories() {
        try {
            const raw = await Storage.getCategories();
            // Remove duplicatas pelo nome (case-insensitive), mantém a primeira ocorrência
            const seen = new Set();
            const deduped = raw.filter(c => {
                const key = (c.name || '').trim().toLowerCase();
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });
            this.categories = this._sortCategories(deduped);
        } catch (e) {
            console.warn('loadCategories:', e);
            this.categories = [];
        }
        // Segurança: nunca deixa sem categorias (iOS ITP / rede instável / cache vazio)
        if (!this.categories.length) {
            this.categories = this._sortCategories([...Storage.defaultCategories]);
        }
        NLP.setCategoryMap(this.categories);
        this.renderCategorySelect();
        this.renderQuickButtons();
    },

    // ── Nova categoria inline no modal de lançamento ─────────────────────────
    async _saveModalNewCategory() {
        const name  = document.getElementById('modal-cat-name-input')?.value.trim().slice(0, 40);
        const emoji = Utils.cleanEmoji(document.getElementById('modal-cat-emoji-input')?.value, '📦');
        if (!name) { document.getElementById('modal-cat-name-input')?.focus(); return; }
        if (Storage.isFallbackCategory(name)) { this.showToast('⚠️ A categoria "Outros" já existe.', true); return; }

        const btn = document.getElementById('modal-cat-save-btn');
        btn.disabled = true; btn.textContent = 'Criando...';
        try {
            const cat = await Storage.createCategory(name, emoji, [], 'saida');
            // Atualiza lista local de categorias (ou _modalCategories se perfil diferente)
            if (this._modalCategories) {
                this._modalCategories.push(cat);
                this._modalCategories = this._sortCategories(this._modalCategories);
            } else {
                this.categories.push(cat);
                this.categories = this._sortCategories(this.categories);
            }
            NLP.setCategoryMap(this.categories);
            this.renderCategorySelect(name); // seleciona a nova categoria
            // Fecha e limpa painel
            document.getElementById('modal-new-cat-panel').classList.add('hidden');
            document.getElementById('modal-cat-name-input').value  = '';
            document.getElementById('modal-cat-emoji-input').value = '📦';
            document.getElementById('modal-cat-emoji-btn').textContent = '📦';
            this.showToast(`✅ Categoria "${name}" criada!`);
        } catch (e) {
            const msg = e.message || '';
            if (msg.includes('duplicate') || msg.includes('unique') || msg.includes('already exists')) {
                this.showToast('⚠️ Já existe uma categoria com esse nome.', true);
            } else {
                this.showToast('❌ Erro: ' + msg, true);
            }
        } finally {
            btn.disabled = false; btn.textContent = 'Criar';
        }
    },

    _buildModalCatEmojiPicker() {
        const grid = document.getElementById('modal-cat-emoji-grid');
        if (!grid || grid.dataset.built) return;
        grid.dataset.built = '1';
        grid.innerHTML = this._emojiPickerGroups.map(g =>
            `<div class="col-span-8 text-xs font-semibold text-gray-400 mt-1.5 mb-0.5 px-0.5">${g.label}</div>` +
            g.emojis.map(e =>
                `<button type="button" data-emoji="${e}" class="text-xl p-0.5 rounded-lg hover:bg-emerald-50 transition-colors leading-none">${e}</button>`
            ).join('')
        ).join('');
        grid.addEventListener('click', e => {
            const btn = e.target.closest('[data-emoji]');
            if (!btn) return;
            document.getElementById('modal-cat-emoji-input').value    = btn.dataset.emoji;
            document.getElementById('modal-cat-emoji-btn').textContent = btn.dataset.emoji;
            document.getElementById('modal-cat-emoji-picker').classList.add('hidden');
        });
    },

    // Nome da categoria se ela existe na lista; senão, a padrão da carteira (nunca a primeira da lista)
    _categoryOrDefault(name, cats, type, fid) {
        return cats.some(c => c.name === name) ? name : this.defaultCategoryFor(type, cats, fid);
    },

    // Categoria padrão escolhida pelo usuário, se ainda existe e serve para o tipo (uma só de Saída não recebe Entrada);
    // senão, "Outros"
    defaultCategoryFor(type, cats = this.categories, fid) {
        const chosen = cats.find(c => c.name === Storage.getDefaultCategory(fid));
        const behavior = Storage.getBehavior(type || 'saida');
        const fits = chosen && !(chosen.type === 'saida' && behavior === 'soma') && !(chosen.type === 'entrada' && behavior === 'subtrai');
        return (fits ? chosen : cats.find(c => Storage.isFallbackCategory(c.name)))?.name || Storage.FALLBACK_CATEGORY;
    },

    renderCategorySelect(selectedVal) {
        const sel = document.getElementById('modal-category');
        if (!sel) return;
        const current = selectedVal ?? sel.value;   // '' = não reconhecida
        // Usa categorias do perfil escolhido no modal; [] vazio cai para o perfil ativo
        let cats = (this._modalCategories?.length) ? this._modalCategories : this.categories;
        const keep = this.editingId && this._modalKeepCat;
        if (keep && !cats.some(c => c.name === keep)) cats = [{ name: keep, emoji: '🏷️' }, ...cats];
        sel.innerHTML = cats.map(c =>
            `<option value="${Utils.esc(c.name)}">${Utils.esc(c.emoji)} ${Utils.esc(c.name)}</option>`
        ).join('');
        sel.value = this._categoryOrDefault(current, cats, document.getElementById('modal-type')?.value, this._modalFinancaId || undefined);
        if (selectedVal !== undefined || sel.value !== current) this._catIsDefault = sel.value !== current;
    },

    renderQuickButtons() {
        const grid = document.getElementById('quick-cats-grid');
        if (!grid) return;
        // Garante sem duplicatas por nome antes de renderizar
        const seen = new Set();
        const unique = this.categories.filter(c => {
            const key = (c.name || '').trim().toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key); return true;
        });
        const visible = unique.slice(0, 7);
        grid.innerHTML = visible.map(c => {
            const qtype = c.type === 'entrada' ? 'entrada' : 'saida';
            const isIncome = c.type === 'entrada';
            const iconBg = isIncome ? 'background:#ecfdf5' : 'background:#f0fdf4';
            return `<button data-quick-cat="${Utils.esc(c.name)}" data-quick-type="${qtype}" data-quick-label="${Utils.esc(c.name)}"
                class="cat-card flex flex-col items-center gap-1">
                <div class="cat-card-icon" style="${iconBg}">
                    <span class="text-xl leading-none">${Utils.esc(c.emoji)}</span>
                </div>
                <span class="text-[10px] text-gray-600 truncate w-full text-center leading-tight font-medium">${Utils.esc(c.name)}</span>
            </button>`;
        }).join('') + `
        <button id="manage-cats-btn" class="cat-card flex flex-col items-center gap-1">
            <div class="cat-card-icon" style="background:#f9fafb">
                <svg class="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v.01M12 12v.01M12 19v.01M12 6a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2z"/>
                </svg>
            </div>
            <span class="text-[10px] text-gray-500 font-medium">Mais</span>
        </button>`;
        grid.querySelectorAll('[data-quick-cat]').forEach(btn => {
            btn.addEventListener('click', () => {
                this.openModal({ category: btn.dataset.quickCat, type: btn.dataset.quickType, focusValue: true });
            });
        });
        document.getElementById('manage-cats-btn')?.addEventListener('click', () => this.openCategoryModal());
    },

    // ── Emoji picker helpers ──────────────────────────────────────────────────
    _emojiPickerGroups: [
        { label: '😊 Rostos', emojis: ['😀','😁','😂','🤣','🥰','😍','🤩','😎','🥳','🤔','😴','🤗','😇','🥹','😅','😬','🤯','🤫','🫡','😤','😡','🤬','😭','😱','😨','😰','🤑','🤤','🥱','😶','🫠','🙃'] },
        { label: '🍔 Alimentação', emojis: ['🍔','🍕','🌮','🌯','🥙','🥗','🍣','🍜','🍝','🍛','🍲','🥘','🫕','🍱','🥩','🥓','🍗','🍖','🌭','🥚','🍳','🧈','🧀','🥞','🧇','🥐','🍞','🥖','🥨','🥨','🍰','🎂','🧁','🍩','🍪','🍫','🍬','🍭','🍦','🍧','🍨','🍿','🧃','🥤','☕','🫖','🍵','🧋','🍺','🍻','🥂','🍷','🥃','🍸','🍹','🍾','🛒','🫙','🥫','🧂'] },
        { label: '🚗 Transporte', emojis: ['🚗','🚕','🚙','🏎️','🚓','🚑','🚒','🚐','🚌','🚎','🏍️','🛵','🚲','🛴','🛺','🚜','🚛','🚚','🚃','🚋','🚝','🚂','✈️','🛫','🛬','🚁','🛸','⛵','🚢','🛳️','⛽','🅿️','🛣️','🗺️','🧭'] },
        { label: '💊 Saúde', emojis: ['💊','🏥','🦷','💉','🩺','🩹','🧬','🩻','🩼','🧪','🔬','🩸','🫀','🫁','🧠','👁️','👂','🦿','🦾','🛁','🚿','🧴','🧻','🪥','🧼','🧽','💆','🧘','🏃','🚶','🤸','⚕️','🌡️','💪','🥦','🥕','🍎','🥑'] },
        { label: '🏠 Moradia', emojis: ['🏠','🏡','🏢','🏣','🏤','🏥','🏦','🏨','🏩','🏪','🏫','🏬','🏭','🏗️','🛖','⛺','🏕️','🛋️','🛏️','🪑','🚪','🪟','🪞','🧹','🧺','🧴','🪣','🔑','🗝️','🔒','💡','🔦','🕯️','💧','🚿','🛁','🔧','🔨','🪛','🪚','⚒️','🛠️','🔩','🧲','🪜','🪤'] },
        { label: '📚 Educação', emojis: ['📚','📖','📝','✏️','🖊️','🖋️','📓','📔','📒','📕','📗','📘','📙','📃','📄','📑','📊','📋','📌','📍','🗂️','🗃️','📂','🎓','🏫','🏛️','💻','🖥️','⌨️','🖱️','🖨️','📱','📡','🔭','🔬','🧪','🎒','✂️','📐','📏'] },
        { label: '🎮 Lazer', emojis: ['🎮','🕹️','👾','🎲','🎯','🎳','🎰','🃏','🀄','🎭','🎨','🖌️','🎬','🎥','📽️','🎞️','📺','📻','🎵','🎶','🎼','🎤','🎧','🎷','🎸','🎹','🎺','🎻','🪗','🥁','🪘','🎙️','🎪','🎠','🎡','🎢','🎟️','🎫'] },
        { label: '👕 Vestuário', emojis: ['👕','👔','👗','👘','🥻','🩱','🩲','🩳','👙','🩴','👟','👠','👡','👢','🥾','🧤','🧣','🧥','🧦','👒','🎩','⛑️','🪖','👑','💍','👜','👝','🎒','🧳','🕶️','🥽','💄','💅','💇','💈'] },
        { label: '💰 Finanças', emojis: ['💰','💵','💴','💶','💷','💸','💳','🏧','💱','💲','🪙','💎','📈','📉','📊','🏦','🤑','🏷️','🧾','📑','💼','🤝','🪙','📦','🏪','🛒','🛍️','🎁','🎀','🎊','🎉'] },
        { label: '💻 Tecnologia', emojis: ['💻','🖥️','🖨️','⌨️','🖱️','📱','☎️','📞','📟','📠','📡','📺','📷','📸','📹','🎥','📽️','🎞️','🔋','🪫','🔌','💡','🔦','🕹️','🖲️','📀','💽','💾','📼','📲','🌐','⌚','📡','🛰️','🔭'] },
        { label: '✈️ Viagem', emojis: ['✈️','🛫','🛬','🛩️','🚁','🛸','🚀','🛳️','⛴️','🚢','🛥️','⛵','🏖️','🏝️','🏔️','⛰️','🗻','🌋','🏕️','🗺️','🧭','🗼','🗽','🏰','🏯','⛩️','🌉','🌁','🌃','🌆','🌇','🌅','🌄','🌠','🎑','🎆','🎇','🧳','🎿','🏂','🪂','🤿','🏄','🤽'] },
        { label: '🌱 Natureza', emojis: ['🌱','🌿','🍀','🌾','🌵','🌴','🌳','🌲','🍁','🍂','🍃','🌺','🌸','🌼','🌻','🌹','💐','🌷','🪷','🍄','🌊','🌈','⛅','🌤️','🌦️','⛈️','❄️','🌬️','🌀','🌙','⭐','☀️','🌟','✨','⚡','🔥','💧','🌍','🌎','🌏'] },
        { label: '🐾 Animais', emojis: ['🐾','🐶','🐱','🐭','🐹','🐰','🦊','🐻','🐼','🐨','🐯','🦁','🐮','🐷','🐸','🐵','🙈','🦄','🐴','🐑','🐗','🐺','🦝','🦨','🦡','🦫','🐇','🦌','🐈','🐕','🦮','🐩','🐓','🦜','🐠','🐟','🐡','🦋','🐛','🐝','🌸'] },
        { label: '⚽ Esporte', emojis: ['⚽','🏀','🏈','⚾','🥎','🏐','🏉','🎾','🏸','🏒','🥊','🥋','🎽','🤸','🏋️','⛹️','🏊','🚴','🧗','🤺','⛷️','🏂','🏌️','🏇','🧘','🤼','🤾','🤽','🚵','🎯','🎱','🏓','🏸','🥅','⛳','🎣','🤿','🪃','🛷','🥌','🎿'] },
        { label: '💆 Beleza', emojis: ['💆','💇','💅','🛁','🛀','🧴','🧼','🪥','🪞','💊','💄','👄','💋','💃','🕺','👙','🩱','💍','💎','🌸','🌺','🌷','🌹','🧖','🧘','✨','⭐','🌟','🎀','🪄','🎭','🎨'] },
        { label: '👶 Família', emojis: ['👶','🧒','👦','👧','🧑','👱','👨','👩','🧓','👴','👵','👪','👨‍👩‍👦','👨‍👩‍👧','👨‍👩‍👧‍👦','👨‍👦','👩‍👦','👨‍👧','👩‍👧','🤱','🍼','🪆','🎠','🎡','🎢','🧸','🪀','🪁','⛸️','🛝','🎒','✏️','📚'] },
        { label: '💼 Trabalho', emojis: ['💼','🏢','🏭','🗂️','📋','📊','📈','📉','📌','📍','📎','🖇️','✂️','🗃️','🗄️','🗑️','🖊️','🖋️','✒️','📝','📅','📆','🗓️','📇','📁','📂','🗂️','🤝','📣','📢','💬','💭','🔔','📯','📜','📋','🖥️','💻','⌨️','🖱️'] },
        { label: '🎊 Comemorações', emojis: ['🎉','🎊','🎈','🎁','🎀','🎂','🎆','🎇','🪅','🎑','🎐','🎏','🎎','🎍','🎋','🎃','🎄','🎋','🎍','🤶','🎅','🪆','🎠','🃏','🎲','🎯','🏆','🥇','🥈','🥉','🎖️','🏅','🎗️','🎟️','🎫'] },
        { label: '🔧 Outros', emojis: ['🔧','🔨','⚒️','🛠️','⛏️','🪚','🔩','⚙️','🧱','🧲','🪜','🪝','🔗','📎','🖇️','🗑️','📦','📫','📬','📭','📮','📯','📣','🔔','🔕','❓','❗','⭕','✅','❌','🚫','⚠️','🔱','♻️','🔄','⏩','⏫','🆕','🆗','🆙','🈴'] },
    ],

    _emojiSuggestMap: [
        { words: ['alimenta','comida','mercado','supermercado','restaur','lanche','almoç','jant','café','padaria','pizza','hamburguer','sushi','feira','marmita'],  emoji: '🍔' },
        { words: ['transport','carro','uber','taxi','ônibus','onibus','metrô','metro','gasolina','combustível','combustivel','pedágio','pedagio','estacionamento'], emoji: '🚗' },
        { words: ['saúde','saude','farmácia','farmacia','remédio','remedio','médico','medico','hospital','dentista','consulta','exame','plano de saúde'],           emoji: '💊' },
        { words: ['moradia','aluguel','condomínio','condominio','água','agua','luz','energia','internet','gás','gas','financiamento','iptu','imóvel'],               emoji: '🏠' },
        { words: ['educaç','escola','faculdade','curso','livro','mensalidade','aula','universidade','inglês','ingles','treinamento'],                                emoji: '📚' },
        { words: ['lazer','cinema','show','spotify','jogo','game','balada','festa','entretenimento','diversão','diversao'],                                         emoji: '🎮' },
        { words: ['vestuário','vestuario','roupa','calçado','calcado','tênis','tenis','sapato','camisa','calça','calca','vestido','casaco','moda'],                  emoji: '👕' },
        { words: ['pix','transferência','transferencia','ted','doc','envio','remessa'],                                                                             emoji: '💸' },
        { words: ['salário','salario','holerite','freela','freelance','vencimento','renda','receita','pagamento recebido','pro-labore'],                             emoji: '💰' },
        { words: ['pet','cachorro','gato','animal','veterinário','veterinario','ração','racao','petshop'],                                                          emoji: '🐾' },
        { words: ['academia','ginástica','ginastica','esporte','treino','crossfit','natação','natacao','futebol','musculação'],                                      emoji: '🏋️' },
        { words: ['beleza','cabelo','cabeleireiro','barbearia','manicure','estética','estetica','salão','salao','unhas'],                                            emoji: '💇' },
        { words: ['tecnologia','tech','computador','celular','smartphone','tablet','eletrônico','eletronico','software','hardware'],                                emoji: '💻' },
        { words: ['viagem','passagem','avião','aviao','aeroporto','hospedagem','hotel','turismo','férias','ferias'],                                                emoji: '✈️' },
        { words: ['present','gift','aniversário','aniversario','natal','lembrança','lembranca'],                                                                    emoji: '🎁' },
        { words: ['investimento','poupança','poupanca','rendimento','dividendo','ação','acao','bolsa','fundo','tesouro'],                                            emoji: '📈' },
        { words: ['seguro','apólice','apolice','proteção','protecao'],                                                                                             emoji: '🛡️' },
        { words: ['streaming','netflix','amazon','disney','hbo','prime','assinatura','subscriç'],                                                                   emoji: '📺' },
        { words: ['música','musica','concerto','instrumento'],                                                                                                     emoji: '🎵' },
        { words: ['delivery','ifood','rappi'],                                                                                                                     emoji: '🛵' },
        { words: ['compra','shopping','loja','varejo','mercadoria'],                                                                                                emoji: '🛍️' },
        { words: ['crédito','credito','cartão','cartao','fatura','débito','debito'],                                                                                emoji: '💳' },
        { words: ['trabalho','escritório','escritorio','negócio','negocio','empresa','negócios','comercio'],                                                        emoji: '💼' },
        { words: ['decoração','decoracao','móvel','movel','mobília','mobilia','eletrodoméstico','eletrodomestico'],                                                  emoji: '🛋️' },
        { words: ['jardim','planta','flor','horta','paisagismo'],                                                                                                  emoji: '🌱' },
        { words: ['churrasco','carne','açougue','acougue','frigorífico'],                                                                                          emoji: '🥩' },
        { words: ['cerveja','bebida','bar','drink','bares','balada'],                                                                                              emoji: '🍺' },
        { words: ['criança','crianca','bebê','bebe','filho','brinquedo','creche','escola infantil'],                                                                emoji: '🧒' },
        { words: ['parcela','prestação','prestacao','empréstimo','emprestimo','dívida','divida'],                                                                   emoji: '📋' },
        { words: ['outros','outro','geral','misc','diverso'],                                                                                                      emoji: '📦' },
    ],

    _suggestEmoji(name) {
        const lower = name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        for (const { words, emoji } of this._emojiSuggestMap) {
            if (words.some(w => lower.includes(w.normalize('NFD').replace(/[\u0300-\u036f]/g, '')))) return emoji;
        }
        return null;
    },

    _setEmojiValue(emoji) {
        document.getElementById('cat-emoji-input').value = emoji;
        document.getElementById('cat-emoji-btn').textContent = emoji;
        document.getElementById('cat-emoji-picker').classList.add('hidden');
    },

    _buildEmojiPicker() {
        const grid = document.getElementById('cat-emoji-grid');
        if (!grid || grid.dataset.built) return;
        grid.dataset.built = '1';
        grid.innerHTML = this._emojiPickerGroups.map(g =>
            `<div class="col-span-8 text-xs font-semibold text-gray-400 mt-2 mb-0.5 px-0.5">${g.label}</div>` +
            g.emojis.map(e =>
                `<button type="button" data-emoji="${e}" class="text-2xl p-1 rounded-lg hover:bg-emerald-50 transition-colors leading-none">${e}</button>`
            ).join('')
        ).join('');
        grid.addEventListener('click', e => {
            const btn = e.target.closest('[data-emoji]');
            if (btn) this._setEmojiValue(btn.dataset.emoji);
        });
    },

    bindCategoryUI() {
        const modal = document.getElementById('category-modal');
        document.getElementById('category-modal-close')?.addEventListener('click', () => this.closeCategoryModal());
        modal?.addEventListener('click', e => { if (e.target === modal) this.closeCategoryModal(); });
        document.getElementById('default-category-select')?.addEventListener('change', e => {
            Storage.setDefaultCategory(e.target.value);
            this.renderCategoryList();
            this.showToast(`✅ Categoria padrão: ${e.target.value}`);
        });
        document.getElementById('category-add-btn')?.addEventListener('click', () => this.openCategoryForm());

        const fModal = document.getElementById('category-form-modal');
        document.getElementById('category-form-close')?.addEventListener('click', () => this.closeCategoryForm());
        document.getElementById('cat-form-cancel')?.addEventListener('click', () => this.closeCategoryForm());
        fModal?.addEventListener('click', e => { if (e.target === fModal) this.closeCategoryForm(); });
        document.getElementById('cat-form-save')?.addEventListener('click', () => this.saveCategoryForm());

        // Auto-suggest emoji ao digitar o nome
        document.getElementById('cat-name-input')?.addEventListener('input', e => {
            const suggestion = this._suggestEmoji(e.target.value);
            if (suggestion) this._setEmojiValue(suggestion);
        });

        // Emoji picker toggle
        document.getElementById('cat-emoji-btn')?.addEventListener('click', e => {
            e.stopPropagation();
            this._buildEmojiPicker();
            document.getElementById('cat-emoji-picker').classList.toggle('hidden');
        });
        // Fecha picker ao clicar fora
        document.addEventListener('click', e => {
            if (!e.target.closest('#cat-emoji-btn') && !e.target.closest('#cat-emoji-picker')) {
                document.getElementById('cat-emoji-picker')?.classList.add('hidden');
            }
        });

        document.getElementById('cat-restore-defaults-btn')?.addEventListener('click', async () => {
            if (!confirm('Restaurar todas as categorias padrão?\nIsto desfaz edições e reexibe categorias ocultas.')) return;
            Storage.restoreDefaultCategories();
            this.categories = await Storage.getCategories();
            NLP.setCategoryMap(this.categories);
            this.renderCategoryList();
            this.renderCategorySelect();
            this.renderQuickButtons();
            this.showToast('✅ Categorias padrão restauradas!');
        });

        document.querySelectorAll('[data-ctype]').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('[data-ctype]').forEach(b => {
                    b.className = b.className
                        .replace(/border-\w+-400|bg-\w+-50|text-\w+-700/g, '')
                        .replace(/\s+/g, ' ').trim()
                        + ' border-gray-200 text-gray-600';
                });
                const type = btn.dataset.ctype;
                const colorMap = { saida: 'red', entrada: 'green', both: 'blue' };
                const c = colorMap[type];
                btn.className = btn.className
                    .replace('border-gray-200 text-gray-600', '')
                    .trim()
                    + ` border-${c}-400 bg-${c}-50 text-${c}-700`;
                document.getElementById('cat-type-input').value = type;
            });
        });
    },

    openCategoryModal() {
        document.getElementById('category-modal').classList.remove('hidden');
        this.renderCategoryList();
    },

    closeCategoryModal() {
        document.getElementById('category-modal').classList.add('hidden');
    },

    // Padrão escolhida (sem olhar o tipo): a que aparece marcada na janela Categorias
    _chosenDefaultCategory() {
        const name = Storage.getDefaultCategory();
        return this.categories.some(c => c.name === name) ? name
            : (this.categories.find(c => Storage.isFallbackCategory(c.name))?.name || Storage.FALLBACK_CATEGORY);
    },

    _renderDefaultCategoryPicker() {
        const sel = document.getElementById('default-category-select');
        if (!sel) return;
        sel.innerHTML = this.categories.map(c => `<option value="${Utils.esc(c.name)}">${Utils.esc(c.emoji)} ${Utils.esc(c.name)}</option>`).join('');
        sel.value = this._chosenDefaultCategory();
        const type = this.categories.find(c => c.name === sel.value)?.type;
        const note = document.getElementById('default-category-note');
        note.textContent = type === 'saida' ? 'Esta categoria é só de Saída. Entradas não reconhecidas vão para "Outros".'
            : type === 'entrada' ? 'Esta categoria é só de Entrada. Saídas não reconhecidas vão para "Outros".' : '';
        note.classList.toggle('hidden', !note.textContent || Storage.isFallbackCategory(sel.value));
    },

    renderCategoryList() {
        const container = document.getElementById('category-list');
        if (!container) return;

        const chosenDefault = this._chosenDefaultCategory();
        const typeBadge = {
            saida:   '<span class="text-xs px-1.5 py-0.5 rounded-full bg-red-100 text-red-600">Saída</span>',
            entrada: '<span class="text-xs px-1.5 py-0.5 rounded-full bg-green-100 text-green-600">Entrada</span>',
            both:    '<span class="text-xs px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500">Ambos</span>'
        };

        this._renderDefaultCategoryPicker();
        container.innerHTML = this.categories.map(cat => {
            const isDefault  = Storage._isDefaultId(cat.id);
            const isFallback = Storage.isFallbackCategory(cat.name);
            const isChosen   = cat.name === chosenDefault;
            const isModified = isDefault && Storage._getCatOverrides()[cat.id];
            const badge      = isDefault && !isFallback
                ? `<span class="text-xs px-1.5 py-0.5 rounded-full ${isModified ? 'bg-yellow-100 text-yellow-700' : 'bg-gray-100 text-gray-400'}">
                       ${isModified ? 'modificada' : 'do app'}
                   </span>`
                : '';
            return `<div class="flex items-center gap-3 py-2.5 border-b border-gray-50 last:border-0">
                <span class="text-2xl w-8 text-center">${Utils.esc(cat.emoji)}</span>
                <div class="flex-1 min-w-0">
                    <div class="text-sm font-medium text-gray-800">${Utils.esc(cat.name)}</div>
                    <div class="flex items-center gap-1 mt-0.5">
                        ${typeBadge[cat.type] || ''}${badge ? '&nbsp;' + badge : ''}
                    </div>
                    ${isChosen ? '<p class="text-xs font-semibold text-emerald-700 mt-0.5">⭐ Categoria padrão</p>' : ''}
                </div>
                <div class="flex items-center gap-0 flex-shrink-0">
                    <button class="cat-edit-btn text-gray-400 hover:text-emerald-600 px-2 text-lg" data-cat-id="${cat.id}" title="Editar">✏️</button>
                    ${isFallback ? '<span class="invisible px-1 text-lg" aria-hidden="true">🗑</span>' : `<button class="cat-del-btn text-gray-400 hover:text-red-500 px-1 text-lg"  data-cat-id="${cat.id}" title="Excluir">🗑</button>`}
                </div>
            </div>`;
        }).join('');

        container.querySelectorAll('.cat-edit-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const cat = this.categories.find(c => c.id === btn.dataset.catId);
                if (cat) this.openCategoryForm(cat);
            });
        });
        container.querySelectorAll('.cat-del-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const cat = this.categories.find(c => c.id === btn.dataset.catId);
                if (!cat) return;
                const msg = Storage._isDefaultId(cat.id)
                    ? `Ocultar a categoria padrão "${cat.name}"?\nVocê pode restaurá-la depois.`
                    : `Excluir categoria "${cat.name}"?`;
                if (!confirm(msg)) return;
                try {
                    await Storage.deleteCategory(cat.id);
                    if (Storage.getDefaultCategory() === cat.name) Storage.setDefaultCategory('');
                    this.categories = this.categories.filter(c => c.id !== cat.id);
                    NLP.setCategoryMap(this.categories);
                    this.renderCategoryList();
                    this.renderCategorySelect();
                    this.renderQuickButtons();
                    this.showToast('Categoria removida');
                } catch (e) { this.showToast('❌ Erro: ' + e.message, true); }
            });
        });
    },

    openCategoryForm(cat = null) {
        this.editingCatId = cat?.id || null;
        document.getElementById('cat-form-title').textContent = cat ? 'Editar Categoria' : 'Nova Categoria';
        const emoji = cat?.emoji || '📦';
        document.getElementById('cat-emoji-input').value = emoji;
        document.getElementById('cat-emoji-btn').textContent = emoji;
        document.getElementById('cat-name-input').value    = cat?.name    || '';
        document.getElementById('cat-name-input').readOnly = !!cat && Storage.isFallbackCategory(cat.name); // "Outros" não muda de nome
        document.getElementById('cat-keywords-input').value = (cat?.keywords || []).join(', ');
        document.getElementById('cat-type-input').value    = cat?.type    || 'saida';
        document.getElementById('cat-noperson-input').checked = !!cat?.no_person;

        // Reset type buttons
        const colorMap = { saida: 'red', entrada: 'green', both: 'blue' };
        document.querySelectorAll('[data-ctype]').forEach(b => {
            const active = b.dataset.ctype === (cat?.type || 'saida');
            const c = colorMap[b.dataset.ctype];
            b.className = `ctype-btn flex-1 py-2 rounded-xl text-sm font-medium border-2 ${active ? `border-${c}-400 bg-${c}-50 text-${c}-700` : 'border-gray-200 text-gray-600'}`;
        });

        document.getElementById('category-form-modal').classList.remove('hidden');
        setTimeout(() => document.getElementById('cat-name-input').focus(), 100);
    },

    closeCategoryForm() {
        document.getElementById('category-form-modal').classList.add('hidden');
        this.editingCatId = null;
    },

    async saveCategoryForm() {
        const name     = document.getElementById('cat-name-input').value.trim().slice(0, 40);
        const emoji    = Utils.cleanEmoji(document.getElementById('cat-emoji-input').value, '📦');
        const type     = document.getElementById('cat-type-input').value;
        const keywords = document.getElementById('cat-keywords-input').value
            .split(',').map(k => k.trim().toLowerCase()).filter(Boolean);

        const noPerson = !!document.getElementById('cat-noperson-input')?.checked;

        if (!name) { document.getElementById('cat-name-input').focus(); return; }
        if (Storage.isFallbackCategory(name) && !Storage.isFallbackCategory(this.categories.find(c => c.id === this.editingCatId)?.name)) {
            this.showToast('⚠️ A categoria "Outros" já existe.', true); return;
        }

        const btn = document.getElementById('cat-form-save');
        btn.disabled = true; btn.textContent = 'Salvando...';
        try {
            let keptId = this.editingCatId;
            if (this.editingCatId) {
                const oldName = this.categories.find(c => c.id === this.editingCatId)?.name || '';
                await Storage.updateCategory(this.editingCatId, { name, emoji, keywords, type, no_person: noPerson });
                // Propaga o novo nome para lançamentos/lembretes existentes (referência por texto)
                if (oldName && oldName !== name) await Storage.renameCategoryEverywhere(oldName, name);
                if (oldName && Storage.getDefaultCategory() === oldName) Storage.setDefaultCategory(name);
                const idx = this.categories.findIndex(c => c.id === this.editingCatId);
                if (idx !== -1) this.categories[idx] = { ...this.categories[idx], name, emoji, keywords, type, no_person: noPerson };
            } else {
                const cat = await Storage.createCategory(name, emoji, keywords, type, noPerson);
                keptId = cat.id;
                this.categories.push(cat);
                this.categories = this._sortCategories(this.categories);
            }
            const wasEdit = !!this.editingCatId;
            // Palavra-chave é exclusiva: remove estas keywords das OUTRAS categorias,
            // para que digitar/falar o termo caia sempre nesta categoria escolhida.
            const movedFrom = await this._dedupeKeywords(keptId, keywords);
            NLP.setCategoryMap(this.categories);
            this.closeCategoryForm();
            this.renderCategoryList();
            this.renderCategorySelect();
            this.renderQuickButtons();
            // Reflete o novo nome nos lançamentos da aba ativa (Histórico/Resumo)
            if (wasEdit) await this.renderCurrentTab();
            this.showToast(wasEdit ? '✅ Categoria atualizada!' : '✅ Categoria criada!');
            if (movedFrom.length) {
                this.showToast(`🔤 Palavra-chave movida (removida de: ${movedFrom.join(', ')})`);
            }
        } catch (e) {
            const msg = e.message || '';
            if (msg.includes('duplicate key') || msg.includes('unique constraint') || msg.includes('already exists')) {
                this.showToast('⚠️ Já existe uma categoria com esse nome neste perfil.', true);
            } else {
                this.showToast('❌ Erro: ' + msg, true);
            }
        } finally {
            btn.disabled = false; btn.textContent = 'Salvar';
        }
    },

    // Remove as `keywords` de todas as categorias EXCETO `keptId`, garantindo que
    // cada termo pertença a uma única categoria (evita que a mesma palavra-chave
    // caia numa categoria padrão/antiga). Persiste no banco e no cache local.
    // Retorna os nomes das categorias das quais alguma keyword foi removida.
    async _dedupeKeywords(keptId, keywords) {
        const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
        const toRemove = new Set((keywords || []).map(norm).filter(Boolean));
        if (!toRemove.size) return [];
        const moved = [];
        for (const cat of [...this.categories]) {
            if (!cat || cat.id === keptId) continue;
            const kws = Array.isArray(cat.keywords) ? cat.keywords : [];
            const filtered = kws.filter(k => !toRemove.has(norm(k)));
            if (filtered.length === kws.length) continue; // nada a remover aqui
            try {
                await Storage.updateCategory(cat.id, { keywords: filtered });
                const idx = this.categories.findIndex(c => c.id === cat.id);
                if (idx !== -1) this.categories[idx] = { ...this.categories[idx], keywords: filtered };
                moved.push(cat.name);
            } catch (e) {
                // Sem permissão para editar (categoria de sistema ou de outro membro):
                // ignora — a prioridade no NLP (keywords do usuário primeiro) cobre o caso.
                console.warn('dedupe keyword falhou em', cat?.name, e?.message);
            }
        }
        return moved;
    },

    getInserterBadge(t) {
        const isShared = this.activeFinanca?.type === 'compartilhada';
        const hasOtherEmail = t.inserted_by_email &&
            (t.inserted_by_email || '').toLowerCase() !== (Auth.user?.email || '').toLowerCase();
        if (!isShared && !hasOtherEmail) return '';
        if (!t.inserted_by_email) return '';
        const isMe  = (t.inserted_by_email || '').toLowerCase() === (Auth.user?.email || '').toLowerCase();
        const name  = isMe ? 'Você' : (t.inserted_by_email.split('@')[0] || t.inserted_by_email);
        const seed  = t.inserted_by_email.charCodeAt(0) + (t.inserted_by_email.charCodeAt(1) || 0);
        const palettes = [
            'bg-purple-100 text-purple-600',
            'bg-orange-100 text-orange-600',
            'bg-teal-100   text-teal-700',
            'bg-pink-100   text-pink-600',
            'bg-indigo-100 text-indigo-600',
        ];
        const cls = isMe ? 'bg-emerald-100 text-emerald-700' : palettes[seed % palettes.length];
        return `<span class="inline-block text-xs px-1.5 py-0.5 rounded-full ${cls} font-medium leading-tight">${Utils.esc(name)}</span>`;
    },

    _resolveTypeName(typeId) {
        if (typeId === 'entrada') return 'Entrada';
        if (typeId === 'saida')   return 'Saída';
        // Tenta pela lista carregada em memória
        const inMem = this.transactionTypes.find(t => t.id === typeId);
        if (inMem) return inMem.name;
        // Tenta direto do localStorage (cobre migração de IDs)
        const inStorage = Storage.getCustomTypes().find(t => t.id === typeId);
        if (inStorage) return inStorage.name;
        // Heurística: ID começa com 'ct' → era um tipo customizado removido
        if (String(typeId).startsWith('ct')) return `Tipo (${typeId})`;
        return 'Saída';
    },

    getCategoryIcon(cat) {
        const found = this.categories.find(c => c.name === cat);
        if (found) return found.emoji;
        const icons = { 'Alimentação':'🍔','Transporte':'🚗','Saúde':'💊','Moradia':'🏠','Educação':'📚','Lazer':'🎮','Vestuário':'👕','PIX':'💸','Salário':'💰','Outros':'📦' };
        return icons[cat] || '📦';
    },

    shake(el) {
        el.classList.add('shake');
        el.addEventListener('animationend', () => el.classList.remove('shake'), { once: true });
        el.focus();
    },

    showToast(msg, error = false, duration = 2500) {
        const toast = document.getElementById('toast');
        toast.textContent = msg;
        toast.className = `fixed bottom-24 left-1/2 -translate-x-1/2 px-4 py-2 rounded-full text-white text-sm font-medium shadow-lg z-50 transition-all ${error ? 'bg-red-500' : 'bg-green-500'}`;
        toast.classList.remove('hidden', 'opacity-0');
        clearTimeout(toast._toastTimer);
        toast._toastTimer = setTimeout(() => { toast.classList.add('opacity-0'); setTimeout(() => toast.classList.add('hidden'), 300); }, duration);
    }
};

document.addEventListener('DOMContentLoaded', () => App.init());
