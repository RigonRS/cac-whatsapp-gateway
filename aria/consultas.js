// ============================================================
// ARIA — ponte com o Python das consultas (aria/consultas/trabalhador.py).
// O Python fica ligado; se cair, é ligado de novo no próximo pedido.
// ============================================================
const { spawn } = require('child_process');
const path = require('path');
const readline = require('readline');

const LIMITE_MS = 20000;

function criarConsultas({ pastaDados, python = process.env.ARIA_PYTHON || 'python3' }) {
  let proc = null, seq = 0;
  const espera = new Map();

  function derrubar(p, motivo) {
    if (proc === p) proc = null;
    for (const [id, e] of espera) if (e.proc === p) { clearTimeout(e.t); espera.delete(id); e.reject(new Error(motivo)); }
  }
  function ligar() {
    if (proc) return proc;
    const p = spawn(python, ['-u', path.join(__dirname, 'consultas', 'trabalhador.py')], {
      stdio: ['pipe', 'pipe', 'pipe'],
      // "<-03>3" = horário de Brasília sem depender de arquivos de fuso no contêiner
      env: { ...process.env, ARIA_DADOS: pastaDados, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1',
        ...(process.platform === 'win32' ? {} : { TZ: '<-03>3' }), ANTHROPIC_API_KEY: '', AZURE_CLIENT_SECRET: '' },
    });
    proc = p;
    readline.createInterface({ input: p.stdout }).on('line', (linha) => {
      let r; try { r = JSON.parse(linha); } catch (e) { return; }
      const e = espera.get(r.id); if (!e) return;
      espera.delete(r.id); clearTimeout(e.t);
      if (r.ok) e.resolve(r.resultado); else e.reject(new Error(r.erro || 'erro na consulta'));
    });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-600); });
    p.stdin.on('error', () => {});
    p.on('error', (e) => derrubar(p, `Python não abriu: ${e.message}`));
    p.on('exit', (c) => { if (c) console.warn('[aria] consultas caíram:', err); derrubar(p, 'A consulta foi interrompida.'); });
    return p;
  }
  function consultar(nome, args = {}) {
    return new Promise((resolve, reject) => {
      const p = ligar(), id = ++seq;
      const t = setTimeout(() => {
        espera.delete(id); reject(new Error('A consulta demorou demais.'));
        try { p.kill(); } catch (e) {} // travou: o próximo pedido liga outro
      }, LIMITE_MS);
      espera.set(id, { resolve, reject, t, proc: p });
      p.stdin.write(JSON.stringify({ id, nome, args }) + '\n');
    });
  }
  return { consultar, ligar, desligar: () => { if (proc) proc.kill(); } };
}

module.exports = { criarConsultas };
