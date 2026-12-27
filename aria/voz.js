// ============================================================
// ARIA — voz. Falar: Francisca pelo Azure Speech (se configurado) ou pelo edge-tts.
// Ouvir: entrega ao navegador uma senha temporária do Azure; a chave não sai daqui.
// Cada frase vira um áudio que já começa a ser gerado antes de o navegador pedir.
// ============================================================
const { spawn } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const readline = require('readline');
const { mesAtual } = require('./banco');

const VALIDADE_MS = 5 * 60 * 1000;
// Plano grátis do Azure: 500 mil letras faladas e 5 horas ouvidas por mês. Paramos antes.
const TETO_LETRAS = 450000;
const TETO_SEGUNDOS = 4.5 * 3600;
// O edge-tts termina cada frase com ~0,85 s de silêncio (medido). Cortamos 22 quadros de MP3
// (144 bytes = 24 ms cada) para a pausa entre as frases ficar natural.
const CORTE_FINAL = 22 * 144;

function criarVoz({ db, agora = Date.now, python = process.env.ARIA_PYTHON || 'python3', azure } = {}) {
  const AZ = azure || { chave: process.env.AZURE_SPEECH_KEY || '', regiao: process.env.AZURE_SPEECH_REGION || '' };
  const temAzure = !!(AZ.chave && /^[a-z0-9]+$/.test(AZ.regiao));
  const falas = new Map(); // id -> { pedacos, pronto, erro, ouvintes, ts }
  let proc = null;

  const uso = (s) => (db.prepare('SELECT quantidade FROM uso_voz WHERE mes = ? AND servico = ?').get(mesAtual(agora()), s) || {}).quantidade || 0;
  const somar = (s, q) => db.prepare(`INSERT INTO uso_voz (mes, servico, quantidade) VALUES (?, ?, ?)
    ON CONFLICT(mes, servico) DO UPDATE SET quantidade = quantidade + excluded.quantidade`).run(mesAtual(agora()), s, q);

  function receber(id, pedaco) {
    const f = falas.get(id); if (!f || f.pronto) return;
    f.pedacos.push(pedaco); f.ouvintes.forEach((o) => o.write(pedaco));
  }
  function terminar(id, erro) {
    const f = falas.get(id); if (!f || f.pronto) return;
    f.pronto = true; f.erro = erro || null;
    f.ouvintes.forEach((o) => (erro && !f.pedacos.length ? o.falhou() : o.end())); f.ouvintes.clear();
  }

  function ligarEdge() {
    if (proc) return proc;
    const p = spawn(python, ['-u', path.join(__dirname, 'consultas', 'falar.py')], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1', ANTHROPIC_API_KEY: '', AZURE_CLIENT_SECRET: '' },
    });
    proc = p;
    readline.createInterface({ input: p.stdout }).on('line', (l) => {
      let r; try { r = JSON.parse(l); } catch (e) { return; }
      const f = falas.get(r.id); if (!f) return;
      if (r.a) {                                   // segura sempre o finalzinho, que será descartado
        const b = Buffer.concat([f.cauda || Buffer.alloc(0), Buffer.from(r.a, 'base64')]);
        const passa = Math.floor(Math.max(0, b.length - CORTE_FINAL) / 144) * 144;
        f.cauda = b.subarray(passa); if (passa) receber(r.id, b.subarray(0, passa));
      } else {
        if (r.erro && f.cauda && f.pedacos.length) receber(r.id, f.cauda); // caiu no meio: não perde som
        terminar(r.id, r.erro);
      }
    });
    p.stdin.on('error', () => {});
    let err = ''; p.stderr.on('data', (d) => { err = (err + d).slice(-400); });
    const caiu = (m) => { if (proc === p) proc = null; for (const [id, f] of falas) if (f.proc === p) terminar(id, m); };
    p.on('error', (e) => caiu(e.message));
    p.on('exit', (c) => { if (c) console.warn('[aria] voz caiu:', err); caiu('voz interrompida'); });
    return p;
  }
  function pelaEdge(id, texto) {
    const p = ligarEdge(); falas.get(id).proc = p;
    p.stdin.write(JSON.stringify({ id, texto }) + '\n');
  }
  const xml = (s) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
  async function peloAzure(id, texto) {
    const r = await fetch(`https://${AZ.regiao}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'Ocp-Apim-Subscription-Key': AZ.chave, 'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3', 'User-Agent': 'aria' },
      body: `<speak version='1.0' xml:lang='pt-BR'><voice name='pt-BR-FranciscaNeural'>${xml(texto)}</voice></speak>`,
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    for await (const c of r.body) receber(id, Buffer.from(c));
    terminar(id);
  }

  // Começa a gerar a fala e devolve o id. O id é sorteado: quem não o tem não ouve.
  function criar(texto) {
    const t = String(texto || '').trim().slice(0, 700);
    if (!t) return null;
    for (const [k, f] of falas) if (agora() - f.ts > VALIDADE_MS) falas.delete(k);
    const id = crypto.randomBytes(18).toString('base64url');
    falas.set(id, { pedacos: [], pronto: false, erro: null, ouvintes: new Set(), ts: agora() });
    if (temAzure && uso('falar') + t.length <= TETO_LETRAS) {
      somar('falar', t.length);
      peloAzure(id, t).catch((e) => {
        console.warn('[aria] Azure não falou:', e.message);
        if (falas.get(id) && !falas.get(id).pedacos.length) pelaEdge(id, t); else terminar(id, e.message);
      });
    } else pelaEdge(id, t);
    return id;
  }

  function entregar(id, res) {
    const f = falas.get(id);
    if (!f || agora() - f.ts > VALIDADE_MS || (f.erro && !f.pedacos.length)) return res.status(404).end();
    res.set({ 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' });
    f.pedacos.forEach((p) => res.write(p));
    if (f.pronto) return res.end();
    const o = { write: (p) => res.write(p), end: () => res.end(), falhou: () => (res.headersSent ? res.end() : res.status(404).end()) };
    f.ouvintes.add(o);
    res.on('close', () => f.ouvintes.delete(o));
  }

  let senha = null; // { token, ate }
  async function credencialOuvir() {
    if (!temAzure) return { azure: false, motivo: 'nao_configurado' };
    if (uso('ouvir') >= TETO_SEGUNDOS) return { azure: false, motivo: 'cota' };
    if (!senha || agora() > senha.ate) {
      const r = await fetch(`https://${AZ.regiao}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, {
        method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': AZ.chave, 'Content-Length': '0' }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`Azure Speech: HTTP ${r.status}`);
      senha = { token: await r.text(), ate: agora() + 8 * 60 * 1000 }; // vale 10; renovamos aos 8
    }
    return { azure: true, token: senha.token, regiao: AZ.regiao };
  }
  const registrarOuvido = (seg) => { const s = Math.min(120, Math.max(0, Number(seg) || 0)); if (s) somar('ouvir', s); };

  return { criar, entregar, credencialOuvir, registrarOuvido, temAzure, ligar: () => { if (!temAzure) ligarEdge(); }, desligar: () => proc && proc.kill() };
}

// ---- Separa o texto em frases à medida que ele chega ----
// Depois da primeira frase, junta as curtas: menos pedidos à Microsoft e menos pausas.
const JUNTAR = 140;
const ABREV = /(?:^|\s)(?:sr|sra|srs|dr|dra|art|arts|inc|n[º°o]|pág|pag|tel|av|cap)\.$/i;
function criarFrases(aoFalar) {
  let resto = '', primeira = true, calada = false, junto = '';
  const limpar = (t) => t.replace(/\*\*|__|`|^#+\s*/gm, '').replace(/^\s*[-•*]\s+/gm, '').replace(/\s+/g, ' ').trim();
  const soltar = () => { if (junto) aoFalar(junto); junto = ''; };
  const dizer = (t) => {
    const l = limpar(t); if (!/[\p{L}\p{N}]/u.test(l)) return;
    if (primeira) { primeira = false; aoFalar(l); return; }
    if (junto && junto.length + l.length > 400) soltar();
    junto += (junto ? (/[.!?…:,;]$/.test(junto) ? ' ' : '. ') : '') + l;
    if (junto.length >= JUNTAR) soltar();
  };
  function cortar() {
    const re = /[.!?…]+["')\]]*(?=\s)|\n+/g;
    let m;
    while ((m = re.exec(resto))) {
      const fim = m.index + m[0].length, ate = resto.slice(0, fim);
      if (ABREV.test(ate) || (limpar(ate).length < 12 && !primeira)) continue;
      return fim;
    }
    // Primeira frase comprida: começa a falar já na primeira vírgula depois de 40 letras.
    if (primeira && resto.length > 70) { const v = resto.slice(40).search(/[,;:]\s/); if (v >= 0) return 40 + v + 1; }
    return -1;
  }
  return {
    texto(d) {
      if (calada) return;
      resto += d;
      // Depois de "---" vem o detalhe que só aparece na tela.
      const s = resto.search(/(^|\n)\s*---/);
      if (s >= 0) { const antes = resto.slice(0, s); resto = ''; calada = true; if (antes.trim()) dizer(antes); soltar(); return; }
      for (let c = cortar(); c > 0; c = cortar()) { const f = resto.slice(0, c); resto = resto.slice(c); dizer(f); }
    },
    fim() { if (!calada && resto.trim() && !/^\s*-+\s*$/.test(resto)) dizer(resto); resto = ''; soltar(); },
    novaParte() { if (!calada && resto.trim()) dizer(resto); resto = ''; soltar(); },
  };
}

module.exports = { criarVoz, criarFrases };
