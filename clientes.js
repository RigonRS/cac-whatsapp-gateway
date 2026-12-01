// ============================================================
// CLIENTES — cache de clientes.json e casamento por telefone
// ============================================================
const { getClientes, getVinculosWhatsApp } = require('./graph');

let _cache = [];
let _ts = 0;
const TTL = 5 * 60 * 1000; // 5 min

// Só dígitos; devolve os últimos 8 (núcleo do número, ignorando país/DDD/nono dígito).
function chaveTelefone(v) {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(-8) : d;
}

// Aceita telefone (dígitos) ou jid ("5554...@s.whatsapp.net")
function chaveDe(v) {
  const s = String(v || '');
  const num = s.includes('@') ? s.split('@')[0] : s;
  return chaveTelefone(num);
}

async function atualizarCache(force = false) {
  if (!force && Date.now() - _ts < TTL && _cache.length) return _cache;
  try {
    _cache = (await getClientes()) || [];
    _ts = Date.now();
  } catch (e) {
    console.error('[clientes] erro ao ler clientes.json:', e.message);
  }
  return _cache;
}

// Vínculos manuais (página do WhatsApp do Gestão): { chave8: { tipo: 'cliente'|'clube'|'nenhum', id } }
let _vinc = {};
let _vincTs = 0;
async function vinculos() {
  if (Date.now() - _vincTs < TTL) return _vinc;
  try {
    const v = await getVinculosWhatsApp();
    _vinc = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    _vincTs = Date.now();
  } catch (e) { console.error('[clientes] erro ao ler whatsapp_vinculos.json:', e.message); }
  return _vinc;
}

// Devolve { id, Title, Celular } do cliente deste número, ou null.
// Vínculo manual vale primeiro: "nenhum" = desvinculado pelo operador; "cliente" = aquele cliente.
// Sem vínculo manual, casa pelo Celular do cadastro.
async function acharPorTelefone(v) {
  const alvo = chaveDe(v);
  if (!alvo || alvo.length < 8) return null;
  const lista = await atualizarCache();
  const vin = (await vinculos())[alvo];
  const tipo = vin ? (typeof vin === 'string' ? 'cliente' : vin.tipo) : null;
  if (tipo === 'nenhum') return null;
  if (tipo === 'cliente') {
    const id = typeof vin === 'string' ? vin : vin.id;
    const m = lista.find((cli) => String(cli.id) === String(id));
    if (m) return { id: m.id, Title: m.Title, Celular: m.Celular };
  }
  const c = lista.find((cli) => chaveTelefone(cli.Celular) === alvo);
  return c ? { id: c.id, Title: c.Title, Celular: c.Celular } : null;
}

// Clientes que têm este número como INTERMEDIADOR (quem fala pelo cliente no WhatsApp).
async function acharRepresentados(v) {
  const alvo = chaveDe(v);
  if (!alvo || alvo.length < 8) return [];
  const lista = await atualizarCache();
  return lista.filter((cli) => cli.PossuiIntermediador === 'sim' && chaveTelefone(cli.IntermediadorCelular) === alvo)
    .map((c) => ({ id: c.id, Title: c.Title }));
}

module.exports = { acharPorTelefone, acharRepresentados, atualizarCache };
