// ============================================================
// MICROSOFT GRAPH — token de app (client_credentials), leitura de clientes.json
// e ARQUIVAMENTO dos arquivos recebidos na pasta do cliente no SharePoint.
// Mesmos parâmetros do worker do portal (cac-portal/worker.js).
// ============================================================
const GRAPH = 'https://graph.microsoft.com/v1.0';
const DATA_FOLDER = 'cac-gestao-dados';
const DOCS_SITE = 'simonebpegoraro.sharepoint.com:/sites/SimonePegoraro';
const DOCS_PATH = "PRISCILA, ANDRIELI E MATHEUS/CR'S";
const SUBPASTA_RECEBIDOS = 'Recebidos Whatsapp';

const UPN = process.env.ONEDRIVE_UPN; // matheus@simonebpegoraro.onmicrosoft.com (dados JSON)

let _token = null;
let _tokenExp = 0;

async function getMsToken() {
  if (_token && Date.now() < _tokenExp - 60000) return _token;
  const res = await fetch(
    `https://login.microsoftonline.com/${process.env.AZURE_TENANT_ID}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: process.env.AZURE_CLIENT_ID,
        client_secret: process.env.AZURE_CLIENT_SECRET,
        scope: 'https://graph.microsoft.com/.default',
      }),
    }
  );
  if (!res.ok) throw new Error('Azure token: ' + (await res.text()));
  const j = await res.json();
  _token = j.access_token;
  _tokenExp = Date.now() + j.expires_in * 1000;
  return _token;
}

async function readJson(path) {
  const t = await getMsToken();
  const url = `${GRAPH}/users/${encodeURIComponent(UPN)}/drive/root:/${path}:/content`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${t}` } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`readJson ${path}: HTTP ${res.status}`);
  return res.json();
}

// Lê clientes.json do OneDrive de dados.
async function getClientes() {
  return (await readJson(`${DATA_FOLDER}/clientes.json`)) || [];
}
// Demais arquivos de dados do sistema (usados pelos relatórios automáticos).
async function getProcessos() {
  return (await readJson(`${DATA_FOLDER}/processos.json`)) || [];
}
async function getDocumentos() {
  return (await readJson(`${DATA_FOLDER}/documentos.json`)) || [];
}
async function getArmas() {
  return (await readJson(`${DATA_FOLDER}/armas.json`)) || [];
}
async function getOrcamentos() {
  return (await readJson(`${DATA_FOLDER}/orcamentos.json`)) || [];
}
// Cadastro de clubes de tiro (usado pelo renomeador para achar o clube pelo endereço da guia).
async function getClubes() {
  return (await readJson(`${DATA_FOLDER}/clubes.json`)) || [];
}
async function getDemandas() {
  return (await readJson(`${DATA_FOLDER}/demandas.json`)) || [];
}
// Lê um arquivo de dados "extra" (log de movimentações, acessos do portal, config de
// extras, etc.) pelo nome. SÓ é usado pelo endpoint do assistente, que tem a sua própria
// lista branca; mesmo assim validamos o nome aqui (nunca permite "../" nem clientes).
const ARQUIVOS_PERMITIDOS = new Set([
  'movimentacoes', 'acessos_portal', 'config_extras',
  'extras_avulsos', 'extras_pagos_mes', 'extras_ajustes',
  'valores_padrao', 'taxas_padrao',
]);
async function getArquivoDados(nome) {
  if (!ARQUIVOS_PERMITIDOS.has(String(nome))) throw new Error('Arquivo não liberado para o assistente.');
  return await readJson(`${DATA_FOLDER}/${nome}.json`); // pode ser array, objeto ou null
}
// Configuração dos relatórios automáticos (editada pela página de Configurações).
async function getConfigRelatorios() {
  return await readJson(`${DATA_FOLDER}/relatorios_whatsapp.json`);
}

// ---- SharePoint (site de documentos) ----
let _siteId = null;
async function getDocsSiteId() {
  if (_siteId) return _siteId;
  const t = await getMsToken();
  const res = await fetch(`${GRAPH}/sites/${DOCS_SITE}`, { headers: { Authorization: `Bearer ${t}` } });
  if (!res.ok) throw new Error(`site: HTTP ${res.status}`);
  _siteId = (await res.json()).id;
  return _siteId;
}

const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

// Cria uma subpasta (ignora se já existe). parentPath deve existir.
async function ensureFolderSite(parentPath, name) {
  const t = await getMsToken();
  const siteId = await getDocsSiteId();
  const url = `${GRAPH}/sites/${siteId}/drive/root:/${encPath(parentPath)}:/children`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }),
  });
  if (res.ok || res.status === 409) return true; // 409 = já existe
  throw new Error(`ensureFolder "${name}" em "${parentPath}": HTTP ${res.status} ${await res.text()}`);
}

// Salva um arquivo recebido na subpasta "Recebidos Whatsapp" da pasta do cliente.
// title = cliente.Title (nome exato da pasta). Retorna o item criado no Graph.
async function salvarArquivoCliente(title, filename, buffer, subpasta) {
  await ensureFolderSite(DOCS_PATH, title);
  await ensureFolderSite(`${DOCS_PATH}/${title}`, SUBPASTA_RECEBIDOS);
  // subpasta opcional dentro de "Recebidos Whatsapp" (ex.: "Enviado por Intermediador")
  if (subpasta) await ensureFolderSite(`${DOCS_PATH}/${title}/${SUBPASTA_RECEBIDOS}`, subpasta);
  const t = await getMsToken();
  const siteId = await getDocsSiteId();
  const fullPath = `${DOCS_PATH}/${title}/${SUBPASTA_RECEBIDOS}/${subpasta ? subpasta + '/' : ''}${filename}`;
  // "rename": dois arquivos diferentes com o mesmo nome (ex.: "documento.pdf") ficam os dois na pasta.
  const url = `${GRAPH}/sites/${siteId}/drive/root:/${encPath(fullPath)}:/content?@microsoft.graph.conflictBehavior=rename`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/octet-stream' },
    body: buffer,
  });
  if (!res.ok) throw new Error(`upload "${filename}": HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

// Grava (ou substitui) um arquivo num caminho do site (as pastas já precisam existir).
async function salvarArquivoSite(caminho, buffer, tipo = 'application/octet-stream') {
  const t = await getMsToken();
  const siteId = await getDocsSiteId();
  const res = await fetch(`${GRAPH}/sites/${siteId}/drive/root:/${encPath(caminho)}:/content`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${t}`, 'Content-Type': tipo },
    body: buffer,
  });
  if (!res.ok) throw new Error(`upload "${caminho}": HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

// ---- Pasta "DOCUMENTOS PORTAL" do cliente (importação de documentos no Gestão) ----
const SUBPASTA_PORTAL = 'DOCUMENTOS PORTAL';

// Arquivos (sem subpastas) de uma pasta do site. null = pasta não existe.
async function listarPastaSite(folderPath) {
  const t = await getMsToken();
  const siteId = await getDocsSiteId();
  let url = `${GRAPH}/sites/${siteId}/drive/root:/${encPath(folderPath)}:/children`
    + '?$select=id,name,size,eTag,cTag,webUrl,lastModifiedDateTime,file&$top=999';
  const itens = [];
  while (url) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${t}` } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`listar "${folderPath}": HTTP ${res.status}`);
    const j = await res.json();
    itens.push(...(j.value || []).filter((i) => i.file));
    url = j['@odata.nextLink'] || null;
  }
  return itens;
}

// Nome da pasta = cliente.Title. Tenta as formas NFC e NFD do nome (acentos),
// como o worker do portal (cac-portal/worker.js, listFolderSite).
async function listarDocumentosPortal(title) {
  const tentadas = new Set();
  for (const nome of [title, title.normalize('NFC'), title.normalize('NFD')]) {
    if (tentadas.has(nome)) continue;
    tentadas.add(nome);
    const pasta = `${DOCS_PATH}/${nome}/${SUBPASTA_PORTAL}`;
    const itens = await listarPastaSite(pasta);
    if (itens !== null) return { pasta, itens };
  }
  return null;
}

async function baixarArquivo(itemId) {
  const t = await getMsToken();
  const siteId = await getDocsSiteId();
  const res = await fetch(`${GRAPH}/sites/${siteId}/drive/items/${encodeURIComponent(itemId)}/content`, {
    headers: { Authorization: `Bearer ${t}` },
  });
  if (!res.ok) throw new Error(`baixar arquivo: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// Renomeia um arquivo do site. Se já existir outro com o mesmo nome, o Graph recusa (409).
async function renomearArquivo(itemId, novoNome) {
  const t = await getMsToken();
  const siteId = await getDocsSiteId();
  const res = await fetch(`${GRAPH}/sites/${siteId}/drive/items/${encodeURIComponent(itemId)}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: novoNome }),
  });
  if (res.status === 409) throw new Error('já existe outro arquivo com esse nome na pasta');
  if (!res.ok) throw new Error(`renomear: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

// Pasta "Docs Vencidos" na pasta principal do cliente (ao lado de DOCUMENTOS PORTAL).
const SUBPASTA_VENCIDOS = 'Docs Vencidos';

// Id de uma pasta do site pelo caminho (cria a última parte se não existir).
async function idPastaSite(parentPath, nome) {
  await ensureFolderSite(parentPath, nome);
  const t = await getMsToken();
  const siteId = await getDocsSiteId();
  const res = await fetch(`${GRAPH}/sites/${siteId}/drive/root:/${encPath(`${parentPath}/${nome}`)}?$select=id`, { headers: { Authorization: `Bearer ${t}` } });
  if (!res.ok) throw new Error(`pasta "${nome}": HTTP ${res.status}`);
  return (await res.json()).id;
}

// Move um arquivo para outra pasta (pelo id). Se já existir um arquivo com o mesmo nome lá,
// o Graph renomeia o que chega (ex.: "arquivo 1.pdf").
async function moverArquivo(itemId, pastaDestinoId) {
  const t = await getMsToken();
  const siteId = await getDocsSiteId();
  const res = await fetch(`${GRAPH}/sites/${siteId}/drive/items/${encodeURIComponent(itemId)}?@microsoft.graph.conflictBehavior=rename`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentReference: { id: pastaDestinoId } }),
  });
  if (!res.ok) throw new Error(`mover: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

// Todos os arquivos da pasta principal do cliente e das subpastas (até "profundidade" níveis).
// Cada item ganha "caminho" (pasta onde está). null = pasta do cliente não existe.
async function listarArvoreCliente(title, profundidade = 3) {
  const t = await getMsToken();
  const siteId = await getDocsSiteId();
  const listar = async (pasta) => {
    let url = `${GRAPH}/sites/${siteId}/drive/root:/${encPath(pasta)}:/children?$select=id,name,size,eTag,cTag,webUrl,lastModifiedDateTime,file,folder&$top=999`;
    const itens = [];
    while (url) {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${t}` } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`listar "${pasta}": HTTP ${res.status}`);
      const j = await res.json();
      itens.push(...(j.value || []));
      url = j['@odata.nextLink'] || null;
    }
    return itens;
  };
  for (const nome of [...new Set([title, title.normalize('NFC'), title.normalize('NFD')])]) {
    const raiz = `${DOCS_PATH}/${nome}`;
    const primeiros = await listar(raiz);
    if (primeiros === null) continue;
    const arquivos = [];
    const fila = [{ pasta: raiz, itens: primeiros, nivel: 0 }];
    while (fila.length) {
      const { pasta, itens, nivel } = fila.shift();
      for (const it of itens) {
        if (it.file) arquivos.push({ ...it, caminho: pasta });
        else if (it.folder && nivel < profundidade) {
          const sub = await listar(`${pasta}/${it.name}`);
          if (sub) fila.push({ pasta: `${pasta}/${it.name}`, itens: sub, nivel: nivel + 1 });
        }
      }
    }
    return { pasta: raiz, arquivos };
  }
  return null;
}

// Vínculos manuais número -> cadastro feitos na página do WhatsApp do Gestão
async function getVinculosWhatsApp() {
  return await readJson(`${DATA_FOLDER}/whatsapp_vinculos.json`);
}

// ---- Uso INTERNO da Aria (aria/dados.js). Nenhuma rota HTTP devolve isto: aqui vem tudo. ----
// Nome (sem .json) -> eTag de cada arquivo da pasta de dados, numa consulta só.
async function listarDadosInterno() {
  const t = await getMsToken();
  let url = `${GRAPH}/users/${encodeURIComponent(UPN)}/drive/root:/${DATA_FOLDER}:/children?$select=name,eTag,file&$top=999`;
  const mapa = new Map();
  while (url) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${t}` } });
    if (!res.ok) throw new Error(`listar dados: HTTP ${res.status}`);
    const j = await res.json();
    for (const i of j.value || []) if (i.file && i.name.endsWith('.json')) mapa.set(i.name.slice(0, -5), i.eTag);
    url = j['@odata.nextLink'] || null;
  }
  return mapa;
}
async function lerDadosInterno(nome) {
  if (!/^[a-z_]+$/.test(String(nome))) throw new Error('Nome de arquivo inválido.');
  return readJson(`${DATA_FOLDER}/${nome}.json`);
}

// ---- Pastas de documentos (aria/documentos). Sempre pelo id do item, nunca por caminho digitado. ----
async function pedir(url, opt = {}, aceita = []) {
  for (let tent = 1; ; tent++) {
    const t = await getMsToken();
    const res = await fetch(url.startsWith('http') ? url : GRAPH + url, { ...opt, headers: { Authorization: `Bearer ${t}`, ...(opt.headers || {}) }, signal: AbortSignal.timeout(60000) });
    if (res.ok || aceita.includes(res.status)) return res;
    if ((res.status === 429 || res.status >= 500) && tent < 4) { await new Promise((r) => setTimeout(r, Math.min(10000, (Number(res.headers.get('Retry-After')) || tent) * 1000))); continue; }
    throw Object.assign(new Error(`OneDrive: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`), { status: res.status });
  }
}
const CAMPOS_ITEM = 'id,name,size,eTag,cTag,webUrl,createdDateTime,lastModifiedDateTime,file,folder,parentReference';
const noSite = async (resto) => `/sites/${await getDocsSiteId()}/drive/${resto}`;
async function pastaPorCaminho(caminho) {
  const r = await pedir(await noSite(`root:/${encPath(caminho)}?$select=${CAMPOS_ITEM}`), {}, [404]);
  return r.status === 404 ? null : r.json();
}
// Pasta mãe do cliente (nome exato do cadastro, nas duas formas de escrever acento).
async function pastaMaeCliente(title) {
  const nome = String(title || '').trim(); if (!nome) return null;
  for (const n of [...new Set([nome, nome.normalize('NFC'), nome.normalize('NFD')])]) { const p = await pastaPorCaminho(`${DOCS_PATH}/${n}`); if (p && p.folder) return p; }
  return null;
}
async function listarFilhos(itemId) {
  let url = await noSite(`items/${encodeURIComponent(itemId)}/children?$select=${CAMPOS_ITEM}&$top=999`);
  const out = [];
  while (url) { const j = await (await pedir(url)).json(); out.push(...(j.value || [])); url = j['@odata.nextLink'] || null; }
  return out;
}
async function listarPastasClientes() {
  const raiz = await pastaPorCaminho(DOCS_PATH); if (!raiz) throw new Error('Pasta dos clientes não encontrada.');
  return (await listarFilhos(raiz.id)).filter((i) => i.folder);
}
async function criarPastaEm(paiId, nome) {
  const r = await pedir(await noSite(`items/${encodeURIComponent(paiId)}/children`), { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: nome, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }) }, [409]);
  if (r.status !== 409) return { ...(await r.json()), criada: true };
  const ja = (await listarFilhos(paiId)).find((i) => i.folder && i.name.toLowerCase() === nome.toLowerCase());
  if (!ja) throw new Error(`Não consegui criar a pasta "${nome}".`);
  return ja;
}
// null = já existe um arquivo com esse nome (nunca substitui)
async function enviarParaPasta(pastaId, nome, buffer, tipo = 'application/pdf') {
  const r = await pedir(await noSite(`items/${encodeURIComponent(pastaId)}:/${encodeURIComponent(nome)}:/content?@microsoft.graph.conflictBehavior=fail`),
    { method: 'PUT', headers: { 'Content-Type': tipo }, body: buffer }, [409]);
  return r.status === 409 ? null : r.json();
}
async function itemPorId(id) {
  const r = await pedir(await noSite(`items/${encodeURIComponent(id)}?$select=${CAMPOS_ITEM}`), {}, [404]);
  return r.status === 404 ? null : r.json();
}
// Vai para a Lixeira do SharePoint (dá para restaurar).
async function mandarParaLixeira(id) { await pedir(await noSite(`items/${encodeURIComponent(id)}`), { method: 'DELETE' }, [404]); }

// ---- Gravação com conferência de versão (aria/documentos/gravar.js) ----
const doDados = (nome) => { if (!/^[a-z_]+$/.test(String(nome))) throw new Error('Nome de arquivo inválido.'); return `/users/${encodeURIComponent(UPN)}/drive/root:/${DATA_FOLDER}/${nome}.json`; };
// A versão vem ANTES do conteúdo: se alguém gravar entre um e outro, a gravação é recusada e refeita.
async function lerComVersao(nome) {
  const r = await pedir(doDados(nome) + '?$select=id,eTag', {}, [404]);
  if (r.status === 404) return { versao: null, dados: null };
  const versao = (await r.json()).eTag;
  return { versao, dados: await (await pedir(doDados(nome) + ':/content')).json() };
}
// Devolve a nova versão, ou null se outra pessoa gravou antes. modo: 'direto' ou 'sessao'.
async function gravarSeIgual(nome, dados, versao, modo = 'direto') {
  const corpo = Buffer.from(JSON.stringify(dados), 'utf8'), se = versao ? { 'If-Match': versao } : {};
  if (modo === 'direto') {
    const r = await pedir(doDados(nome) + ':/content', { method: 'PUT', headers: { 'Content-Type': 'application/json', ...se }, body: corpo }, [409, 412, 423]);
    return r.ok ? (await r.json()).eTag : null;
  }
  const s = await pedir(doDados(nome) + ':/createUploadSession', { method: 'POST', headers: { 'Content-Type': 'application/json', ...se },
    body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } }) }, [409, 412, 423]);
  if (!s.ok) return null;
  const { uploadUrl } = await s.json();
  const passo = 327680 * 30; let fim = null; // pedaços de ~9 MB (múltiplo exigido pela Microsoft)
  for (let i = 0; i < corpo.length; i += passo) {
    const p = corpo.subarray(i, i + passo);
    const r = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Range': `bytes ${i}-${i + p.length - 1}/${corpo.length}` }, body: p, signal: AbortSignal.timeout(60000) });
    if ([409, 412, 423].includes(r.status)) return null;
    if (!r.ok) throw new Error(`gravar ${nome}: HTTP ${r.status}`);
    if (r.status !== 202) fim = await r.json();
  }
  return fim && fim.eTag;
}
async function apagarTesteDados(nome) {
  if (nome !== 'teste_aria') throw new Error('Só apago o meu arquivo de teste.');
  await pedir(doDados(nome), { method: 'DELETE' }, [404]);
}

module.exports = { pastaMaeCliente, listarFilhos, listarPastasClientes, criarPastaEm, enviarParaPasta, itemPorId, mandarParaLixeira, lerComVersao, gravarSeIgual, apagarTesteDados, listarDadosInterno, lerDadosInterno, getVinculosWhatsApp, listarArvoreCliente, idPastaSite, moverArquivo, SUBPASTA_VENCIDOS, getClubes, salvarArquivoSite, getMsToken, getClientes, getProcessos, getDocumentos, getArmas, getOrcamentos, getDemandas, getArquivoDados, getConfigRelatorios, salvarArquivoCliente, listarDocumentosPortal, baixarArquivo, renomearArquivo, DOCS_PATH, SUBPASTA_RECEBIDOS, SUBPASTA_PORTAL };
