// Agenda de Avaliações — página da Psicóloga e do Instrutor de Tiro.
// O papel vem do endereço (/psicologa ou /instrutor); o login é próprio (usuário e senha).
(function () {
  'use strict';
  var m = location.pathname.match(/^(.*?\/)(psicologa|instrutor)\/?$/);
  var BASE = m ? m[1] : location.pathname.replace(/[^/]*$/, '');
  var PAPEL = m ? m[2] : null;
  var NOME = { psicologa: 'Psicóloga', instrutor: 'Instrutor de Tiro' };
  var EMOJI = { psicologa: '🧠', instrutor: '🎯' };
  var MAX = { psicologa: 2, instrutor: 30 };
  // Botão "Não será possível atender" em cada cliente: escondido por enquanto (a função continua pronta).
  var MOSTRAR_NAO_ATENDER = false;
  var MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  var SEM = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  var SEM_LONGO = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
  var app = document.getElementById('app');
  // Sem zoom de pinça (iPhone ignora o user-scalable=no do viewport)
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (ev) { document.addEventListener(ev, function (e) { e.preventDefault(); }, { passive: false }); });
  var chave = 'agenda_token_' + PAPEL;
  var S = { token: null, nome: '', diasSel: [], horarios: {}, mesVis: null, vagas: [] };

  // ---------- utilitários ----------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function hojeISO() { var d = new Date(); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
  function p2(n) { return String(n).padStart(2, '0'); }
  function partes(iso) { var a = iso.split('-').map(Number); return { y: a[0], m: a[1], d: a[2], sem: new Date(a[0], a[1] - 1, a[2]).getDay() }; }
  function fmtDia(iso) { var p = partes(iso); return SEM_LONGO[p.sem] + ', ' + p2(p.d) + '/' + p2(p.m) + '/' + p.y; }
  function fmtCurto(iso) { var p = partes(iso); return p2(p.d) + '/' + p2(p.m) + ' (' + SEM[p.sem] + ')'; }
  function fmtCpf(c) { var d = String(c || '').replace(/\D/g, ''); return d.length === 11 ? d.slice(0, 3) + '.' + d.slice(3, 6) + '.' + d.slice(6, 9) + '-' + d.slice(9) : (c || '—'); }
  function aviso(txt, tipo, ms) {
    var el = document.createElement('div'); el.className = 'aviso ' + (tipo || ''); el.textContent = txt;
    document.getElementById('avisos').appendChild(el);
    setTimeout(function () { el.remove(); }, ms || 4500);
  }
  function api(caminho, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    if (S.token) headers.Authorization = 'Bearer ' + S.token;
    return fetch(BASE + 'api/' + caminho, { method: opts.method || 'GET', headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.status === 401 && caminho !== 'login') { sair(true); throw new Error(j.error || 'Sessão expirada. Entre de novo.'); }
          if (!r.ok) throw new Error(j.error || 'Erro ' + r.status);
          return j;
        });
      }, function () { throw new Error('Sem conexão com o servidor. Confira a internet e tente de novo.'); });
  }
  // Janela de confirmação / formulário. Resolve com true/false (ou o valor de "coletar").
  function janela(o) {
    return new Promise(function (resolve) {
      var fundo = document.createElement('div'); fundo.className = 'fundo-modal';
      fundo.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><h3>' + esc(o.titulo) + '</h3><div class="corpo">' + (o.html || '') + '</div>' +
        '<div class="erro" data-erro hidden></div>' +
        '<div class="acoes"><button class="btn btn-sec" data-nao>' + esc(o.nao || 'Cancelar') + '</button><button class="btn ' + (o.cor || 'btn-pri') + '" data-sim>' + esc(o.sim || 'Confirmar') + '</button></div></div>';
      document.body.appendChild(fundo);
      var fim = function (v) { fundo.remove(); resolve(v); };
      fundo.querySelector('[data-nao]').onclick = function () { fim(false); };
      fundo.addEventListener('click', function (e) { if (e.target === fundo) fim(false); });
      fundo.querySelector('[data-sim]').onclick = function () {
        if (o.coletar) {
          var r = o.coletar(fundo);
          if (r && r.erro) { var er = fundo.querySelector('[data-erro]'); er.textContent = r.erro; er.hidden = false; return; }
          fim(r);
        } else fim(true);
      };
      var foco = fundo.querySelector('input'); if (foco) setTimeout(function () { foco.focus(); }, 50);
    });
  }

  // ---------- cabeçalho / sessão ----------
  function cabecalho() {
    document.getElementById('topo-nome').textContent = PAPEL ? EMOJI[PAPEL] + ' Agenda — ' + NOME[PAPEL] : '📅 Agenda de Avaliações';
    document.getElementById('topo-usuario').textContent = S.token ? S.nome : '';
    document.getElementById('btn-sair').hidden = !S.token;
    document.title = (PAPEL ? NOME[PAPEL] + ' — ' : '') + 'Agenda P&R';
  }
  function sair(expirou) {
    S.token = null; S.nome = '';
    try { localStorage.removeItem(chave); } catch (e) {}
    cabecalho(); telaLogin(expirou ? 'Sua sessão terminou. Entre de novo.' : '');
  }
  document.getElementById('btn-sair').onclick = function () {
    janela({ titulo: 'Sair da agenda?', sim: 'Sair', cor: 'btn-perigo' }).then(function (ok) { if (ok) sair(); });
  };

  // ---------- telas ----------
  function telaEscolha() {
    app.innerHTML = '<div class="cartao cartao-login"><img class="login-logo" src="logo-circulo.png" alt="P&amp;R Despachante Bélico">' +
      '<p class="suave">Escolha o seu acesso:</p>' +
      '<div class="menu"><a class="btn btn-pri" id="ac-psi" href="' + BASE + 'psicologa">🧠 Acesso Psicóloga</a><a class="btn btn-pri" id="ac-ins" href="' + BASE + 'instrutor">🎯 Acesso Instrutor de Tiro</a></div></div>';
  }
  function telaLogin(msg) {
    var instrucao = PAPEL === 'psicologa' ? 'Insira o login e senha para acessar a Agenda de Avaliações Psicológicas.' : 'Insira o login e senha para acessar a Agenda de Testes de Tiro.';
    app.innerHTML = '<div class="cartao cartao-login"><img class="login-logo" src="logo-circulo.png" alt="P&amp;R Despachante Bélico"><p class="suave">' + instrucao + '</p>' +
      '<form id="f-login" autocomplete="on"><label for="l-u">Login</label><input type="text" id="l-u" autocomplete="username" autocapitalize="none" spellcheck="false" required>' +
      '<label for="l-s">Senha</label><input type="password" id="l-s" autocomplete="current-password" required>' +
      '<div class="erro" id="l-erro"' + (msg ? '' : ' hidden') + '>' + esc(msg || '') + '</div>' +
      '<button class="btn btn-pri btn-bloco" style="margin-top:16px" id="l-btn">Entrar</button></form></div>';
    document.getElementById('f-login').onsubmit = function (e) {
      e.preventDefault();
      var btn = document.getElementById('l-btn'); btn.disabled = true; btn.textContent = 'Entrando…';
      api('login', { method: 'POST', body: { usuario: document.getElementById('l-u').value, senha: document.getElementById('l-s').value, papel: PAPEL } })
        .then(function (r) {
          S.token = r.token; S.nome = r.nome;
          try { localStorage.setItem(chave, JSON.stringify({ token: r.token, nome: r.nome })); localStorage.setItem('agenda_papel', PAPEL); } catch (e2) {}
          cabecalho(); telaMenu();
        })
        .catch(function (er) { var el = document.getElementById('l-erro'); el.textContent = er.message; el.hidden = false; btn.disabled = false; btn.textContent = 'Entrar'; });
    };
  }
  function telaMenu() {
    app.innerHTML = '<p class="suave centro">Olá, ' + esc(S.nome) + '! O que você quer fazer?</p><div class="menu">' +
      '<button class="btn btn-pri" id="m-abrir">➕ ABRIR VAGAS<small>Escolher dias e horários livres</small></button>' +
      '<button class="btn btn-ok" id="m-listar">📋 LISTAR VAGAS<small>Ver vagas e clientes agendados</small></button></div>';
    document.getElementById('m-abrir').onclick = function () { S.diasSel = []; S.horarios = {}; S.mesVis = null; telaCalendario(); };
    document.getElementById('m-listar').onclick = telaListar;
  }

  // ----- ABRIR VAGAS: passo 1 (calendário) -----
  function telaCalendario() {
    var hoje = hojeISO(); var ph = partes(hoje);
    if (!S.mesVis) S.mesVis = { y: ph.y, m: ph.m };
    var y = S.mesVis.y, mm = S.mesVis.m;
    var primeiro = new Date(y, mm - 1, 1).getDay(), nDias = new Date(y, mm, 0).getDate();
    var podeVoltar = y > ph.y || (y === ph.y && mm > ph.m);
    var cel = SEM.map(function (s) { return '<div class="cal-sem">' + s + '</div>'; }).join('');
    for (var i = 0; i < primeiro; i++) cel += '<button class="cal-dia vazio" disabled></button>';
    for (var d = 1; d <= nDias; d++) {
      var iso = y + '-' + p2(mm) + '-' + p2(d);
      var cls = 'cal-dia' + (iso === hoje ? ' hoje' : '') + (S.diasSel.indexOf(iso) >= 0 ? ' sel' : '');
      cel += '<button class="' + cls + '" data-dia="' + iso + '"' + (iso < hoje ? ' disabled' : '') + '>' + d + '</button>';
    }
    app.innerHTML = '<h2>Abrir vagas — 1. Escolha os dias</h2><div class="cartao">' +
      '<div class="cal-cab"><button class="cal-nav" id="c-ant"' + (podeVoltar ? '' : ' disabled') + ' aria-label="Mês anterior">‹</button><b>' + MESES[mm - 1] + ' ' + y + '</b><button class="cal-nav" id="c-prox" aria-label="Próximo mês">›</button></div>' +
      '<div class="cal-grade">' + cel + '</div>' +
      '<p class="suave" style="margin:12px 0 0">Toque nos dias para marcar ou desmarcar. ' + (S.diasSel.length ? '<b>' + S.diasSel.length + ' dia(s) escolhido(s).</b>' : '') + '</p></div>' +
      '<div class="barra"><button class="btn btn-sec" id="c-voltar">Voltar</button><button class="btn btn-pri" id="c-avancar"' + (S.diasSel.length ? '' : ' disabled') + '>Avançar ›</button></div>';
    app.querySelectorAll('[data-dia]').forEach(function (b) {
      b.onclick = function () {
        var iso = b.getAttribute('data-dia'); var k = S.diasSel.indexOf(iso);
        if (k >= 0) S.diasSel.splice(k, 1); else S.diasSel.push(iso);
        S.diasSel.sort(); telaCalendario();
      };
    });
    document.getElementById('c-ant').onclick = function () { S.mesVis.m--; if (S.mesVis.m < 1) { S.mesVis.m = 12; S.mesVis.y--; } telaCalendario(); };
    document.getElementById('c-prox').onclick = function () { S.mesVis.m++; if (S.mesVis.m > 12) { S.mesVis.m = 1; S.mesVis.y++; } telaCalendario(); };
    document.getElementById('c-voltar').onclick = telaMenu;
    document.getElementById('c-avancar').onclick = function () {
      S.diasSel.forEach(function (iso) { if (!S.horarios[iso]) S.horarios[iso] = [{ hora: '', vagas: 1 }]; });
      Object.keys(S.horarios).forEach(function (iso) { if (S.diasSel.indexOf(iso) < 0) delete S.horarios[iso]; });
      telaHorarios();
    };
  }

  // ----- ABRIR VAGAS: passo 2 (horários e vagas de cada dia) -----
  function opcoesVagas(sel) {
    if (PAPEL === 'psicologa') return '<select data-campo="vagas">' + [1, 2].map(function (n) { return '<option value="' + n + '"' + (Number(sel) === n ? ' selected' : '') + '>' + n + ' vaga' + (n > 1 ? 's' : '') + '</option>'; }).join('') + '</select>';
    return '<input type="number" inputmode="numeric" min="1" max="30" data-campo="vagas" value="' + esc(sel) + '">';
  }
  function lerHorarios() {
    app.querySelectorAll('[data-diabox]').forEach(function (box) {
      var iso = box.getAttribute('data-diabox');
      S.horarios[iso] = Array.prototype.map.call(box.querySelectorAll('.linha-hora'), function (l) {
        return { hora: l.querySelector('[data-campo=hora]').value, vagas: l.querySelector('[data-campo=vagas]').value };
      });
    });
  }
  function telaHorarios() {
    var html = '<h2>Abrir vagas — 2. Horários e vagas</h2><p class="suave">Para cada dia, informe os horários e quantas vagas (' + (PAPEL === 'psicologa' ? '1 ou 2' : 'de 1 a 30') + ') há em cada um.</p>';
    if (S.diasSel.length > 1) html += '<button class="btn btn-sec btn-bloco" id="h-copiar" style="margin-bottom:12px">📋 Copiar os horários do 1º dia para todos</button>';
    S.diasSel.forEach(function (iso) {
      html += '<div class="cartao" data-diabox="' + iso + '"><div class="dia-cab"><h3 style="text-transform:capitalize">' + esc(fmtDia(iso)) + '</h3></div>' +
        '<div class="rotulos-hora"><span>Horário</span><span>Vagas</span><span></span></div>' +
        S.horarios[iso].map(function (h, i) {
          return '<div class="linha-hora"><input type="time" data-campo="hora" value="' + esc(h.hora) + '" step="300"><span>' + opcoesVagas(h.vagas) + '</span>' +
            '<button class="rm" data-rm="' + iso + '|' + i + '" aria-label="Tirar horário">×</button></div>';
        }).join('') +
        '<button class="btn btn-sec btn-peq" data-mais="' + iso + '">+ horário</button></div>';
    });
    html += '<div class="barra"><button class="btn btn-sec" id="h-voltar">‹ Dias</button><button class="btn btn-ok" id="h-abrir">Abrir vagas</button></div>';
    app.innerHTML = html;
    app.querySelectorAll('[data-mais]').forEach(function (b) { b.onclick = function () { lerHorarios(); S.horarios[b.getAttribute('data-mais')].push({ hora: '', vagas: 1 }); telaHorarios(); }; });
    app.querySelectorAll('[data-rm]').forEach(function (b) {
      b.onclick = function () {
        lerHorarios(); var p = b.getAttribute('data-rm').split('|'); var lista = S.horarios[p[0]];
        if (lista.length <= 1) { aviso('Cada dia precisa de ao menos um horário. Para tirar o dia, volte e desmarque-o.', 'alerta'); return; }
        lista.splice(Number(p[1]), 1); telaHorarios();
      };
    });
    var cp = document.getElementById('h-copiar');
    if (cp) cp.onclick = function () {
      lerHorarios(); var base = S.horarios[S.diasSel[0]];
      S.diasSel.slice(1).forEach(function (iso) { S.horarios[iso] = base.map(function (h) { return { hora: h.hora, vagas: h.vagas }; }); });
      telaHorarios(); aviso('Horários copiados para todos os dias.', 'ok');
    };
    document.getElementById('h-voltar').onclick = function () { lerHorarios(); telaCalendario(); };
    document.getElementById('h-abrir').onclick = confirmarAbrir;
  }
  function confirmarAbrir() {
    lerHorarios();
    var dias = [], erro = '', total = 0;
    S.diasSel.forEach(function (iso) {
      var vistos = {};
      var hs = S.horarios[iso].filter(function (h) { return h.hora || String(h.vagas) !== '1'; }).map(function (h) {
        var n = parseInt(h.vagas, 10);
        if (!erro && !/^\d{2}:\d{2}$/.test(h.hora)) erro = 'Preencha o horário em ' + fmtCurto(iso) + '.';
        if (!erro && !(n >= 1 && n <= MAX[PAPEL])) erro = 'As vagas vão de 1 a ' + MAX[PAPEL] + ' (' + fmtCurto(iso) + ' ' + h.hora + ').';
        if (!erro && vistos[h.hora]) erro = 'O horário ' + h.hora + ' está repetido em ' + fmtCurto(iso) + '.';
        vistos[h.hora] = 1; total += n || 0;
        return { hora: h.hora, vagas: n };
      });
      if (!erro && !hs.length) erro = 'Informe ao menos um horário em ' + fmtCurto(iso) + '.';
      hs.sort(function (a, b) { return a.hora.localeCompare(b.hora); });
      dias.push({ data: iso, horarios: hs });
    });
    if (erro) { aviso(erro, 'erro'); return; }
    var resumo = '<ul class="resumo">' + dias.map(function (d) { return '<li><b>' + fmtCurto(d.data) + '</b>: ' + d.horarios.map(function (h) { return h.hora + ' (' + h.vagas + ')'; }).join(', ') + '</li>'; }).join('') + '</ul>' +
      '<p class="suave">Total: ' + total + ' vaga(s). O escritório recebe o aviso no WhatsApp.</p>';
    janela({ titulo: 'Abrir estas vagas?', html: resumo, sim: 'Abrir vagas', cor: 'btn-ok' }).then(function (ok) {
      if (!ok) return;
      var btn = document.getElementById('h-abrir'); btn.disabled = true; btn.textContent = 'Abrindo…';
      api('vagas', { method: 'POST', body: { dias: dias } }).then(function (r) {
        app.innerHTML = '<div class="cartao centro"><div style="font-size:48px">✅</div><h2>Vagas abertas!</h2><ul class="resumo" style="text-align:left">' +
          r.abertas.map(function (a) { return '<li><b>' + fmtCurto(a.data) + '</b> ' + a.hora + ' — ' + a.vagas + ' vaga' + (a.vagas > 1 ? 's' : '') + '</li>'; }).join('') + '</ul>' +
          (r.whatsapp && r.whatsapp.ok ? '<p class="suave">O escritório foi avisado pelo WhatsApp.</p>' : '<p class="erro">As vagas foram abertas, mas não foi possível avisar pelo WhatsApp agora.</p>') +
          '<div class="menu"><button class="btn btn-ok" id="r-listar">📋 Ver vagas</button><button class="btn btn-sec" id="r-menu">Início</button></div></div>';
        document.getElementById('r-listar').onclick = telaListar;
        document.getElementById('r-menu').onclick = telaMenu;
      }).catch(function (e) { aviso(e.message, 'erro', 7000); btn.disabled = false; btn.textContent = 'Abrir vagas'; });
    });
  }

  // ----- LISTAR VAGAS -----
  function classePsi(t) { return /agendada/i.test(t) ? 'psi-ag' : /^Sem/i.test(t) ? 'psi-sem' : 'psi-ok'; }
  function telaListar() {
    app.innerHTML = '<div class="carregando">Carregando vagas…</div>';
    api('vagas').then(function (r) {
      S.vagas = r.vagas || [];
      var html = '<h2>Vagas a partir de hoje</h2>' +
        '<button class="btn btn-whats btn-bloco" id="l-whats">📲 Enviar vagas por WhatsApp</button>';
      if (!S.vagas.length) html += '<div class="vazio-lista">Nenhuma vaga aberta a partir de hoje.</div>';
      var dia = '';
      S.vagas.forEach(function (v) {
        if (v.data !== dia) { html += '<div class="dia-titulo">' + esc(fmtDia(v.data)) + '</div>'; dia = v.data; }
        html += '<div class="cartao vaga' + (v.livres ? '' : ' cheia') + '"><div class="vaga-cab"><div class="vaga-hora">' + esc(v.hora) + '</div><div>' +
          (v.livres ? '<span class="etq etq-livre">' + v.livres + ' livre' + (v.livres > 1 ? 's' : '') + '</span>' : '') +
          (v.ocupadas ? '<span class="etq etq-ocup">' + v.ocupadas + ' agendado' + (v.ocupadas > 1 ? 's' : '') + '</span>' : '') +
          (v.fechadas ? '<span class="etq etq-fech">' + v.fechadas + ' fechada' + (v.fechadas > 1 ? 's' : '') + '</span>' : '') +
          '</div></div>' +
          (v.agendados || []).map(function (a) {
            var dados = '<div>CPF: ' + esc(fmtCpf(a.cpf)) + '</div>';
            if (PAPEL === 'instrutor') {
              dados += '<div>CR: ' + esc(a.cr || '—') + '</div><div>Finalidade: <b>' + esc(a.finalidade || '—') + '</b></div>' +
                '<div>Armas: ' + esc((a.armas || []).join(', ') || '—') + '</div>' +
                '<div class="' + classePsi(a.situacaoPsi || '') + '">' + esc(a.situacaoPsi || '') + '</div>';
            }
            return '<div class="cliente"><div class="cliente-nome">👤 ' + esc(a.nome) + '</div><div class="cliente-dados">' + dados + '</div>' +
              (MOSTRAR_NAO_ATENDER ? '<button class="btn btn-perigo btn-peq" data-desm="' + a.id + '">Não será possível atender</button>' : '') + '</div>';
          }).join('') +
          (v.livres ? '<div style="margin-top:10px"><button class="btn btn-sec btn-peq" data-rem="' + v.id + '">🗑️ Remover vaga' + (PAPEL === 'instrutor' && v.livres > 1 ? 's' : '') + '</button></div>' : '') +
          '</div>';
      });
      html += '<div class="barra"><button class="btn btn-sec" id="l-menu">‹ Início</button><button class="btn btn-pri" id="l-abrir">➕ Abrir vagas</button></div>';
      app.innerHTML = html;
      document.getElementById('l-menu').onclick = telaMenu;
      document.getElementById('l-abrir').onclick = function () { S.diasSel = []; S.horarios = {}; S.mesVis = null; telaCalendario(); };
      document.getElementById('l-whats').onclick = enviarWhats;
      app.querySelectorAll('[data-rem]').forEach(function (b) { b.onclick = function () { removerVaga(Number(b.getAttribute('data-rem'))); }; });
      app.querySelectorAll('[data-desm]').forEach(function (b) { b.onclick = function () { desmarcar(Number(b.getAttribute('data-desm'))); }; });
    }).catch(function (e) { app.innerHTML = '<div class="cartao"><p class="erro">' + esc(e.message) + '</p><button class="btn btn-sec" id="l-menu2">Início</button></div>'; var b = document.getElementById('l-menu2'); if (b) b.onclick = telaMenu; });
  }
  function acharVaga(id) { return S.vagas.filter(function (v) { return v.id === id; })[0]; }
  function opcao(valor, titulo, detalhe) {
    return '<label class="opcao"><input type="radio" name="op-rem" value="' + esc(valor) + '"><span><b>' + esc(titulo) + '</b>' + (detalhe ? '<small>' + esc(detalhe) + '</small>' : '') + '</span></label>';
  }
  function escolhaRem(f) { var r = f.querySelector('input[name=op-rem]:checked'); return r ? { op: r.value } : { erro: 'Escolha uma opção.' }; }
  function removerVaga(id) {
    var v = acharVaga(id); if (!v) return;
    var p, quando = fmtDia(v.data) + ' às ' + v.hora;
    if (PAPEL === 'instrutor') {
      p = janela({ titulo: 'Remover vagas — ' + fmtCurto(v.data) + ' às ' + v.hora,
        html: '<p class="suave">Há ' + v.livres + ' vaga(s) livre(s) neste horário' + (v.ocupadas ? ' (os ' + v.ocupadas + ' clientes agendados continuam)' : '') + '.</p><label for="q-rem">Quantas vagas remover?</label><input type="number" inputmode="numeric" id="q-rem" min="1" max="' + v.livres + '" value="' + v.livres + '">',
        sim: 'Remover', cor: 'btn-perigo',
        coletar: function (f) { var n = parseInt(f.querySelector('#q-rem').value, 10); if (!(n >= 1 && n <= v.livres)) return { erro: 'Informe de 1 a ' + v.livres + '.' }; return { n: n }; } })
        .then(function (r) {
          if (!r) return false;
          return janela({ titulo: 'Confirmar remoção', html: '<p>Remover <b>' + r.n + ' vaga(s)</b> de ' + esc(fmtDia(v.data)) + ' às <b>' + v.hora + '</b>?</p>', sim: 'Sim, remover', cor: 'btn-perigo' }).then(function (ok) { return ok ? { quantidade: r.n } : false; });
        });
    } else if (v.ocupadas > 0) {
      // Psicóloga: 1 vaga livre + cliente agendado -> só a vaga livre, ou a vaga e o cliente ("não será possível atender")
      var nomes = (v.agendados || []).map(function (a) { return a.nome; }).join(', ');
      var umCli = (v.agendados || []).length === 1;
      p = janela({ titulo: 'Remover vaga — ' + fmtCurto(v.data) + ' às ' + v.hora,
        html: '<p>Neste horário há <b>' + v.livres + ' vaga livre</b> e <b>' + v.ocupadas + ' cliente' + (umCli ? '' : 's') + ' agendado' + (umCli ? '' : 's') + '</b> (' + esc(nomes) + '). O que deseja fazer?</p>' +
          opcao('livre', 'Remover só a vaga livre', nomes + (umCli ? ' continua agendado(a).' : ' continuam agendados.')) +
          opcao('tudo', 'Remover a vaga e informar que não será possível atender ' + nomes, (umCli ? 'O cliente será desmarcado' : 'Os clientes serão desmarcados') + ', o horário sai da agenda e o escritório será avisado no WhatsApp para reagendar.'),
        sim: 'Remover', cor: 'btn-perigo', coletar: escolhaRem })
        .then(function (r) { return !r ? false : r.op === 'tudo' ? { desmarcarClientes: true } : { quantidade: v.livres }; });
    } else if (v.livres > 1) {
      // Psicóloga: 2 vagas livres -> remover 1 ou as 2
      p = janela({ titulo: 'Remover vaga — ' + fmtCurto(v.data) + ' às ' + v.hora,
        html: '<p>Há <b>' + v.livres + ' vagas livres</b> em ' + esc(quando) + '. Quantas deseja remover?</p>' +
          opcao('1', 'Remover apenas 1 vaga', 'Fica ' + (v.livres - 1) + ' vaga livre neste horário.') +
          opcao(String(v.livres), 'Remover as ' + v.livres + ' vagas', 'O horário sai da agenda.'),
        sim: 'Remover', cor: 'btn-perigo', coletar: escolhaRem })
        .then(function (r) { return r ? { quantidade: Number(r.op) } : false; });
    } else {
      p = janela({ titulo: 'Remover vaga?', html: '<p>Remover a vaga livre de ' + esc(fmtDia(v.data)) + ' às <b>' + v.hora + '</b>?</p>', sim: 'Sim, remover', cor: 'btn-perigo' })
        .then(function (ok) { return ok ? { quantidade: v.livres } : false; });
    }
    p.then(function (corpo) {
      if (!corpo) return;
      api('vagas/' + id + '/remover', { method: 'POST', body: corpo }).then(function (r) {
        if (r.desmarcados) aviso(r.whatsapp && r.whatsapp.ok ? 'Vaga removida e cliente desmarcado. O escritório foi avisado.' : 'Vaga removida e cliente desmarcado, mas não foi possível avisar pelo WhatsApp agora.', r.whatsapp && r.whatsapp.ok ? 'ok' : 'alerta', 6000);
        else aviso(r.removidas > 1 ? r.removidas + ' vagas removidas.' : 'Vaga removida.', 'ok');
        telaListar();
      }).catch(function (e) { aviso(e.message, 'erro', 7000); });
    });
  }
  function desmarcar(agId) {
    var v = null, a = null;
    S.vagas.forEach(function (x) { (x.agendados || []).forEach(function (y) { if (y.id === agId) { v = x; a = y; } }); });
    if (!a) return;
    janela({ titulo: 'Não será possível atender?', html: '<p>Confirmar que você <b>não poderá atender ' + esc(a.nome) + '</b> em ' + esc(fmtDia(v.data)) + ' às <b>' + v.hora + '</b>?</p><p class="suave">O cliente será desmarcado, este lugar será fechado e o escritório será avisado no WhatsApp para reagendar.</p>', sim: 'Sim, desmarcar', cor: 'btn-perigo' })
      .then(function (ok) {
        if (!ok) return;
        api('agendamentos/' + agId + '/desmarcar', { method: 'POST' }).then(function (r) {
          aviso(r.whatsapp && r.whatsapp.ok ? 'Cliente desmarcado. O escritório foi avisado.' : 'Cliente desmarcado, mas não foi possível avisar pelo WhatsApp agora.', r.whatsapp && r.whatsapp.ok ? 'ok' : 'alerta', 6000);
          telaListar();
        }).catch(function (e) { aviso(e.message, 'erro', 7000); });
      });
  }
  function enviarWhats() {
    var n = S.vagas.reduce(function (t, v) { return t + (v.agendados || []).length; }, 0);
    janela({ titulo: 'Enviar vagas por WhatsApp?', html: '<p>Enviar para o seu WhatsApp a relação das vagas preenchidas a partir de hoje' + (n ? ' (<b>' + n + ' cliente(s)</b>)' : '') + ', com as informações dos clientes?</p>', sim: 'Enviar', cor: 'btn-whats' })
      .then(function (ok) {
        if (!ok) return;
        var b = document.getElementById('l-whats'); if (b) { b.disabled = true; b.textContent = 'Enviando…'; }
        api('enviar-lista', { method: 'POST' }).then(function () { aviso('Lista enviada pelo WhatsApp!', 'ok'); })
          .catch(function (e) { aviso(e.message, 'erro', 7000); })
          .then(function () { if (b) { b.disabled = false; b.textContent = '📲 Enviar vagas por WhatsApp'; } });
      });
  }

  // ---------- início ----------
  if (!PAPEL) { cabecalho(); telaEscolha(); return; }
  try { var salvo = JSON.parse(localStorage.getItem(chave) || 'null'); if (salvo && salvo.token) { S.token = salvo.token; S.nome = salvo.nome || ''; } } catch (e) {}
  cabecalho();
  if (!S.token) { telaLogin(''); return; }
  app.innerHTML = '<div class="carregando">Carregando…</div>';
  api('eu').then(function (r) { S.nome = r.nome; cabecalho(); telaMenu(); }).catch(function (e) {
    if (!S.token) return; // sessão expirada: sair() já mostrou o login
    app.innerHTML = '<div class="cartao"><p class="erro">' + esc(e.message) + '</p><button class="btn btn-pri" onclick="location.reload()">Tentar de novo</button></div>';
  });
})();
