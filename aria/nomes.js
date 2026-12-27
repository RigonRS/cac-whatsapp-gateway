// ============================================================
// ARIA — descobre de quem estão falando, pelo SOM do nome (sem custo).
// Donadello/Donadelo, Schaefer/Xaefer, Wagner/Vagner, Philippe/Felipe são o mesmo nome.
// Três respostas possíveis: certeza (um cliente), duvida (2 ou 3 para escolher) ou nada.
// ============================================================
const PREP = new Set(['da', 'de', 'do', 'das', 'dos', 'e', 'di', 'du', 'del', 'della', 'von', 'van']);
const TRATAMENTO = /^(?:o |a )?(?:clientes?|senhora?|sra?|seu|dona|doutora?|dra?)\.?\s+/i;

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const digitos = (s) => String(s || '').replace(/\D/g, '');

// Escreve a palavra do jeito que ela soa.
function som(palavra) {
  let s = semAcento(palavra).toLowerCase().replace(/ç/g, 's').replace(/[^a-z]/g, '');
  if (!s) return '';
  s = s.replace(/y/g, 'i').replace(/tsch|sch|sh|ch/g, 'x').replace(/ph/g, 'f').replace(/w/g, 'v')
    .replace(/ck/g, 'k').replace(/ae/g, 'e').replace(/oe/g, 'e').replace(/ue(?=[^i]|$)/g, (m, i, t) => (/[gq]/.test(t[i - 1] || '') ? m : 'ue'))
    .replace(/gn|nh/g, 'ni').replace(/lh|gli/g, 'li')
    .replace(/qu(?=[ei])/g, 'k').replace(/gu(?=[ei])/g, 'g#').replace(/g(?=[ei])/g, 'j').replace(/#/g, '')
    .replace(/sc(?=[ei])/g, 's').replace(/c(?=[ei])/g, 's').replace(/[cq]/g, 'k')
    .replace(/h/g, '').replace(/z/g, 's')
    .replace(/(.)\1+/g, '$1')
    .replace(/l(?=[^aeiou]|$)/g, 'u').replace(/m(?=[^aeiou]|$)/g, 'n')
    .replace(/e$/, 'i').replace(/o$/, 'u')
    .replace(/(.)\1+/g, '$1');
  return s;
}
// "ch" italiano tem som de k (Chiaradia, Marchiori): segunda forma de falar.
function sons(palavra) {
  const a = som(palavra);
  const t = semAcento(palavra).toLowerCase();
  const b = /ch/.test(t) ? som(t.replace(/sch/g, 'sk').replace(/ch/g, 'k').replace(/k(?=[ei])/g, 'k')) : a;
  return a === b ? [a] : [a, b];
}
const palavras = (s) => semAcento(s).toLowerCase().split(/[^a-z]+/).filter((w) => w && !PREP.has(w));

// Trocas comuns ao ouvir: custam menos que uma letra errada qualquer.
const BARATAS = {};
for (const [par, c] of Object.entries({ ei: .3, ou: .3, ae: .5, ao: .6, eo: .6, iu: .7, ai: .6, au: .6, sx: .4, sj: .6, xj: .4, kg: .4, td: .4, pb: .4, fv: .4, vb: .5,
  lu: .4, lr: .5, nm: .3, kx: .5, ks: .7, ts: .7, tx: .5, dj: .5, vu: .5, gj: .6, li: .7 })) { BARATAS[par] = c; BARATAS[par[1] + par[0]] = c; }
const custoLetra = (c) => (/[iue]/.test(c) ? 0.5 : (/[naor]/.test(c) ? 0.7 : 1));

function distancia(a, b) {
  let ant = [0];
  for (let j = 1; j <= b.length; j++) ant[j] = ant[j - 1] + custoLetra(b[j - 1]);
  for (let i = 1; i <= a.length; i++) {
    const at = [ant[0] + custoLetra(a[i - 1])];
    for (let j = 1; j <= b.length; j++) {
      const x = a[i - 1], y = b[j - 1];
      at[j] = Math.min(ant[j] + custoLetra(x), at[j - 1] + custoLetra(y), ant[j - 1] + (x === y ? 0 : (BARATAS[x + y] || 1)));
    }
    ant = at;
  }
  return ant[b.length];
}
function parecenca(qs, ns) {
  let melhor = 0;
  for (const a of qs) for (const b of ns) {
    if (a === b) return 1;
    const m = Math.max(a.length, b.length);
    if (Math.abs(a.length - b.length) > m * 0.45) continue;
    let s = 1 - distancia(a, b) / m;
    // começo igual ajuda (apelido curto: "Rafa" → Rafael), mas nunca vira certeza
    if (a.length >= 4 && b.startsWith(a)) s = Math.max(s, 0.86);
    if (s > melhor) melhor = s;
  }
  return melhor;
}
// Nome quebrado em dois ou grudado ("dona delo" ↔ "Donadello").
function variantes(ws) {
  const out = [ws];
  for (let i = 0; i + 1 < ws.length; i++) out.push([...ws.slice(0, i), ws[i] + ws[i + 1], ...ws.slice(i + 2)]);
  return out;
}

function criarNomes({ db, clientes, contexto = () => 0, agora = Date.now }) {
  let origem = null, indice = [];
  function montar() {
    const lista = clientes();
    if (lista === origem) return;
    origem = lista;
    indice = lista.filter((c) => c && c.id != null && String(c.Title || '').trim()).map((c) => {
      const ws = palavras(c.Title);
      const ap = palavras(c.Apelido);
      return {
        c, id: String(c.id), nome: String(c.Title).trim(), cpf: digitos(c.CPF), inativo: c.Inativo === 'sim',
        inteiro: ws.map(som).join(' '),
        vars: variantes(ws).map((v) => v.map(sons)),
        apelido: ap.length ? ap.map(som).join(' ') : '',
        apelidoSons: ap.map(sons),
      };
    });
  }

  // Nota de 0 a 1 de um nome falado contra um cliente, e a nota da palavra que MENOS bateu
  // (se uma palavra não bate, pode ser outra pessoa da família: aí ela pergunta).
  function nota(qvars, it) {
    let melhor = 0, pior = 0;
    for (let qi = 0; qi < qvars.length; qi++) for (let vi = 0; vi < it.vars.length; vi++) {
      if (qi && vi) continue; // junta de um lado só
      const q = qvars[qi], n = it.vars[vi];
      const usados = new Set();
      let soma = 0, peso = 0, ultimo = -1, foraDeOrdem = 0, fraca = 1;
      for (const qs of q) {
        let s = 0, k = -1;
        n.forEach((ns, i) => { if (!usados.has(i)) { const r = parecenca(qs, ns); if (r > s + 1e-9) { s = r; k = i; } } });
        const p = Math.min(8, Math.max(3, qs[0].length));
        if (s < 0.6) s = 0; else { usados.add(k); if (k < ultimo) foraDeOrdem++; ultimo = k; }
        soma += s * p; peso += p; fraca = Math.min(fraca, s);
      }
      if (!peso) continue;
      let r = soma / peso;
      r -= 0.03 * foraDeOrdem + (qi || vi ? 0.02 : 0);
      if (!usados.has(0)) r -= 0.03;                       // não falou (ou não bateu) o primeiro nome
      r -= 0.004 * Math.max(0, n.length - q.length);        // empate: prefere quem não tem nome sobrando
      if (r > melhor) { melhor = r; pior = fraca; }
    }
    return { s: melhor, fraca: pior };
  }

  const resumo = (it) => ({ id: it.id, nome: it.nome, cidade: it.c.Cidade1 || null, inativo: it.inativo || undefined });
  const chave = (texto) => palavras(String(texto).replace(TRATAMENTO, '')).map(som).join(' ');

  function ranking(texto) {
    const ws = palavras(texto);
    if (!ws.length) return [];
    const qvars = variantes(ws).map((v) => v.map(sons));
    const inteiro = ws.map(som).join(' ');
    return indice.map((it) => {
      let { s, fraca } = nota(qvars, it);
      if (it.apelido && it.apelido === inteiro) { s = 1; fraca = 1; }
      else if (it.apelidoSons.length && ws.length <= 2) s = Math.max(s, Math.min(0.9, parecenca([inteiro.replace(/ /g, '')], [it.apelido.replace(/ /g, '')])));
      if (it.inativo) s -= 0.02;
      return { it, s, fraca };
    }).filter((x) => x.s >= 0.68).sort((a, b) => b.s - a.s);
  }

  function resolver(textoBruto) {
    montar();
    const texto = String(textoBruto || '').trim().replace(TRATAMENTO, '').trim();
    if (!texto) return { situacao: 'nada', ouvido: '' };
    const porId = texto.match(/^id:\s*(\S+)$/i);
    if (porId) {
      const it = indice.find((x) => x.id === porId[1]);
      return it ? { situacao: 'certeza', cliente: it.c, id: it.id, nome: it.nome } : { situacao: 'nada', ouvido: texto };
    }
    const certeza = (it, como) => ({ situacao: 'certeza', cliente: it.c, id: it.id, nome: it.nome, como });
    const duvida = (its, total) => ({ situacao: 'duvida', ouvido: texto, total: total || its.length, opcoes: its.slice(0, 3).map(resumo) });

    const dig = digitos(texto);
    if (dig.length >= 3 && !/[a-z]{3}/i.test(semAcento(texto).replace(/cpf/gi, ''))) {
      const its = indice.filter((x) => (dig.length >= 11 ? x.cpf === dig : x.cpf.includes(dig)));
      return its.length === 1 ? certeza(its[0], 'cpf') : (its.length ? duvida(its) : { situacao: 'nada', ouvido: texto });
    }

    const k = chave(texto);
    if (!k) return { situacao: 'nada', ouvido: texto };
    // 1) nome completo com o mesmo som: certeza, se for um só
    const iguais = indice.filter((x) => x.inteiro === k || (x.apelido && x.apelido === k));
    const ativos = iguais.filter((x) => !x.inativo);
    if (iguais.length === 1) return certeza(iguais[0], 'nome');
    if (iguais.length > 1) return ativos.length === 1 ? certeza(ativos[0], 'nome') : duvida(porContexto(iguais.map((it) => ({ it, s: 1 }))), iguais.length);
    // 2) jeito de ouvir que alguém já corrigiu
    const ap = db.prepare('SELECT cliente_id FROM nomes_ouvidos WHERE ouvido = ?').get(k);
    if (ap) { const it = indice.find((x) => x.id === ap.cliente_id); if (it) return certeza(it, 'aprendido'); }
    // 3) parecidos
    const r = ranking(texto);
    if (!r.length) return { situacao: 'nada', ouvido: texto };
    const [p, s] = r;
    const folga = p.s - (s ? s.s : 0);
    const umaPalavra = !k.includes(' ');
    if (p.fraca >= 0.77 && ((p.s >= 0.95 && folga >= 0.05) || (p.s >= 0.87 && folga >= 0.09) || (!umaPalavra && p.s >= 0.80 && folga >= 0.14))) return certeza(p.it, 'som');
    const perto = r.filter((x) => p.s - x.s < 0.12);
    return duvida(porContexto(perto), perto.length);
  }

  // Quem tem processo aberto, orçamento ou conversa recente aparece primeiro entre os empatados.
  function porContexto(rs) {
    return rs.map((x) => ({ it: x.it, v: x.s + Math.min(0.06, 0.02 * (contexto(x.it.id) || 0)) })).sort((a, b) => b.v - a.v).map((x) => x.it);
  }

  // Guarda "quando ouvir X, é o cliente Y". Não guarda empate verdadeiro ("João" não vira um João só).
  function aprender(ouvido, clienteId, autor) {
    montar();
    const k = chave(ouvido), it = indice.find((x) => x.id === String(clienteId));
    if (!k || !it || digitos(ouvido).length >= 3) return false;
    if (it.inteiro === k) return false;
    if (indice.some((x) => x.id !== it.id && x.inteiro === k)) return false;
    const outros = ranking(String(ouvido).replace(TRATAMENTO, '')).filter((x) => x.it.id !== it.id && x.s >= 0.93);
    if (outros.length) return false;
    db.prepare(`INSERT INTO nomes_ouvidos (ouvido, texto, cliente_id, autor, ts) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(ouvido) DO UPDATE SET cliente_id = excluded.cliente_id, texto = excluded.texto, autor = excluded.autor, ts = excluded.ts`)
      .run(k, String(ouvido).slice(0, 120), it.id, autor || null, agora());
    return true;
  }
  const porId = (id) => { montar(); const it = indice.find((x) => x.id === String(id)); return it ? it.c : null; };
  return { resolver, aprender, porId, ranking: (t) => { montar(); return ranking(t); } };
}

module.exports = { criarNomes, som };
