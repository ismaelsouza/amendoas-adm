import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createPool } from 'mariadb';
import { createApp } from '../dist/server/app.js';
import { initDb } from '../dist/server/db/init.js';
import { seedPilot } from '../dist/server/db/pilot.js';

test('perfis do mesmo canal acumulam ações e uma sessão aberta passa a respeitar a revogação', async (t) => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  if (url?.protocol !== 'mariadb:' || url.pathname !== '/amendoas_test') {
    throw new Error('Configure TEST_DATABASE_URL para o banco de testes amendoas_test.');
  }
  const db = createPool(url.href);
  t.after(() => db.end());
  const [banco] = await db.query('SELECT DATABASE() AS nome');
  assert.equal(banco?.nome, 'amendoas_test');
  await initDb(db);
  const senha = randomBytes(24).toString('base64url');
  await seedPilot(db, senha, { resetPilotPasswords: true });
  const quando = '2026-12-01T15:00:00.000Z';
  const server = createApp(db, { secureCookie: false, agora: () => new Date(quando) }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  function request(rota, { cookie, token, body, method } = {}) {
    return fetch(base + rota, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(cookie && { Cookie: cookie }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }
  const loginCom = (login, canal = 'web') => request(`/sessao/${canal}`, { body: { login, senha } });
  async function entrar(login) {
    const resposta = await loginCom(login);
    assert.equal(resposta.status, 200);
    return { cookie: resposta.headers.get('set-cookie').split(';', 1)[0], conta: await resposta.json() };
  }
  function novaConta(perfis) {
    return { login: `acesso.${randomBytes(6).toString('hex')}`, nome: 'Operador fictício', perfis, senha };
  }
  const admin = await entrar('admin.piloto');
  async function cadastrar(perfis) {
    const resposta = await request('/usuarios', { ...admin, body: novaConta(perfis) });
    assert.equal(resposta.status, 201);
    return resposta.json();
  }
  const editar = (acesso, { id, nome, login }, perfis) =>
    request(`/usuarios/${id}`, { ...acesso, method: 'PATCH', body: { nome, login, perfis } });
  const historico = (acesso, id) => request(`/usuarios/${id}/historico-de-atribuicoes`, acesso);

  assert.equal((await request('/usuarios', { ...admin, body: novaConta(['balcao', 'inexistente']) })).status, 400);
  assert.equal((await request('/usuarios', { ...admin, body: novaConta(['estoque', 'estoque']) })).status, 400);
  const combinada = await cadastrar(['balcao', 'estoque']);
  const operador = await entrar(combinada.login);
  assert.deepEqual(operador.conta.perfis, ['balcao', 'estoque']);
  assert.equal((await loginCom(combinada.login, 'app')).status, 401);
  assert.equal((await editar(operador, combinada, ['administrador'])).status, 403);
  assert.equal((await historico(operador, combinada.id)).status, 403);

  const venda = {
    vendaId: randomUUID(), clienteId: 1, fechadoEm: quando,
    itens: [{ apresentacaoId: 1, quantidade: '1', precoUnitarioCentavos: 1875 }],
  };
  const vendedor = await loginCom('vendedor.piloto', 'app');
  assert.equal(vendedor.status, 200);
  const { token } = await vendedor.json();
  const campo = await request('/pedidos/campo', { token, body: venda });
  assert.equal(campo.status, 201);
  const pedidoCampo = await campo.json();
  assert.equal((await request(`/pedidos/${pedidoCampo.numero}/confirmacao`, { ...operador, body: {} })).status, 403);
  assert.equal((await request('/pedidos/campo', { ...operador, body: venda })).status, 403);

  const balcao = await request('/pedidos/balcao', { ...operador, body: { ...venda, retiradaImediata: false } });
  assert.equal(balcao.status, 201);
  const { numero } = await balcao.json();
  const codigo = randomUUID();
  const entrada = await request('/estoque/entradas', {
    ...operador, body: { entradaId: randomUUID(), apresentacaoId: 1,
      lotes: [{ codigo, validade: '2026-12-30', quantidade: '1' }] },
  });
  assert.equal(entrada.status, 201);
  const expedicao = await request(`/pedidos/${numero}/saidas`, operador);
  assert.equal(expedicao.status, 200);
  const { itens } = await expedicao.json();
  const lote = itens[0].lotes.find((lote) => lote.codigo === codigo);
  assert.ok(lote);
  const saida = await request(`/pedidos/${numero}/saidas`, {
    ...operador, body: {
      saidaId: randomUUID(), modalidade: 'frota_propria', lotes: [{ loteId: lote.loteId, quantidade: '1' }],
    },
  });
  assert.equal(saida.status, 201);
  const remessa = await saida.json();
  const receber = () => request(`/pedidos/${numero}/saidas/${remessa.numero}/recebimento`, {
    ...operador, body: { recebimentoId: randomUUID(), itens: [
      { apresentacaoId: 1, recebida: '1', recusada: '0' },
    ] },
  });
  assert.equal((await receber()).status, 201);

  assert.equal((await editar(admin, combinada, ['balcao'])).status, 200);
  assert.equal((await request(`/pedidos/${numero}/saidas`, operador)).status, 403);
  assert.equal((await receber()).status, 403);
  assert.equal((await request(`/pedidos/${numero}/entregas`, operador)).status, 200);
  assert.equal((await editar(admin, combinada, [])).status, 200);
  await initDb(db);
  assert.equal((await request('/pedidos', operador)).status, 401);
  assert.equal((await loginCom(combinada.login)).status, 401);
  const lista = await (await request('/usuarios', admin)).json();
  assert.deepEqual(lista.usuarios.find(({ id }) => id === combinada.id).perfis, []);
  const auditoria = await historico(admin, combinada.id);
  assert.equal(auditoria.status, 200);
  const { alteracoes } = await auditoria.json();
  assert.deepEqual(alteracoes.map(({ mudanca, perfil }) => [mudanca, perfil]), [
    ['retirado', 'balcao'], ['retirado', 'estoque'], ['adicionado', 'estoque'], ['adicionado', 'balcao'],
  ]);
  assert.ok(alteracoes.every(({ autor, autorId, quando: instante }) =>
    autor === admin.conta.nome && autorId === admin.conta.id && instante === quando));
  assert.equal((await editar(admin, combinada, ['balcao'])).status, 200);
  const reativada = await entrar(combinada.login);
  assert.equal(reativada.conta.id, combinada.id);
  assert.equal((await request('/pedidos', operador)).status, 401, 'Uma sessão revogada não volta a valer.');
  assert.equal((await request(`/pedidos/${numero}/entregas`, reativada)).status, 200);

  await t.test('Financeiro não tem acesso à fila nem a comandos sobre pedidos', async () => {
    const financeiro = await entrar((await cadastrar(['financeiro'])).login);
    assert.equal((await request('/pedidos', financeiro)).status, 403);
    assert.equal((await request(`/pedidos/${pedidoCampo.numero}/confirmacao`, { ...financeiro, body: {} })).status, 403);
    assert.equal((await request(`/pedidos/${numero}/entregas`, financeiro)).status, 403);
  });
  await t.test('duas remoções concorrentes preservam pelo menos um administrador', async () => {
    const outroAdmin = await entrar((await cadastrar(['administrador', 'estoque'])).login);
    assert.equal((await editar(admin, admin.conta, ['estoque'])).status, 409);
    const respostas = await Promise.all([
      editar(admin, outroAdmin.conta, ['estoque']),
      editar(outroAdmin, admin.conta, []),
    ]);
    assert.deepEqual(respostas.map(({ status }) => status).sort(), [200, 403]);
    const sobrevivente = respostas[0].ok ? admin : outroAdmin;
    const revogado = respostas[0].ok ? outroAdmin : admin;
    assert.equal((await request('/usuarios', sobrevivente)).status, 200);
    assert.equal((await request('/usuarios', revogado)).status, respostas[0].ok ? 403 : 401);
    // A carga fictícia em outros testes depende desta conta de origem.
    if (sobrevivente === outroAdmin) assert.equal((await editar(outroAdmin, admin.conta, ['administrador'])).status, 200);
  });
});
