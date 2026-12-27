// ============================================================
// ARIA — memória: regras que o Matheus ou a Simone ensinaram.
// Regra geral vai no começo de cada conversa. Regra de um cliente só aparece quando
// a Aria consulta aquele cliente.
// ============================================================
const MAX_TEXTO = 400;
const MAX_GERAIS = 60;

function criarMemoria({ db, agora = Date.now }) {
  const limpar = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXTO);
  const listar = () => db.prepare('SELECT * FROM memoria ORDER BY cliente_nome IS NOT NULL, cliente_nome, id').all();
  const gerais = () => db.prepare('SELECT id, texto FROM memoria WHERE cliente_id IS NULL ORDER BY id').all();
  const doCliente = (id) => db.prepare('SELECT id, texto FROM memoria WHERE cliente_id = ? ORDER BY id').all(String(id));

  function gravar({ texto, clienteId = null, clienteNome = null, autor }) {
    const t = limpar(texto);
    if (t.length < 4) throw new Error('A regra está vazia.');
    const cid = clienteId ? String(clienteId) : null;
    const igual = db.prepare('SELECT id FROM memoria WHERE cliente_id IS ? AND lower(texto) = lower(?)').get(cid, t);
    if (igual) return { id: igual.id, texto: t, repetida: true };
    if (!cid && gerais().length >= MAX_GERAIS) throw new Error(`Já existem ${MAX_GERAIS} regras gerais. Apague alguma antes.`);
    const r = db.prepare('INSERT INTO memoria (cliente_id, cliente_nome, texto, autor, ts) VALUES (?, ?, ?, ?, ?)')
      .run(cid, cid ? clienteNome : null, t, autor || null, agora());
    return { id: r.lastInsertRowid, texto: t };
  }
  function editar(id, texto) {
    const t = limpar(texto);
    if (t.length < 4) throw new Error('A regra está vazia.');
    return db.prepare('UPDATE memoria SET texto = ? WHERE id = ?').run(t, Number(id)).changes > 0;
  }
  const apagar = (id) => db.prepare('DELETE FROM memoria WHERE id = ?').run(Number(id)).changes > 0;

  return { listar, gerais, doCliente, gravar, editar, apagar };
}

module.exports = { criarMemoria };
