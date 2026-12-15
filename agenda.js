// ============================================================
// AGENDA DE AVALIAÇÕES — Psicóloga e Instrutor de Tiro
//  - Páginas externas (agenda.prbelico.com.br/psicologa e /instrutor) com login e senha próprios
//    (sem conta Microsoft). A psicóloga/instrutor abre e lista vagas, remove vagas,
//    desmarca clientes e envia a lista de agendados por WhatsApp.
//  - O CAC Gestão (login Microsoft) agenda os clientes nas vagas, desmarca e vê o histórico.
//  - Tudo fica no SQLite do gateway e cada operação vai para o histórico (agenda_historico).
// ============================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ---- Configuração (fácil de trocar) ----
const CFG = {
  grupo: 'P&R - Informativos',                       // grupo que recebe os avisos
  telefones: { psicologa: '5554 9649-0019', instrutor: '5554 9328-8334' }, // "Enviar vagas por WhatsApp"
  maxVagas: { psicologa: 2, instrutor: 30 },          // vagas por horário
  nome: { psicologa: 'Psicóloga', instrutor: 'Instrutor de Tiro' },
  artigo: { psicologa: 'A psicóloga', instrutor: 'O instrutor de tiro' },
  emoji: { psicologa: '🧠', instrutor: '🎯' },
  finalidades: ['Aquisição', 'Concessão de CR', 'Renovação de CRAF', 'Transferência'],
  armas: ['Carabina/Fuzil/Rifle', 'Espingarda', 'Pistola', 'Revólver'],
  antecedenciaDias: 4,   // V6.26: agendar com no mínimo 4 dias de antecedência, contando hoje (hoje = 1º dia)
  tokenHoras: 12,
  tentativas: 8, janelaTentativasMin: 15,
};
const PAPEIS = ['psicologa', 'instrutor'];
const TZ = 'America/Sao_Paulo';
const DIAS_SEM = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

class ErroAgenda extends Error { constructor(msg, status, extra) { super(msg); this.status = status || 400; this.extra = extra || null; } }

// ---- Datas (sempre no horário de Brasília) ----
function hojeISO(agoraMs) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(agoraMs));
}
function somarDias(iso, n) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
// Primeira data em que a equipe pode agendar um cliente
function primeiraDataAgendavel(agoraMs) { return somarDias(hojeISO(agoraMs), CFG.antecedenciaDias - 1); }
function horaAgora(agoraMs) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(agoraMs));
}
function fmtData(iso, comAno) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  if (!y) return String(iso || '');
  const sem = DIAS_SEM[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}${comAno ? '/' + y : ''} (${sem})`;
}
function fmtDataSimples(iso) {
  const [y, m, d] = String(iso || '').slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : String(iso || '');
}
function fmtCpf(cpf) {
  const d = String(cpf || '').replace(/\D/g, '');
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : String(cpf || '');
}
const dataValida = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));
const horaValida = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

// ---- Senha (scrypt) ----
function hashSenha(senha, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(senha), salt, 64).toString('hex');
  return { hash, salt };
}
function senhaConfere(senha, hash, salt) {
  if (!hash || !salt) return false;
  const a = Buffer.from(hashSenha(senha, salt).hash, 'hex');
  const b = Buffer.from(String(hash), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function criarAgenda(deps) {
  const db = deps.db;                    // conexão better-sqlite3
  const wa = deps.wa;                    // { enviarParaGrupo, sendText, resolverNumero }
  const aoEnviarWhats = deps.aoEnviarWhats || (() => {});  // grava a mensagem enviada na central
  const aoMudar = deps.aoMudar || (() => {});              // avisa o Gestão (socket)
  const agora = deps.agora || (() => Date.now());
  const dataDir = deps.dataDir || path.join(__dirname, 'data');
  // V6.21: cadastro de clientes do Gestão (para o celular do lembrete) e pausa entre um lembrete e outro
  const buscarClientes = deps.buscarClientes || (async () => []);
  const pausaEnvioMs = deps.pausaEnvioMs != null ? deps.pausaEnvioMs : 4000;

  db.exec(`
    CREATE TABLE IF NOT EXISTS agenda_usuarios (
      usuario TEXT PRIMARY KEY, papel TEXT, nome TEXT, senha_hash TEXT, salt TEXT,
      ativo INTEGER DEFAULT 1, criado_em INTEGER, alterado_em INTEGER, alterado_por TEXT
    );
    CREATE TABLE IF NOT EXISTS agenda_vagas (
      id INTEGER PRIMARY KEY AUTOINCREMENT, papel TEXT, data TEXT, hora TEXT,
      capacidade INTEGER DEFAULT 0, fechadas INTEGER DEFAULT 0,
      criado_por TEXT, criado_em INTEGER, removida INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_agenda_vagas ON agenda_vagas(papel, data);
    CREATE TABLE IF NOT EXISTS agenda_agendamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, vaga_id INTEGER, cliente_id TEXT, nome TEXT, cpf TEXT, cr TEXT,
      finalidade TEXT, armas TEXT, psi_validade TEXT, agendado_por TEXT, agendado_em INTEGER,
      status TEXT DEFAULT 'ativo', motivo TEXT, alterado_por TEXT, alterado_em INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_agenda_ag_vaga ON agenda_agendamentos(vaga_id);
    CREATE INDEX IF NOT EXISTS idx_agenda_ag_cliente ON agenda_agendamentos(cliente_id);
    CREATE TABLE IF NOT EXISTS agenda_historico (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, papel TEXT, quem TEXT, origem TEXT, acao TEXT, detalhes TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_agenda_hist_ts ON agenda_historico(ts);
  `);

  // V6.16: celular de cada acesso (para onde vão os WhatsApps do profissional) e configurações (modelo de mensagem)
  try {
    const cols = db.prepare(`PRAGMA table_info(agenda_usuarios)`).all().map(c => c.name);
    if (!cols.includes('celular')) db.exec(`ALTER TABLE agenda_usuarios ADD COLUMN celular TEXT`);
  } catch (e) { console.error('[agenda] coluna celular:', e.message); }
  db.exec(`CREATE TABLE IF NOT EXISTS agenda_config (chave TEXT PRIMARY KEY, valor TEXT, alterado_em INTEGER, alterado_por TEXT)`);
  // V6.21: lembrete 1 dia antes (enviado ao cliente) e a resposta dele (confirmado / não vai)
  try {
    const cols = db.prepare(`PRAGMA table_info(agenda_agendamentos)`).all().map(c => c.name);
    [['lembrete_em', 'INTEGER'], ['lembrete_fone', 'TEXT'], ['lembrete_jid', 'TEXT'], ['lembrete_erro', 'TEXT'], ['lembrete_tentativas', 'INTEGER DEFAULT 0'],
     ['confirmacao', 'TEXT'], ['confirmacao_em', 'INTEGER'], ['confirmacao_texto', 'TEXT']]
      .forEach(([c, tipo]) => { if (!cols.includes(c)) db.exec(`ALTER TABLE agenda_agendamentos ADD COLUMN ${c} ${tipo}`); });
  } catch (e) { console.error('[agenda] colunas do lembrete:', e.message); }

  // ---- Segredo das sessões ----
  let segredo = process.env.AGENDA_SECRET || '';
  if (!segredo) {
    const arq = path.join(dataDir, 'agenda-secret');
    try { segredo = fs.readFileSync(arq, 'utf8').trim(); } catch (e) {}
    if (!segredo) {
      segredo = crypto.randomBytes(32).toString('hex');
      try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(arq, segredo); } catch (e) {}
    }
  }
  const b64 = (s) => Buffer.from(s).toString('base64url');
  const assinar = (s) => crypto.createHmac('sha256', segredo).update(s).digest('base64url');

  // ---- Histórico ----
  function registrar(papel, quem, origem, acao, detalhes) {
    db.prepare(`INSERT INTO agenda_historico (ts, papel, quem, origem, acao, detalhes) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(agora(), papel || null, quem || null, origem || null, acao, detalhes ? JSON.stringify(detalhes) : null);
  }
  function historico(papel, limite) {
    const lim = Math.min(2000, Math.max(1, Number(limite) || 500));
    const rows = papel
      ? db.prepare(`SELECT * FROM agenda_historico WHERE papel = ? ORDER BY ts DESC, id DESC LIMIT ?`).all(papel, lim)
      : db.prepare(`SELECT * FROM agenda_historico ORDER BY ts DESC, id DESC LIMIT ?`).all(lim);
    return rows.map(r => ({ ...r, detalhes: r.detalhes ? JSON.parse(r.detalhes) : null }));
  }

  // ---- Usuários (criados no Gestão por um admin) ----
  function listarUsuarios() {
    return db.prepare(`SELECT usuario, papel, nome, celular, ativo, criado_em, alterado_em, alterado_por FROM agenda_usuarios ORDER BY papel, usuario`).all();
  }
  function salvarUsuario(dados, quem) {
    const usuario = String(dados.usuario || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,30}$/.test(usuario)) throw new ErroAgenda('Login inválido: use de 3 a 30 letras minúsculas, números, ponto, traço ou sublinhado (sem espaço).');
    const existente = db.prepare(`SELECT * FROM agenda_usuarios WHERE usuario = ?`).get(usuario);
    const papel = dados.papel || (existente && existente.papel);
    if (!PAPEIS.includes(papel)) throw new ErroAgenda('Escolha se o acesso é da Psicóloga ou do Instrutor de Tiro.');
    const nome = String(dados.nome != null ? dados.nome : (existente && existente.nome) || '').trim().slice(0, 80);
    const ativo = dados.ativo === undefined ? (existente ? existente.ativo : 1) : (dados.ativo ? 1 : 0);
    const senha = dados.senha != null ? String(dados.senha) : '';
    // Celular (WhatsApp) do profissional: só dígitos; vazio = sem celular
    let celular = existente ? (existente.celular || '') : '';
    if (dados.celular !== undefined) {
      celular = String(dados.celular || '').replace(/\D/g, '');
      if (celular && !(celular.length >= 10 && celular.length <= 13)) throw new ErroAgenda('Celular inválido: informe o DDD e o número (ex.: 54 99999-9999).');
    }
    if (!existente && !senha) throw new ErroAgenda('Informe a senha do novo acesso.');
    if (senha && senha.length < 6) throw new ErroAgenda('A senha precisa ter pelo menos 6 caracteres.');
    const t = agora();
    const mudancas = [];
    if (!existente) {
      const { hash, salt } = hashSenha(senha);
      db.prepare(`INSERT INTO agenda_usuarios (usuario, papel, nome, senha_hash, salt, ativo, criado_em, alterado_em, alterado_por, celular) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(usuario, papel, nome, hash, salt, ativo, t, t, quem || null, celular || null);
      registrar(papel, quem, 'gestao', 'Acesso criado', { usuario, nome, ...(celular ? { celular } : {}) });
    } else {
      let hash = existente.senha_hash, salt = existente.salt;
      if (senha) { ({ hash, salt } = hashSenha(senha)); mudancas.push('senha trocada'); }
      if (papel !== existente.papel) mudancas.push(`papel: ${existente.papel} → ${papel}`);
      if (nome !== (existente.nome || '')) mudancas.push(`nome: ${existente.nome || '—'} → ${nome || '—'}`);
      if (ativo !== existente.ativo) mudancas.push(ativo ? 'reativado' : 'desativado');
      if (celular !== (existente.celular || '')) mudancas.push(`celular: ${existente.celular || '—'} → ${celular || '—'}`);
      // alterado_em muda -> sessões abertas deixam de valer (troca de senha / desativação)
      const invalida = !!senha || ativo !== existente.ativo || papel !== existente.papel;
      db.prepare(`UPDATE agenda_usuarios SET papel = ?, nome = ?, senha_hash = ?, salt = ?, ativo = ?, alterado_em = ?, alterado_por = ?, celular = ? WHERE usuario = ?`)
        .run(papel, nome, hash, salt, ativo, invalida ? t : existente.alterado_em, quem || null, celular || null, usuario);
      registrar(papel, quem, 'gestao', 'Acesso alterado', { usuario, mudancas });
    }
    return listarUsuarios().find(u => u.usuario === usuario);
  }

  // ---- Login e sessão ----
  const tentativas = new Map(); // chave -> { n, ate }
  function bloqueado(chave) {
    const t = tentativas.get(chave);
    if (!t) return false;
    if (t.ate < agora()) { tentativas.delete(chave); return false; }
    return t.n >= CFG.tentativas;
  }
  function falhou(chave) {
    const t = tentativas.get(chave);
    if (!t || t.ate < agora()) tentativas.set(chave, { n: 1, ate: agora() + CFG.janelaTentativasMin * 60000 });
    else t.n++;
  }
  function login(usuario, senha, ip, papelDaPagina) {
    usuario = String(usuario || '').trim().toLowerCase();
    const kIp = 'ip:' + (ip || '?'), kUs = 'us:' + usuario;
    if (bloqueado(kIp) || bloqueado(kUs)) {
      registrar(papelDaPagina || null, usuario || '?', 'agenda', 'Login bloqueado (muitas tentativas)', { ip });
      throw new ErroAgenda(`Muitas tentativas. Aguarde ${CFG.janelaTentativasMin} minutos e tente de novo.`, 429);
    }
    const u = usuario ? db.prepare(`SELECT * FROM agenda_usuarios WHERE usuario = ?`).get(usuario) : null;
    if (!u || !u.ativo || !senhaConfere(senha, u.senha_hash, u.salt)) {
      falhou(kIp); falhou(kUs);
      registrar(u ? u.papel : (papelDaPagina || null), usuario || '?', 'agenda', 'Login recusado', { ip, motivo: !u ? 'usuário não existe' : (!u.ativo ? 'acesso desativado' : 'senha errada') });
      throw new ErroAgenda('Login ou senha incorretos.', 401);
    }
    if (papelDaPagina && PAPEIS.includes(papelDaPagina) && papelDaPagina !== u.papel) {
      registrar(u.papel, usuario, 'agenda', 'Login recusado', { ip, motivo: 'link do outro profissional' });
      throw new ErroAgenda(`Este login é da agenda ${u.papel === 'psicologa' ? 'da Psicóloga' : 'do Instrutor de Tiro'}. Use o link certo.`, 403);
    }
    tentativas.delete(kUs);
    const payload = b64(JSON.stringify({ u: u.usuario, p: u.papel, v: u.alterado_em, exp: agora() + CFG.tokenHoras * 3600000 }));
    registrar(u.papel, u.usuario, 'agenda', 'Login', { ip });
    return { token: payload + '.' + assinar(payload), papel: u.papel, nome: u.nome || u.usuario, usuario: u.usuario };
  }
  function verificarToken(token) {
    const [payload, sig] = String(token || '').split('.');
    if (!payload || !sig) throw new ErroAgenda('Sessão inválida. Entre de novo.', 401);
    const esperado = assinar(payload);
    if (sig.length !== esperado.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(esperado))) throw new ErroAgenda('Sessão inválida. Entre de novo.', 401);
    let d; try { d = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch (e) { throw new ErroAgenda('Sessão inválida. Entre de novo.', 401); }
    if (!d.exp || d.exp < agora()) throw new ErroAgenda('Sua sessão expirou. Entre de novo.', 401);
    const u = db.prepare(`SELECT * FROM agenda_usuarios WHERE usuario = ?`).get(d.u);
    if (!u || !u.ativo || u.papel !== d.p || Number(u.alterado_em) !== Number(d.v)) throw new ErroAgenda('Sua sessão expirou. Entre de novo.', 401);
    return { usuario: u.usuario, papel: u.papel, nome: u.nome || u.usuario };
  }

  // ---- Vagas ----
  const ativosDaVaga = (vagaId) => db.prepare(`SELECT COUNT(*) AS n FROM agenda_agendamentos WHERE vaga_id = ? AND status = 'ativo'`).get(vagaId).n;
  function montarVaga(v, comAgendados) {
    const ocupadas = ativosDaVaga(v.id);
    const out = { id: v.id, papel: v.papel, data: v.data, hora: v.hora, capacidade: v.capacidade, fechadas: v.fechadas || 0, ocupadas, livres: Math.max(0, v.capacidade - (v.fechadas || 0) - ocupadas) };
    if (comAgendados) {
      out.agendados = db.prepare(`SELECT * FROM agenda_agendamentos WHERE vaga_id = ? AND status = 'ativo' ORDER BY agendado_em`).all(v.id).map(a => montarAgendamento(a, v));
    }
    return out;
  }
  // Situação da avaliação psicológica (mostrada ao instrutor), calculada na hora
  function situacaoPsi(a) {
    const hoje = hojeISO(agora());
    if (a.cliente_id) {
      const ps = db.prepare(`SELECT v.data, v.hora, v.criado_por FROM agenda_agendamentos a JOIN agenda_vagas v ON v.id = a.vaga_id
        WHERE a.cliente_id = ? AND a.status = 'ativo' AND v.papel = 'psicologa' AND v.removida = 0 AND v.data >= ? ORDER BY v.data, v.hora LIMIT 1`).get(String(a.cliente_id), hoje);
      if (ps) return `Avaliação Psicológica agendada para ${fmtDataSimples(ps.data)} ${ps.hora}${ps.criado_por ? ` com a psicóloga ${ps.criado_por}` : ''}`;
    }
    const val = String(a.psi_validade || '').slice(0, 10);
    if (dataValida(val) && val >= hoje) return `Avaliação Psicológica ${fmtDataSimples(val)}`;
    return 'Sem avaliação psicológica válida';
  }
  function montarAgendamento(a, v) {
    const out = {
      id: a.id, vagaId: a.vaga_id, clienteId: a.cliente_id, nome: a.nome, cpf: a.cpf, cr: a.cr,
      finalidade: a.finalidade, armas: a.armas ? JSON.parse(a.armas) : [],
      agendadoPor: a.agendado_por, agendadoEm: a.agendado_em, status: a.status, motivo: a.motivo,
      alteradoPor: a.alterado_por, alteradoEm: a.alterado_em,
      lembreteEm: a.lembrete_em || null, lembreteErro: a.lembrete_erro || null, lembreteTentativas: a.lembrete_tentativas || 0,
      confirmacao: a.confirmacao || null, confirmacaoEm: a.confirmacao_em || null, confirmacaoTexto: a.confirmacao_texto || null,
    };
    if (v) { out.papel = v.papel; out.data = v.data; out.hora = v.hora; }
    if ((v && v.papel) === 'instrutor') out.situacaoPsi = situacaoPsi(a);
    return out;
  }
  function getVaga(id) { return db.prepare(`SELECT * FROM agenda_vagas WHERE id = ?`).get(Number(id)); }

  // Lista de vagas (de hoje em diante). soLivres: só as que ainda têm lugar (e, se for hoje, horário que não passou).
  function listarVagas(papel, opts) {
    opts = opts || {};
    if (!PAPEIS.includes(papel)) throw new ErroAgenda('Agenda inválida.');
    const hoje = hojeISO(agora());
    const rows = db.prepare(`SELECT * FROM agenda_vagas WHERE papel = ? AND removida = 0 AND data >= ? ORDER BY data, hora`).all(papel, hoje);
    let lista = rows.map(v => montarVaga(v, !!opts.comAgendados));
    if (opts.soLivres) {
      const hora = horaAgora(agora());
      lista = lista.filter(v => v.livres > 0 && !(v.data === hoje && v.hora <= hora));
    } else {
      lista = lista.filter(v => v.capacidade - v.fechadas > 0 || v.ocupadas > 0);
    }
    return lista;
  }

  // Linha "Psicóloga: *Fulana*" com o nome cadastrado no acesso
  const linhaProf = (papel, quem) => (quem ? `${CFG.nome[papel]}: *${quem}*` : null);
  const artigoNome = (papel, quem) => `${CFG.artigo[papel]}${quem ? ` *${quem}*` : ''}`;

  async function avisarGrupo(papel, quem, texto) {
    try {
      const enviado = await wa.enviarParaGrupo(CFG.grupo, texto);
      try { aoEnviarWhats(enviado); } catch (e) {}
      return { ok: true };
    } catch (e) {
      registrar(papel, quem, 'sistema', 'Falha ao enviar WhatsApp ao grupo', { erro: e.message, texto });
      return { ok: false, erro: e.message };
    }
  }

  async function abrirVagas(papel, dias, quem) {
    if (!PAPEIS.includes(papel)) throw new ErroAgenda('Agenda inválida.');
    const max = CFG.maxVagas[papel];
    const hoje = hojeISO(agora());
    if (!Array.isArray(dias) || !dias.length) throw new ErroAgenda('Escolha ao menos um dia.');
    // Valida tudo antes de gravar
    const itens = [];
    for (const d of dias) {
      if (!dataValida(d && d.data)) throw new ErroAgenda('Data inválida.');
      if (d.data < hoje) throw new ErroAgenda(`O dia ${fmtDataSimples(d.data)} já passou.`);
      const hs = Array.isArray(d.horarios) ? d.horarios : [];
      if (!hs.length) throw new ErroAgenda(`Informe ao menos um horário para ${fmtDataSimples(d.data)}.`);
      const vistos = new Set();
      for (const h of hs) {
        if (!horaValida(h && h.hora)) throw new ErroAgenda(`Horário inválido em ${fmtDataSimples(d.data)}.`);
        const n = parseInt(h.vagas, 10);
        if (!(n >= 1 && n <= max)) throw new ErroAgenda(`Cada horário pode ter de 1 a ${max} vaga(s).`);
        if (vistos.has(h.hora)) throw new ErroAgenda(`O horário ${h.hora} foi repetido em ${fmtDataSimples(d.data)}.`);
        vistos.add(h.hora);
        itens.push({ data: d.data, hora: h.hora, vagas: n });
      }
    }
    const abertas = [];
    const gravar = db.transaction(() => {
      for (const it of itens) {
        const ex = db.prepare(`SELECT * FROM agenda_vagas WHERE papel = ? AND data = ? AND hora = ? AND removida = 0`).get(papel, it.data, it.hora);
        if (ex) {
          // Soma no horário que já existe, sem passar do máximo de lugares em uso (livres + agendados)
          const emUso = ex.capacidade - (ex.fechadas || 0);
          const add = Math.max(0, Math.min(it.vagas, max - emUso));
          if (add > 0) {
            db.prepare(`UPDATE agenda_vagas SET capacidade = capacidade + ? WHERE id = ?`).run(add, ex.id);
            abertas.push({ data: it.data, hora: it.hora, vagas: add, id: ex.id });
          }
        } else {
          const r = db.prepare(`INSERT INTO agenda_vagas (papel, data, hora, capacidade, fechadas, criado_por, criado_em, removida) VALUES (?, ?, ?, ?, 0, ?, ?, 0)`)
            .run(papel, it.data, it.hora, it.vagas, quem || null, agora());
          abertas.push({ data: it.data, hora: it.hora, vagas: it.vagas, id: Number(r.lastInsertRowid) });
        }
      }
    });
    gravar();
    if (!abertas.length) throw new ErroAgenda(`Esses horários já estão com o máximo de ${max} vaga(s).`);
    abertas.sort((a, b) => (a.data + a.hora).localeCompare(b.data + b.hora));
    registrar(papel, quem, 'agenda', 'Vagas abertas', { vagas: abertas.map(({ data, hora, vagas }) => ({ data, hora, vagas })) });
    const porDia = {};
    abertas.forEach(a => (porDia[a.data] = porDia[a.data] || []).push(a));
    const linhas = [`${CFG.emoji[papel]} *${CFG.nome[papel].toUpperCase()} — VAGAS ABERTAS*`, linhaProf(papel, quem), ''].filter(l => l !== null);
    Object.keys(porDia).sort().forEach(d => {
      linhas.push(`📅 *${fmtData(d)}*`);
      porDia[d].forEach(a => linhas.push(`   ${a.hora} — ${a.vagas} vaga${a.vagas > 1 ? 's' : ''}`));
    });
    const total = abertas.reduce((n, a) => n + a.vagas, 0);
    linhas.push('', `Total: ${total} vaga${total > 1 ? 's' : ''}. Agende pelo Gestão (Agendar Avaliações).`);
    const whatsapp = await avisarGrupo(papel, quem, linhas.join('\n'));
    aoMudar({ tipo: 'vagas-abertas', papel });
    return { abertas, whatsapp };
  }

  function removerVaga(papel, vagaId, quantidade, quem) {
    const v = getVaga(vagaId);
    if (!v || v.papel !== papel || v.removida) throw new ErroAgenda('Vaga não encontrada.', 404);
    const info = montarVaga(v);
    if (info.livres < 1) throw new ErroAgenda('Não há vaga livre neste horário. Para tirar um cliente agendado, use "Não será possível atender".');
    const q = papel === 'psicologa' && (quantidade == null || quantidade === '') ? info.livres : parseInt(quantidade, 10);
    if (!(q >= 1 && q <= info.livres)) throw new ErroAgenda(`Informe de 1 a ${info.livres} vaga(s) para remover.`);
    const novaCap = v.capacidade - q;
    const tudo = info.ocupadas === 0 && novaCap - (v.fechadas || 0) <= 0;
    db.prepare(`UPDATE agenda_vagas SET capacidade = ?, removida = ? WHERE id = ?`).run(novaCap, tudo ? 1 : 0, v.id);
    registrar(papel, quem, 'agenda', 'Vaga removida', { data: v.data, hora: v.hora, removidas: q, restam: Math.max(0, novaCap - (v.fechadas || 0) - info.ocupadas) });
    aoMudar({ tipo: 'vaga-removida', papel });
    return { removidas: q, horarioRemovido: tudo };
  }

  // Remove o horário inteiro: tira as vagas livres e desmarca os clientes agendados
  // ("não será possível atender" — os lugares fecham e o escritório é avisado).
  async function removerHorarioComClientes(papel, vagaId, quem) {
    const v = getVaga(vagaId);
    if (!v || v.papel !== papel || v.removida) throw new ErroAgenda('Vaga não encontrada.', 404);
    const ags = db.prepare(`SELECT * FROM agenda_agendamentos WHERE vaga_id = ? AND status = 'ativo' ORDER BY agendado_em`).all(v.id);
    const info = montarVaga(v);
    const t = agora();
    db.transaction(() => {
      for (const a of ags) db.prepare(`UPDATE agenda_agendamentos SET status = 'desmarcado', motivo = 'profissional', alterado_por = ?, alterado_em = ? WHERE id = ?`).run(quem || null, t, a.id);
      db.prepare(`UPDATE agenda_vagas SET capacidade = ?, fechadas = COALESCE(fechadas, 0) + ?, removida = 1 WHERE id = ?`).run(v.capacidade - info.livres, ags.length, v.id);
    })();
    registrar(papel, quem, 'agenda', 'Vaga removida', { data: v.data, hora: v.hora, removidas: info.livres, restam: 0, clientesDesmarcados: ags.length });
    ags.forEach(a => registrar(papel, quem, 'agenda', 'Não poderá atender (cliente desmarcado)', { agendamentoId: a.id, cliente: a.nome, cpf: a.cpf, clienteId: a.cliente_id, data: v.data, hora: v.hora, vagaRemovida: true }));
    let whatsapp = null;
    if (ags.length) {
      const nomes = ags.map(a => `*${a.nome || 'cliente'}*${a.cpf ? ` (CPF ${fmtCpf(a.cpf)})` : ''}`);
      const texto = [`⚠️ *${CFG.nome[papel].toUpperCase()} — VAGA REMOVIDA / NÃO PODERÁ ATENDER*`, '',
        `${artigoNome(papel, quem)} removeu o horário de ${fmtData(v.data)} às ${v.hora} e não poderá atender ${nomes.join(', ')}.`,
        '', `O agendamento foi desmarcado. Favor reagendar ${ags.length > 1 ? 'os clientes' : 'o cliente'}.`].join('\n');
      whatsapp = await avisarGrupo(papel, quem, texto);
    }
    ags.forEach(a => aoMudar({ tipo: 'desmarcado-profissional', papel, profissional: quem || '', agendamentoId: a.id, clienteId: a.cliente_id, nome: a.nome, data: v.data, hora: v.hora }));
    aoMudar({ tipo: 'vaga-removida', papel });
    return { removidas: info.livres, desmarcados: ags.length, horarioRemovido: true, whatsapp };
  }

  // A psicóloga/instrutor não poderá atender: o cliente sai e o lugar FECHA.
  async function desmarcarProfissional(papel, agId, quem) {
    const a = db.prepare(`SELECT * FROM agenda_agendamentos WHERE id = ?`).get(Number(agId));
    const v = a && getVaga(a.vaga_id);
    if (!a || !v || v.papel !== papel) throw new ErroAgenda('Agendamento não encontrado.', 404);
    if (a.status !== 'ativo') throw new ErroAgenda('Este agendamento já foi desmarcado.');
    const t = agora();
    db.transaction(() => {
      db.prepare(`UPDATE agenda_agendamentos SET status = 'desmarcado', motivo = 'profissional', alterado_por = ?, alterado_em = ? WHERE id = ?`).run(quem || null, t, a.id);
      db.prepare(`UPDATE agenda_vagas SET fechadas = COALESCE(fechadas, 0) + 1 WHERE id = ?`).run(v.id);
    })();
    registrar(papel, quem, 'agenda', 'Não poderá atender (cliente desmarcado)', { agendamentoId: a.id, cliente: a.nome, cpf: a.cpf, clienteId: a.cliente_id, data: v.data, hora: v.hora });
    const texto = [`⚠️ *${CFG.nome[papel].toUpperCase()} — NÃO PODERÁ ATENDER*`, '',
      `${artigoNome(papel, quem)} não poderá atender *${a.nome || 'cliente'}*${a.cpf ? ` (CPF ${fmtCpf(a.cpf)})` : ''} em ${fmtData(v.data)} às ${v.hora}.`,
      '', 'O agendamento foi desmarcado. Favor reagendar o cliente.'].join('\n');
    const whatsapp = await avisarGrupo(papel, quem, texto);
    aoMudar({ tipo: 'desmarcado-profissional', papel, profissional: quem || '', agendamentoId: a.id, clienteId: a.cliente_id, nome: a.nome, data: v.data, hora: v.hora });
    return { ok: true, whatsapp };
  }

  // Texto com as vagas PREENCHIDAS (de hoje em diante) e os dados dos clientes
  function textoLista(papel, quem) {
    const vagas = listarVagas(papel, { comAgendados: true }).filter(v => v.agendados.length);
    const linhas = [`${CFG.emoji[papel]} *AGENDA ${CFG.nome[papel].toUpperCase()} — CLIENTES AGENDADOS*`, linhaProf(papel, quem), ''].filter(l => l !== null);
    if (!vagas.length) { linhas.push('Nenhum cliente agendado a partir de hoje.'); return linhas.join('\n'); }
    let dia = '';
    let total = 0;
    vagas.forEach(v => {
      if (v.data !== dia) { if (dia) linhas.push(''); linhas.push(`📅 *${fmtData(v.data, true)}*`); dia = v.data; }
      v.agendados.forEach(a => {
        total++;
        linhas.push(`• ${v.hora} — *${a.nome || '—'}* · CPF ${fmtCpf(a.cpf) || '—'}`);
        if (papel === 'instrutor') {
          linhas.push(`   CR: ${a.cr || '—'} · Finalidade: ${a.finalidade || '—'}`);
          linhas.push(`   Armas: ${(a.armas || []).join(', ') || '—'}`);
          linhas.push(`   ${a.situacaoPsi}`);
        }
      });
    });
    linhas.push('', `Total: ${total} cliente(s).`);
    return linhas.join('\n');
  }
  // Envia um texto para um número (resolve o número no WhatsApp antes). Lança erro se falhar.
  async function enviarParaNumero(fone, texto) {
    let jid;
    try { jid = wa.resolverNumero ? await wa.resolverNumero(fone) : String(fone).replace(/\D/g, ''); }
    catch (e) { throw new Error('número não encontrado no WhatsApp (' + e.message + ')'); }
    const enviado = await wa.sendText(jid, texto);
    try { aoEnviarWhats(enviado); } catch (e) {}
    return { ...(enviado || {}), jid: (enviado && enviado.jid) || jid };
  }
  const soDigitos = (v) => String(v || '').replace(/\D/g, '');
  // V6.26: o Gestão manda ao cliente a lista de datas e horários livres (texto montado e conferido lá)
  async function enviarVagasCliente(body, quem) {
    const papel = String((body && body.papel) || '');
    if (!['psicologa', 'instrutor'].includes(papel)) throw new ErroAgenda('Agenda inválida.');
    const fone = soDigitos(body && body.telefone);
    const texto = String((body && body.texto) || '').trim();
    if (fone.length < 10) throw new ErroAgenda('Celular do cliente inválido.');
    if (!texto) throw new ErroAgenda('Mensagem vazia.');
    if (texto.length > 4000) throw new ErroAgenda('Mensagem muito longa.');
    try { await comPrazo(enviarParaNumero(fone, texto), 20000); }
    catch (e) {
      registrar(papel, quem, 'gestao', 'Falha ao enviar horários livres ao cliente', { cliente: body.nome || '', celular: fone, erro: e.message });
      throw new ErroAgenda('Não foi possível enviar o WhatsApp ao cliente: ' + e.message, 503);
    }
    registrar(papel, quem, 'gestao', 'Horários livres enviados ao cliente', { cliente: body.nome || '', clienteId: body.clienteId || null, celular: fone });
    return { ok: true, para: fone };
  }
  // V6.16: a lista vai para o celular cadastrado no acesso de quem pediu (se não tiver, o número padrão)
  async function enviarLista(papel, quem, usuarioLogin) {
    const texto = textoLista(papel, quem);
    const u = usuarioLogin ? db.prepare(`SELECT celular FROM agenda_usuarios WHERE usuario = ?`).get(usuarioLogin) : null;
    const fone = (u && soDigitos(u.celular).length >= 10) ? u.celular : CFG.telefones[papel];
    try {
      await enviarParaNumero(fone, texto);
    } catch (e) {
      registrar(papel, quem, 'agenda', 'Falha ao enviar lista por WhatsApp', { erro: e.message });
      throw new ErroAgenda('Não foi possível enviar o WhatsApp: ' + e.message, 503);
    }
    registrar(papel, quem, 'agenda', 'Lista enviada por WhatsApp', { para: fone });
    return { ok: true, para: fone };
  }

  // ---- V6.16: mensagem automática ao profissional quando um cliente é agendado ----
  const MODELO_PADRAO = {
    psicologa: [
      '🧠 *NOVO AGENDAMENTO — AVALIAÇÃO PSICOLÓGICA*',
      '',
      'Olá, {profissional}! Uma vaga da sua agenda foi preenchida:',
      '',
      '📅 *{data}* ({dia_semana}) às *{hora}*',
      '👤 *{cliente}*',
      'CPF: {cpf}',
      '',
      'Agendado por {agendado_por} — P&R Despachante Bélico.',
    ].join('\n'),
    instrutor: [
      '🎯 *NOVO AGENDAMENTO — TESTE DE TIRO*',
      '',
      'Olá, {profissional}! Uma vaga da sua agenda foi preenchida:',
      '',
      '📅 *{data}* ({dia_semana}) às *{hora}*',
      '👤 *{cliente}*',
      'CPF: {cpf} · CR: {cr}',
      'Finalidade: {finalidade}',
      'Armas: {armas}',
      '{situacao_psi}',
      '',
      'Agendado por {agendado_por} — P&R Despachante Bélico.',
    ].join('\n'),
    // V6.18: mensagem enviada ao CLIENTE (o Gestão pergunta antes de enviar)
    cliente_psicologa: [
      '🧠 *AVALIAÇÃO PSICOLÓGICA AGENDADA*',
      '',
      'Olá, {primeiro_nome}! Sua avaliação psicológica foi agendada:',
      '',
      '📅 *{data}* ({dia_semana}) às *{hora}*',
      '👤 Psicóloga: {profissional}',
      '',
      'Em caso de dúvida ou imprevisto, fale com a gente por aqui.',
      'P&R Despachante Bélico.',
    ].join('\n'),
    cliente_instrutor: [
      '🎯 *TESTE DE TIRO AGENDADO*',
      '',
      'Olá, {primeiro_nome}! Seu teste de tiro foi agendado:',
      '',
      '📅 *{data}* ({dia_semana}) às *{hora}*',
      '👤 Instrutor: {profissional}',
      'Armas: {armas}',
      '',
      'Em caso de dúvida ou imprevisto, fale com a gente por aqui.',
      'P&R Despachante Bélico.',
    ].join('\n'),
  };
  // V6.21: lembrete enviado ao cliente 1 dia antes (pede confirmação: SIM / NÃO)
  MODELO_PADRAO.lembrete_psicologa = [
    '🔔 *LEMBRETE — AVALIAÇÃO PSICOLÓGICA*',
    '',
    'Olá, {primeiro_nome}! Passando para lembrar da sua avaliação psicológica *amanhã*:',
    '',
    '📅 *{data}* ({dia_semana}) às *{hora}*',
    '👤 Psicóloga: {profissional}',
    '',
    'Por favor, *confirme sua presença* respondendo *SIM*.',
    'Se não puder comparecer, responda *NÃO* para remarcarmos.',
    '',
    'P&R Despachante Bélico.',
  ].join('\n');
  MODELO_PADRAO.lembrete_instrutor = [
    '🔔 *LEMBRETE — TESTE DE TIRO*',
    '',
    'Olá, {primeiro_nome}! Passando para lembrar do seu teste de tiro *amanhã*:',
    '',
    '📅 *{data}* ({dia_semana}) às *{hora}*',
    '👤 Instrutor: {profissional}',
    'Armas: {armas}',
    '',
    'Por favor, *confirme sua presença* respondendo *SIM*.',
    'Se não puder comparecer, responda *NÃO* para remarcarmos.',
    '',
    'P&R Despachante Bélico.',
  ].join('\n');
  const MODELOS = ['psicologa', 'instrutor', 'cliente_psicologa', 'cliente_instrutor', 'lembrete_psicologa', 'lembrete_instrutor'];
  const papelDoModelo = (k) => String(k).replace(/^(cliente|lembrete)_/, '');
  const LEMBRETE_PADRAO = { ativo: true, hora: '09:00' };
  const LEMBRETE_ATE = '20:00';         // depois disso não tenta mais no dia
  const LEMBRETE_MAX_TENTATIVAS = 3;
  function lerConfigLembrete() {
    const g = (k) => (db.prepare(`SELECT valor FROM agenda_config WHERE chave = ?`).get(k) || {}).valor;
    const ativo = g('lembrete_ativo'), hora = g('lembrete_hora');
    return { ativo: ativo == null ? LEMBRETE_PADRAO.ativo : ativo === '1', hora: /^\d{2}:\d{2}$/.test(hora || '') ? hora : LEMBRETE_PADRAO.hora };
  }
  const VARIAVEIS_MODELO = [
    { chave: 'profissional', desc: 'nome da psicóloga/instrutor (do acesso)' },
    { chave: 'data', desc: 'data da vaga (DD/MM/AAAA)' },
    { chave: 'dia_semana', desc: 'dia da semana (seg, ter...)' },
    { chave: 'hora', desc: 'horário da vaga' },
    { chave: 'cliente', desc: 'nome do cliente' },
    { chave: 'primeiro_nome', desc: 'primeiro nome do cliente' },
    { chave: 'cpf', desc: 'CPF do cliente' },
    { chave: 'cr', desc: 'número do CR (teste de tiro)' },
    { chave: 'finalidade', desc: 'finalidade do teste de tiro' },
    { chave: 'armas', desc: 'tipos de arma do teste de tiro' },
    { chave: 'situacao_psi', desc: 'situação da avaliação psicológica (teste de tiro)' },
    { chave: 'agendado_por', desc: 'quem agendou no Gestão' },
    { chave: 'vagas_livres', desc: 'lugares que ainda sobram no horário' },
  ];
  const chaveModelo = (papel) => 'modelo_agendado_' + papel;
  function lerConfig() {
    const modelos = {}, alterados = {};
    MODELOS.forEach(p => {
      const r = db.prepare(`SELECT valor, alterado_em, alterado_por FROM agenda_config WHERE chave = ?`).get(chaveModelo(p));
      modelos[p] = (r && r.valor) || MODELO_PADRAO[p];
      alterados[p] = r && r.valor ? { em: r.alterado_em, por: r.alterado_por } : null;
    });
    return { modelos, padroes: MODELO_PADRAO, variaveis: VARIAVEIS_MODELO, alterados, lembrete: lerConfigLembrete() };
  }
  function salvarConfig(dados, quem) {
    const modelos = (dados && dados.modelos) || {};
    const t = agora();
    MODELOS.forEach(p => {
      if (modelos[p] === undefined) return;
      const txt = String(modelos[p] || '').replace(/\r\n/g, '\n').trim();
      if (txt.length > 3000) throw new ErroAgenda('A mensagem está muito grande (máximo de 3000 caracteres).');
      const anterior = (db.prepare(`SELECT valor FROM agenda_config WHERE chave = ?`).get(chaveModelo(p)) || {}).valor || MODELO_PADRAO[p];
      // vazio ou igual ao padrão = volta a usar o padrão
      if (!txt || txt === MODELO_PADRAO[p]) db.prepare(`DELETE FROM agenda_config WHERE chave = ?`).run(chaveModelo(p));
      else db.prepare(`INSERT INTO agenda_config (chave, valor, alterado_em, alterado_por) VALUES (?, ?, ?, ?)
        ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor, alterado_em = excluded.alterado_em, alterado_por = excluded.alterado_por`).run(chaveModelo(p), txt, t, quem || null);
      if ((txt || MODELO_PADRAO[p]) !== anterior) registrar(papelDoModelo(p), quem, 'gestao',
        p.startsWith('lembrete_') ? 'Modelo do lembrete ao cliente alterado' : (p.startsWith('cliente_') ? 'Modelo da mensagem ao cliente alterado' : 'Modelo da mensagem de agendamento alterado'),
        { padrao: !txt || txt === MODELO_PADRAO[p] });
    });
    // V6.21: liga/desliga e horário do lembrete
    const lem = dados && dados.lembrete;
    if (lem && typeof lem === 'object') {
      const antes = lerConfigLembrete();
      const ativo = lem.ativo === undefined ? antes.ativo : !!lem.ativo;
      const hora = lem.hora === undefined ? antes.hora : String(lem.hora || '').trim();
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hora)) throw new ErroAgenda('Horário do lembrete inválido (use HH:MM).');
      if (hora >= LEMBRETE_ATE) throw new ErroAgenda(`O lembrete precisa ser enviado antes das ${LEMBRETE_ATE}.`);
      const up = db.prepare(`INSERT INTO agenda_config (chave, valor, alterado_em, alterado_por) VALUES (?, ?, ?, ?)
        ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor, alterado_em = excluded.alterado_em, alterado_por = excluded.alterado_por`);
      up.run('lembrete_ativo', ativo ? '1' : '0', t, quem || null);
      up.run('lembrete_hora', hora, t, quem || null);
      if (ativo !== antes.ativo || hora !== antes.hora) {
        PAPEIS.forEach(pp => registrar(pp, quem, 'gestao', 'Configuração do lembrete alterada', { ativo, hora }));
      }
    }
    return lerConfig();
  }
  function preencherModelo(modelo, vars) {
    return String(modelo).replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? (String(vars[k] == null ? '' : vars[k]).trim() || '—') : m));
  }
  // Quem recebe: o profissional que abriu a vaga (se tiver celular); senão, os acessos ativos daquela agenda com celular
  function destinatariosDaVaga(v) {
    const us = db.prepare(`SELECT * FROM agenda_usuarios WHERE papel = ? AND ativo = 1 ORDER BY usuario`).all(v.papel).filter(u => soDigitos(u.celular).length >= 10);
    const dono = us.filter(u => v.criado_por && (u.nome === v.criado_por || u.usuario === v.criado_por));
    return dono.length ? dono : us;
  }
  function varsAgendamento(ag, v, profissional, quem) {
    const [y, m, d] = String(v.data).split('-').map(Number);
    const info = montarVaga(v);
    return {
      profissional, data: fmtDataSimples(v.data), dia_semana: DIAS_SEM[new Date(Date.UTC(y, m - 1, d)).getUTCDay()], hora: v.hora,
      cliente: ag.nome, primeiro_nome: String(ag.nome || '').trim().split(/\s+/)[0] || '', cpf: fmtCpf(ag.cpf), cr: ag.cr, finalidade: ag.finalidade, armas: (ag.armas || []).join(', '),
      situacao_psi: v.papel === 'instrutor' ? (ag.situacaoPsi || '') : '', agendado_por: quem, vagas_livres: String(info.livres),
    };
  }
  function textoAgendado(ag, v, profissional, quem) {
    const vars = varsAgendamento(ag, v, profissional, quem);
    let texto = preencherModelo(lerConfig().modelos[v.papel], vars);
    if ((ag.substituidos || []).length) {
      texto += `\n\n(Obs.: este cliente estava agendado em ${ag.substituidos.map(o => `${fmtDataSimples(o.data)} às ${o.hora}`).join(', ')} — essa data foi desmarcada e a vaga ficou livre.)`;
    }
    return texto;
  }
  const comPrazo = (promessa, ms) => Promise.race([promessa, new Promise((_, rej) => setTimeout(() => rej(new Error('o WhatsApp demorou para responder')), ms))]);
  async function avisarProfissionalAgendado(ag, quem) {
    const v = getVaga(ag.vagaId);
    if (!v) return { enviados: [], falhas: [], semCelular: true };
    const dest = destinatariosDaVaga(v);
    if (!dest.length) {
      registrar(v.papel, quem, 'sistema', 'Aviso de agendamento não enviado (acesso sem celular)', { cliente: ag.nome, data: v.data, hora: v.hora });
      return { enviados: [], falhas: [], semCelular: true };
    }
    const enviados = [], falhas = [];
    for (const u of dest) {
      const prof = u.nome || u.usuario;
      try {
        await comPrazo(enviarParaNumero(u.celular, textoAgendado(ag, v, prof, quem)), 20000);
        enviados.push(prof);
        registrar(v.papel, quem, 'sistema', 'Aviso de agendamento enviado por WhatsApp', { para: prof, celular: u.celular, cliente: ag.nome, data: v.data, hora: v.hora });
      } catch (e) {
        falhas.push({ para: prof, erro: e.message });
        registrar(v.papel, quem, 'sistema', 'Falha ao enviar aviso de agendamento', { para: prof, celular: u.celular, cliente: ag.nome, erro: e.message });
      }
    }
    return { enviados, falhas, semCelular: false };
  }

  // ---- V6.18: mensagem ao CLIENTE sobre o agendamento (a equipe confirma no Gestão antes) ----
  function nomeProfissionalDaVaga(v) {
    const us = db.prepare(`SELECT nome, usuario FROM agenda_usuarios WHERE papel = ? AND ativo = 1 ORDER BY usuario`).all(v.papel);
    const dono = us.find(u => v.criado_por && (u.nome === v.criado_por || u.usuario === v.criado_por));
    return (dono && (dono.nome || dono.usuario)) || v.criado_por || (us[0] && (us[0].nome || us[0].usuario)) || '';
  }
  function textoCliente(agId, quem) {
    const a = db.prepare(`SELECT * FROM agenda_agendamentos WHERE id = ?`).get(Number(agId));
    if (!a) throw new ErroAgenda('Agendamento não encontrado.', 404);
    const v = getVaga(a.vaga_id);
    if (!v) throw new ErroAgenda('Vaga não encontrada.', 404);
    const ag = { nome: a.nome, cpf: a.cpf, cr: a.cr, finalidade: a.finalidade, armas: a.armas ? JSON.parse(a.armas) : [] };
    if (v.papel === 'instrutor') { try { ag.situacaoPsi = situacaoPsi(a); } catch (e) {} }
    const texto = preencherModelo(lerConfig().modelos['cliente_' + v.papel], varsAgendamento(ag, v, nomeProfissionalDaVaga(v), quem || a.agendado_por));
    return { a, v, texto };
  }
  async function avisarCliente(agId, telefone, quem, opts) {
    const { a, v, texto } = textoCliente(agId, quem);
    if (opts && opts.previa) return { texto };
    if (a.status !== 'ativo') throw new ErroAgenda('Este agendamento não está mais ativo.', 409);
    const fone = soDigitos(telefone);
    if (fone.length < 10 || fone.length > 13) throw new ErroAgenda('Celular do cliente inválido.');
    try {
      await comPrazo(enviarParaNumero(fone, texto), 20000);
    } catch (e) {
      registrar(v.papel, quem, 'gestao', 'Falha ao enviar aviso de agendamento ao cliente', { cliente: a.nome, celular: fone, erro: e.message });
      throw new ErroAgenda('Não foi possível enviar o WhatsApp ao cliente: ' + e.message, 503);
    }
    registrar(v.papel, quem, 'gestao', 'Aviso de agendamento enviado ao cliente', { cliente: a.nome, celular: fone, data: v.data, hora: v.hora });
    return { ok: true, para: fone, texto };
  }

  // ---- V6.21: LEMBRETE ao cliente 1 dia antes (horário configurável, padrão 09:00) ----
  function textoLembrete(a, v) {
    const ag = { nome: a.nome, cpf: a.cpf, cr: a.cr, finalidade: a.finalidade, armas: a.armas ? JSON.parse(a.armas) : [] };
    if (v.papel === 'instrutor') { try { ag.situacaoPsi = situacaoPsi(a); } catch (e) {} }
    return preencherModelo(lerConfig().modelos['lembrete_' + v.papel], varsAgendamento(ag, v, nomeProfissionalDaVaga(v), a.agendado_por));
  }
  const esperar = (ms) => new Promise(r => setTimeout(r, ms));
  let _lembretesRodando = false;
  // Envia os lembretes dos agendamentos de AMANHÃ que ainda não receberam (até 3 tentativas por agendamento).
  // Roda de minuto em minuto a partir do horário configurado (até as 20:00), então se o WhatsApp
  // estiver fora às 09:00, tenta de novo assim que voltar.
  async function executarLembretes(opts) {
    opts = opts || {};
    if (_lembretesRodando) return { ocupado: true };
    const cfg = lerConfigLembrete();
    if (!cfg.ativo && !opts.forcar) return { inativo: true };
    const t = agora(), hora = horaAgora(t);
    if (!opts.forcar && (hora < cfg.hora || hora >= LEMBRETE_ATE)) return { foraDoHorario: true };
    if (wa.getEstado && !(wa.getEstado() || {}).conectado) return { desconectado: true };
    const amanha = somarDias(hojeISO(t), 1);
    const pend = db.prepare(`SELECT a.* FROM agenda_agendamentos a JOIN agenda_vagas v ON v.id = a.vaga_id
      WHERE a.status = 'ativo' AND v.removida = 0 AND v.data = ? AND a.lembrete_em IS NULL AND COALESCE(a.lembrete_tentativas, 0) < ?
      ORDER BY v.hora, a.id`).all(amanha, LEMBRETE_MAX_TENTATIVAS);
    if (!pend.length) return { enviados: 0, falhas: 0 };
    _lembretesRodando = true;
    let enviados = 0, falhas = 0, primeiro = true;
    try {
      let clientes;
      try { clientes = await buscarClientes(); }
      catch (e) { clientes = null; console.error('[agenda] lembrete: ler clientes:', e.message); }
      const falhou = (a, v, erro, definitivo) => {
        db.prepare(`UPDATE agenda_agendamentos SET lembrete_erro = ?, lembrete_tentativas = ? WHERE id = ?`)
          .run(erro, definitivo ? LEMBRETE_MAX_TENTATIVAS : (a.lembrete_tentativas || 0) + 1, a.id);
        registrar(v.papel, 'Sistema', 'sistema', definitivo ? 'Lembrete não enviado ao cliente' : 'Falha ao enviar lembrete ao cliente', { cliente: a.nome, data: v.data, hora: v.hora, erro });
        falhas++;
      };
      for (const a of pend) {
        const v = getVaga(a.vaga_id);
        if (!v) continue;
        if (!Array.isArray(clientes)) { falhou(a, v, 'não foi possível ler o cadastro de clientes', false); continue; }
        const c = clientes.find(x => String(x && x.id) === String(a.cliente_id));
        const fone = soDigitos(c && c.Celular);
        if (fone.length < 10 || fone.length > 13) { falhou(a, v, c ? 'cliente sem celular no cadastro' : 'cliente não encontrado no cadastro', true); continue; }
        if (!primeiro && pausaEnvioMs) await esperar(pausaEnvioMs);
        primeiro = false;
        try {
          const env = await comPrazo(enviarParaNumero(fone, textoLembrete(a, v)), 20000);
          db.prepare(`UPDATE agenda_agendamentos SET lembrete_em = ?, lembrete_fone = ?, lembrete_jid = ?, lembrete_erro = NULL, lembrete_tentativas = ? WHERE id = ?`)
            .run(agora(), fone, (env && env.jid) || null, (a.lembrete_tentativas || 0) + 1, a.id);
          registrar(v.papel, 'Sistema', 'sistema', 'Lembrete enviado ao cliente', { cliente: a.nome, celular: fone, data: v.data, hora: v.hora });
          enviados++;
        } catch (e) { falhou(a, v, e.message, false); }
      }
    } finally { _lembretesRodando = false; }
    if (enviados || falhas) aoMudar({ tipo: 'lembretes', enviados, falhas });
    return { enviados, falhas };
  }
  let _timerLembretes = null;
  function iniciarLembretes() {
    if (_timerLembretes) return;
    _timerLembretes = setInterval(() => { executarLembretes().catch(e => console.error('[agenda] lembretes:', e.message)); }, 60000);
  }

  // Resposta do cliente ao lembrete: "SIM" confirma; "NÃO" (ou desmarcar/cancelar/remarcar) avisa a equipe.
  const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function interpretarResposta(texto) {
    const s = semAcento(texto).replace(/[*_~]/g, '').trim().replace(/^[^a-z0-9\u{1F44D}]+/u, '');
    if (!s) return null;
    if (/^(nao|n)\b/.test(s) || /\bnao (vou|irei|posso|poderei|consigo|conseguirei|vai dar|da)\b/.test(s) || /\b(desmarc|cancel|remarc|reagend)/.test(s)) return 'nao_vai';
    if (/^(sim|s|ss|ok|okay|certo|combinado|confirm\w*|estarei|vou sim|pode confirmar|com certeza|claro)\b/.test(s) || /^\u{1F44D}/u.test(s)) return 'confirmado';
    return null;
  }
  // Compara celulares ignorando o 55 e o 9 extra
  const foneBase = (v) => { let d = soDigitos(v); if (d.length >= 12 && d.startsWith('55')) d = d.slice(2); if (d.length === 11 && d[2] === '9') d = d.slice(0, 2) + d.slice(3); return d; };
  function aoReceberMensagem(reg) {
    if (!reg || reg.fromMe || !reg.jid || String(reg.jid).endsWith('@g.us')) return null;
    const resp = interpretarResposta(reg.body);
    if (!resp) return null;
    const fone = foneBase(reg.phone || (String(reg.jid).endsWith('@s.whatsapp.net') ? String(reg.jid).split('@')[0] : ''));
    const pend = db.prepare(`SELECT a.*, v.papel AS v_papel, v.data AS v_data, v.hora AS v_hora FROM agenda_agendamentos a JOIN agenda_vagas v ON v.id = a.vaga_id
      WHERE a.status = 'ativo' AND a.lembrete_em IS NOT NULL AND a.confirmacao IS NULL AND v.data >= ?`).all(hojeISO(agora()))
      .filter(a => (a.lembrete_jid && a.lembrete_jid === reg.jid) || (fone.length >= 10 && foneBase(a.lembrete_fone) === fone));
    if (!pend.length) return null;
    const t = agora();
    const txt = String(reg.body || '').slice(0, 300);
    for (const a of pend) {
      db.prepare(`UPDATE agenda_agendamentos SET confirmacao = ?, confirmacao_em = ?, confirmacao_texto = ? WHERE id = ?`).run(resp, t, txt, a.id);
      registrar(a.v_papel, a.nome, 'cliente', resp === 'confirmado' ? 'Cliente confirmou presença' : 'Cliente avisou que não poderá comparecer',
        { cliente: a.nome, data: a.v_data, hora: a.v_hora, resposta: txt });
    }
    aoMudar({ tipo: resp === 'confirmado' ? 'cliente_confirmou' : 'cliente_nao_vai',
      agendamentos: pend.map(a => ({ id: a.id, nome: a.nome, papel: a.v_papel, data: a.v_data, hora: a.v_hora })) });
    return resp;
  }

  // ---- Gestão ----
  function agendar(dados, quem) {
    const v = getVaga(dados.vagaId);
    if (!v || v.removida) throw new ErroAgenda('Vaga não encontrada. Atualize a lista.', 404);
    const cli = dados.cliente || {};
    if (!cli.id || !cli.nome) throw new ErroAgenda('Escolha o cliente.');
    let finalidade = null, armas = [];
    if (v.papel === 'instrutor') {
      finalidade = String(dados.finalidade || '');
      if (!CFG.finalidades.includes(finalidade)) throw new ErroAgenda('Escolha a finalidade do teste de tiro.');
      armas = [...new Set(Array.isArray(dados.armas) ? dados.armas : [])];
      if (!armas.length || armas.length > 4 || armas.some(a => !CFG.armas.includes(a))) throw new ErroAgenda('Escolha de 1 a 4 tipos de arma.');
    }
    // Avaliação ainda válida no dia da vaga -> não precisa (nem pode) agendar
    if (v.papel === 'psicologa') {
      const val = String(dados.psiValidade || '').slice(0, 10);
      if (dataValida(val) && val >= v.data) throw new ErroAgenda(`${cli.nome} já tem Avaliação Psicológica válida até ${fmtDataSimples(val)}. Não é possível agendar.`);
    } else {
      const validos = (Array.isArray(dados.testesTiro) ? dados.testesTiro : [])
        .map(t => ({ tipo: String((t && t.tipo) || ''), data: String((t && t.data) || '').slice(0, 10) }))
        .filter(t => armas.includes(t.tipo) && dataValida(t.data) && t.data >= v.data);
      if (validos.length) throw new ErroAgenda(`${cli.nome} já tem Teste de Tiro válido para ${validos.map(t => `${t.tipo} (até ${fmtDataSimples(t.data)})`).join(', ')}. Não é possível agendar ${validos.length > 1 ? 'esses tipos' : 'esse tipo'}.`);
    }
    let novo;
    const substituidos = [];
    db.transaction(() => {
      const hoje = hojeISO(agora());
      const atual = getVaga(v.id);
      if (atual.data < hoje || (atual.data === hoje && atual.hora <= horaAgora(agora()))) throw new ErroAgenda('Este horário já passou.');
      const minima = primeiraDataAgendavel(agora());
      if (atual.data < minima) throw new ErroAgenda(`Agendamentos precisam de no mínimo ${CFG.antecedenciaDias} dias de antecedência (contando hoje). A primeira data possível é ${fmtDataSimples(minima)}.`);
      if (montarVaga(atual).livres < 1) throw new ErroAgenda('Esta vaga acabou de ser preenchida. Escolha outro horário.', 409);
      const dup = db.prepare(`SELECT id FROM agenda_agendamentos WHERE vaga_id = ? AND cliente_id = ? AND status = 'ativo'`).get(v.id, String(cli.id));
      if (dup) throw new ErroAgenda('Este cliente já está agendado neste horário.', 409);
      // Já tem outra data marcada (mesma avaliação, de hoje em diante)? Só troca se o Gestão confirmar (substituir).
      const antigos = db.prepare(`SELECT a.*, v.data AS v_data, v.hora AS v_hora FROM agenda_agendamentos a JOIN agenda_vagas v ON v.id = a.vaga_id
        WHERE a.cliente_id = ? AND a.status = 'ativo' AND v.papel = ? AND v.removida = 0 AND v.data >= ? ORDER BY v.data, v.hora`).all(String(cli.id), v.papel, hoje);
      if (antigos.length && !dados.substituir) {
        const o = antigos[0];
        throw new ErroAgenda(`${cli.nome} já possui ${v.papel === 'psicologa' ? 'Avaliação Psicológica agendada' : 'Teste de Tiro agendado'} para ${fmtDataSimples(o.v_data)} às ${o.v_hora}. Desmarque a data antiga antes de marcar outra.`, 409,
          { codigo: 'ja-agendado', existentes: antigos.map(x => ({ id: x.id, data: x.v_data, hora: x.v_hora, finalidade: x.finalidade, armas: x.armas ? JSON.parse(x.armas) : [] })) });
      }
      const tSub = agora();
      for (const o of antigos) {
        db.prepare(`UPDATE agenda_agendamentos SET status = 'cancelado', motivo = 'equipe', alterado_por = ?, alterado_em = ? WHERE id = ?`).run(quem || null, tSub, o.id);
        substituidos.push({ id: o.id, data: o.v_data, hora: o.v_hora });
      }
      const r = db.prepare(`INSERT INTO agenda_agendamentos (vaga_id, cliente_id, nome, cpf, cr, finalidade, armas, psi_validade, agendado_por, agendado_em, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ativo')`)
        .run(v.id, String(cli.id), String(cli.nome).slice(0, 120), String(cli.cpf || '').replace(/\D/g, '') || null, cli.cr ? String(cli.cr).slice(0, 40) : null,
          finalidade, v.papel === 'instrutor' ? JSON.stringify(armas) : null, dados.psiValidade ? String(dados.psiValidade).slice(0, 10) : null, quem || null, agora());
      novo = db.prepare(`SELECT * FROM agenda_agendamentos WHERE id = ?`).get(Number(r.lastInsertRowid));
    })();
    substituidos.forEach(o => registrar(v.papel, quem, 'gestao', 'Agendamento desmarcado pela equipe (vaga liberada)', { agendamentoId: o.id, cliente: novo.nome, cpf: novo.cpf, clienteId: novo.cliente_id, data: o.data, hora: o.hora, trocadoPara: `${fmtDataSimples(v.data)} ${v.hora}` }));
    registrar(v.papel, quem, 'gestao', 'Cliente agendado', { agendamentoId: novo.id, cliente: novo.nome, cpf: novo.cpf, clienteId: novo.cliente_id, data: v.data, hora: v.hora, finalidade, armas, ...(substituidos.length ? { substituiu: substituidos.map(o => `${fmtDataSimples(o.data)} ${o.hora}`) } : {}) });
    aoMudar({ tipo: 'agendado', papel: v.papel });
    const out = montarAgendamento(novo, v);
    if (substituidos.length) out.substituidos = substituidos;
    return out;
  }
  // A equipe desmarca: o lugar volta a ficar LIVRE na agenda do profissional.
  function desmarcarEquipe(agId, quem) {
    const a = db.prepare(`SELECT * FROM agenda_agendamentos WHERE id = ?`).get(Number(agId));
    const v = a && getVaga(a.vaga_id);
    if (!a || !v) throw new ErroAgenda('Agendamento não encontrado.', 404);
    if (a.status !== 'ativo') throw new ErroAgenda('Este agendamento já foi desmarcado.');
    db.prepare(`UPDATE agenda_agendamentos SET status = 'cancelado', motivo = 'equipe', alterado_por = ?, alterado_em = ? WHERE id = ?`).run(quem || null, agora(), a.id);
    registrar(v.papel, quem, 'gestao', 'Agendamento desmarcado pela equipe (vaga liberada)', { agendamentoId: a.id, cliente: a.nome, cpf: a.cpf, clienteId: a.cliente_id, data: v.data, hora: v.hora });
    aoMudar({ tipo: 'desmarcado-equipe', papel: v.papel });
    return montarAgendamento({ ...a, status: 'cancelado', motivo: 'equipe', alterado_por: quem || null }, v);
  }
  function listarAgendamentos(periodo) {
    const hoje = hojeISO(agora());
    const sql = periodo === 'anteriores'
      ? `SELECT a.*, v.papel AS v_papel, v.data AS v_data, v.hora AS v_hora FROM agenda_agendamentos a JOIN agenda_vagas v ON v.id = a.vaga_id WHERE v.data < ? ORDER BY v.data DESC, v.hora DESC LIMIT 2000`
      : `SELECT a.*, v.papel AS v_papel, v.data AS v_data, v.hora AS v_hora FROM agenda_agendamentos a JOIN agenda_vagas v ON v.id = a.vaga_id WHERE v.data >= ? ORDER BY v.data, v.hora`;
    return db.prepare(sql).all(hoje).map(r => montarAgendamento(r, { papel: r.v_papel, data: r.v_data, hora: r.v_hora }));
  }
  function agendamentosCliente(clienteId) {
    const hoje = hojeISO(agora());
    return db.prepare(`SELECT a.*, v.papel AS v_papel, v.data AS v_data, v.hora AS v_hora FROM agenda_agendamentos a JOIN agenda_vagas v ON v.id = a.vaga_id
      WHERE a.cliente_id = ? AND a.status = 'ativo' AND v.data >= ? ORDER BY v.data, v.hora`).all(String(clienteId), hoje)
      .map(r => montarAgendamento(r, { papel: r.v_papel, data: r.v_data, hora: r.v_hora }));
  }

  // ---- Rotas HTTP ----
  function montarRotas(app, opts) {
    const { requireAuth, express, pastaPublica } = opts;
    const responder = (fn) => async (req, res) => {
      try { res.json(await fn(req)); }
      catch (e) {
        const st = e instanceof ErroAgenda ? e.status : 500;
        if (st >= 500 && !(e instanceof ErroAgenda)) console.error('[agenda]', e);
        res.status(st).json({ ...(e.extra || {}), error: e.message || 'Erro' });
      }
    };
    const sessao = (req) => {
      const h = req.headers.authorization || '';
      return verificarToken(h.startsWith('Bearer ') ? h.slice(7) : '');
    };
    const ipDe = (req) => String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();

    // Páginas (mesma página para os dois; o papel vem do endereço)
    if (express && pastaPublica) {
      // Textos da prévia do link (WhatsApp etc.) de cada página
      const PREVIA = {
        psicologa: { titulo: 'Agenda de Avaliações Psicológicas — P&R Despachante Bélico', desc: 'Acesso da psicóloga: abrir vagas e ver os clientes agendados.' },
        instrutor: { titulo: 'Agenda de Testes de Tiro — P&R Despachante Bélico', desc: 'Acesso do instrutor de tiro: abrir vagas e ver os clientes agendados.' },
        '': { titulo: 'Agenda de Avaliações — P&R Despachante Bélico', desc: 'Acesso da psicóloga e do instrutor de tiro.' },
      };
      const escAttr = (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      let modelo = null;
      const pagina = (req, res) => {
        const caminho = req.originalUrl.split('?')[0];
        // "/agenda" sem barra quebraria os endereços relativos da página
        if (caminho === '/agenda') return res.redirect(301, 'agenda/');
        // "/psicologa/" (com barra no fim) também
        const mm = req.path.match(/\/(psicologa|instrutor)\/$/);
        if (mm) return res.redirect(301, '../' + mm[1]);
        const papel = (req.path.match(/\/(psicologa|instrutor)$/) || [])[1] || '';
        // agenda.prbelico.com.br/x chega aqui como /agenda/x (Caddy); em outro endereço a página fica em /agenda/x
        const hostBruto = String(req.headers.host || '');
        const host = /^[a-z0-9.:-]+$/i.test(hostBruto) ? hostBruto : 'agenda.prbelico.com.br';
        const base = `https://${host}${/^agenda\./i.test(host) ? '' : '/agenda'}`;
        if (!modelo || process.env.NODE_ENV !== 'production') modelo = fs.readFileSync(path.join(pastaPublica, 'index.html'), 'utf8');
        const p = PREVIA[papel];
        const html = modelo
          .replace(/\{\{TITULO\}\}/g, escAttr(p.titulo)).replace(/\{\{DESCRICAO\}\}/g, escAttr(p.desc))
          .replace(/\{\{IMAGEM\}\}/g, escAttr(`${base}/og-pr.jpg`)).replace(/\{\{URL\}\}/g, escAttr(`${base}/${papel}`));
        res.set('Cache-Control', 'no-cache');
        res.set('X-Frame-Options', 'DENY');
        res.type('html').send(html);
      };
      app.get(['/agenda', '/agenda/', '/agenda/psicologa', '/agenda/instrutor'], pagina);
      app.use('/agenda', express.static(pastaPublica, { index: false, maxAge: '10m' }));
    }

    // API das páginas externas
    app.post('/agenda/api/login', responder((req) => login(req.body && req.body.usuario, req.body && req.body.senha, ipDe(req), req.body && req.body.papel)));
    app.get('/agenda/api/eu', responder((req) => sessao(req)));
    app.get('/agenda/api/vagas', responder((req) => { const s = sessao(req); return { vagas: listarVagas(s.papel, { comAgendados: true }), max: CFG.maxVagas[s.papel], hoje: hojeISO(agora()) }; }));
    app.post('/agenda/api/vagas', responder((req) => { const s = sessao(req); return abrirVagas(s.papel, req.body && req.body.dias, s.nome); }));
    app.post('/agenda/api/vagas/:id/remover', responder((req) => {
      const s = sessao(req);
      if (req.body && req.body.desmarcarClientes) return removerHorarioComClientes(s.papel, req.params.id, s.nome);
      return removerVaga(s.papel, req.params.id, req.body && req.body.quantidade, s.nome);
    }));
    app.post('/agenda/api/agendamentos/:id/desmarcar', responder((req) => { const s = sessao(req); return desmarcarProfissional(s.papel, req.params.id, s.nome); }));
    app.post('/agenda/api/enviar-lista', responder((req) => { const s = sessao(req); return enviarLista(s.papel, s.nome, s.usuario); }));

    // API do Gestão (login Microsoft)
    const soAdmin = (req) => { if (!req.isAdmin) throw new ErroAgenda('Apenas administradores.', 403); };
    app.get('/agenda/gestao/vagas', requireAuth, responder((req) => ({ vagas: listarVagas(String(req.query.papel || ''), { soLivres: true }), aPartirDe: primeiraDataAgendavel(agora()), antecedenciaDias: CFG.antecedenciaDias })));
    app.post('/agenda/gestao/agendar', requireAuth, responder(async (req) => {
      const ag = agendar(req.body || {}, req.atendente);
      // V6.16: avisa o profissional no WhatsApp (o agendamento vale mesmo se o aviso falhar)
      try { ag.avisoProfissional = await avisarProfissionalAgendado(ag, req.atendente); }
      catch (e) { ag.avisoProfissional = { enviados: [], falhas: [{ erro: e.message }] }; }
      return { agendamento: ag };
    }));
    app.post('/agenda/gestao/enviar-vagas-cliente', requireAuth, responder((req) => enviarVagasCliente(req.body || {}, req.atendente)));
    app.post('/agenda/gestao/agendamentos/:id/avisar-cliente', requireAuth, responder((req) =>
      avisarCliente(req.params.id, (req.body || {}).telefone, req.atendente, { previa: !!(req.body || {}).previa })));
    app.get('/agenda/gestao/agendamentos', requireAuth, responder((req) => ({ agendamentos: listarAgendamentos(String(req.query.periodo || 'proximos')) })));
    app.get('/agenda/gestao/cliente/:id', requireAuth, responder((req) => ({ agendamentos: agendamentosCliente(req.params.id) })));
    app.post('/agenda/gestao/agendamentos/:id/desmarcar', requireAuth, responder((req) => ({ agendamento: desmarcarEquipe(req.params.id, req.atendente) })));
    app.get('/agenda/gestao/historico', requireAuth, responder((req) => ({ historico: historico(req.query.papel ? String(req.query.papel) : null, req.query.limite) })));
    app.get('/agenda/gestao/usuarios', requireAuth, responder((req) => { soAdmin(req); return { usuarios: listarUsuarios() }; }));
    app.post('/agenda/gestao/usuarios', requireAuth, responder((req) => { soAdmin(req); return { usuario: salvarUsuario(req.body || {}, req.atendente) }; }));
    app.get('/agenda/gestao/config', requireAuth, responder((req) => { soAdmin(req); return lerConfig(); }));
    app.post('/agenda/gestao/config', requireAuth, responder((req) => { soAdmin(req); return salvarConfig(req.body || {}, req.atendente); }));
  }

  return {
    CFG, ErroAgenda, registrar, historico, listarUsuarios, salvarUsuario, login, verificarToken,
    listarVagas, abrirVagas, removerVaga, removerHorarioComClientes, desmarcarProfissional, textoLista, enviarLista,
    agendar, desmarcarEquipe, listarAgendamentos, agendamentosCliente, situacaoPsi, montarRotas,
    lerConfig, salvarConfig, preencherModelo, avisarProfissionalAgendado, textoAgendado, destinatariosDaVaga, MODELO_PADRAO,
    avisarCliente, textoCliente, enviarVagasCliente,
    executarLembretes, iniciarLembretes, aoReceberMensagem, interpretarResposta, textoLembrete, lerConfigLembrete,
  };
}

module.exports = { criarAgenda, CFG, hojeISO, fmtData, primeiraDataAgendavel, somarDias };
