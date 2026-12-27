// ============================================================
// ARIA / DOCUMENTOS — leitura por script (ler.py), sem custo.
// Um documento por vez e com prioridade baixa: o servidor tem 1 núcleo e o WhatsApp vem primeiro.
// O resultado fica guardado pelo conteúdo do arquivo: o mesmo arquivo nunca é lido duas vezes.
// ============================================================
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const VERSAO = '1';            // mudou o ler.py? Mude aqui para reler
const PRAZO_MS = 120000;
const LEGIVEL = /\.(pdf|jpe?g|png|heic|docx?)$/i;

function criarLeitor({ db, python = process.env.ARIA_PYTHON || 'python3' }) {
  const st = db.prepare('SELECT * FROM leituras WHERE hash = ?');
  const stLeitura = db.prepare(`INSERT INTO leituras (hash, versao, leitura, ts) VALUES (?, ?, ?, ?)
    ON CONFLICT(hash) DO UPDATE SET versao = excluded.versao, leitura = excluded.leitura, ts = excluded.ts`);
  const stVisao = db.prepare('UPDATE leituras SET visao = ? WHERE hash = ?');
  const hashDe = (b) => crypto.createHash('sha256').update(b).digest('hex');

  let fila = Promise.resolve();
  const naVez = (fn) => { const p = fila.then(fn); fila = p.catch(() => {}); return p; };

  function rodar(args) {
    return new Promise((ok, erro) => {
      const cmd = [path.join(__dirname, 'ler.py'), ...args];
      const [exe, a] = process.platform === 'win32' ? [python, cmd] : ['nice', ['-n', '15', python, ...cmd]];
      const p = spawn(exe, a, { env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1', OMP_THREAD_LIMIT: '1', ANTHROPIC_API_KEY: '', AZURE_CLIENT_SECRET: '' } });
      let out = '', err = '';
      const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) {} erro(new Error('A leitura demorou demais.')); }, PRAZO_MS);
      p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err = (err + d).slice(-400); });
      p.on('error', (e) => { clearTimeout(t); erro(e); });
      p.on('close', (c) => { clearTimeout(t); if (c) return erro(new Error('leitor: ' + err.trim().split('\n').pop())); try { ok(JSON.parse(out.trim().split('\n').pop())); } catch (e) { erro(new Error('O leitor devolveu uma resposta inválida.')); } });
    });
  }
  async function comArquivo(buffer, fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-doc-'));
    try { const f = path.join(dir, 'entrada'); fs.writeFileSync(f, buffer, { mode: 0o600 }); return await fn(f, dir); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  async function ler(buffer) {
    const hash = hashDe(buffer), ja = st.get(hash);
    if (ja && ja.versao === VERSAO) return { hash, leitura: JSON.parse(ja.leitura), visao: ja.visao ? JSON.parse(ja.visao) : null };
    const leitura = await naVez(() => comArquivo(buffer, (f) => rodar(['ler', f])));
    stLeitura.run(hash, VERSAO, JSON.stringify(leitura), Date.now());
    const visao = st.get(hash).visao;
    return { hash, leitura, visao: visao ? JSON.parse(visao) : null };
  }
  const guardarVisao = (hash, v) => stVisao.run(JSON.stringify(v), hash);
  const paraPdf = (buffer) => naVez(() => comArquivo(buffer, async (f, dir) => { const s = path.join(dir, 'saida.pdf'); await rodar(['pdf', f, s]); return fs.readFileSync(s); }));
  const imagens = (buffer, paginas = 3) => naVez(() => comArquivo(buffer, async (f, dir) => (await rodar(['imagens', f, dir, String(paginas)])).map((i) => ({ base64: fs.readFileSync(i.arquivo).toString('base64'), largura: i.largura, altura: i.altura }))));

  // Primeira leitura assim que o arquivo chega pelo WhatsApp (só script), para o pedido sair rápido depois.
  function adiantar({ bancoWhats, pastaMidia, intervalo = 60000 }) {
    const guarda = db.prepare(`INSERT INTO config (chave, valor) VALUES ('adiantado_ate', ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor`);
    let rodando = false;
    async function passo() {
      if (rodando || !fs.existsSync(bancoWhats)) return; rodando = true;
      try {
        const c = db.prepare(`SELECT valor FROM config WHERE chave = 'adiantado_ate'`).get();
        let ate = c ? Number(c.valor) : Math.floor(Date.now() / 1000) - 3 * 86400;
        const w = new (require('better-sqlite3'))(bancoWhats, { readonly: true, fileMustExist: true });
        let l; try { l = w.prepare(`SELECT ts, media_name, media_url FROM messages WHERE from_me = 0 AND saved_path IS NOT NULL AND media_url IS NOT NULL AND ts > ? ORDER BY ts LIMIT 10`).all(ate); } finally { w.close(); }
        for (const m of l) {
          const arq = path.join(pastaMidia, path.basename(decodeURIComponent(String(m.media_url).replace('/media/', '').split('?')[0])));
          if (LEGIVEL.test(m.media_name || arq) && fs.existsSync(arq) && fs.statSync(arq).size < 25e6) { try { await ler(fs.readFileSync(arq)); } catch (e) { console.warn('[aria] leitura adiantada:', e.message); } }
          guarda.run(String(m.ts));
        }
      } catch (e) { console.warn('[aria] leitura adiantada:', e.message); } finally { rodando = false; }
    }
    const t = setInterval(passo, intervalo); t.unref(); return passo;
  }
  return { ler, guardarVisao, paraPdf, imagens, adiantar, LEGIVEL };
}
module.exports = { criarLeitor };
