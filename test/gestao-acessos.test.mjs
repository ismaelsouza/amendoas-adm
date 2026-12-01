import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { createPool } from 'mariadb';
import { createApp } from '../dist/server/app.js';
import { initDb } from '../dist/server/db/init.js';
import { seedPilot } from '../dist/server/db/pilot.js';

const quando = '2026-12-01T15:00:00.000Z';
async function ambiente(t) {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  assert.equal(url?.protocol, 'mariadb:');
  assert.equal(url.pathname, '/amendoas_test');
  const db = createPool(url.href);
  t.after(() => db.end());
  await initDb(db);
  const senha = randomBytes(24).toString('base64url');
  await seedPilot(db, senha, { resetPilotPasswords: true });
  const server = createApp(db, { secureCookie: false, agora: () => new Date(quando) }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  async function api(rota, { acesso = {}, dados, metodo = dados === undefined ? 'GET' : 'POST', status = 200 } = {}) {
    const resposta = await fetch(base + rota, {
      method: metodo,
      headers: { ...acesso, ...(dados === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: JSON.stringify(dados),
    });
    assert.equal(resposta.status, status, `${metodo} ${rota}: ${await resposta.clone().text()}`);
    return { resposta, corpo: status === 204 ? null : await resposta.json() };
  }
  async function entrar(login, canal = 'web') {
    const { resposta, corpo } = await api('/sessao/' + canal, { dados: { login, senha } });
    return canal === 'web' ? { acesso: { Cookie: resposta.headers.get('set-cookie').split(';')[0] }, conta: corpo }
      : { acesso: { Authorization: `Bearer ${corpo.token}` }, conta: corpo.usuario };
  }
  const admin = await entrar('admin.piloto');
  async function criarConta(perfis, acesso = admin.acesso) {
    const nome = 'Conta fictícia ' + randomBytes(6).toString('hex');
    const login = nome.toLowerCase().replaceAll(/[^a-z0-9]/g, '.');
    return (await api('/usuarios', { acesso, dados: { nome, login, perfis, senha }, status: 201 })).corpo;
  }
  async function criarPerfil(permissoes) {
    const nome = 'Perfil fictício ' + randomBytes(6).toString('hex');
    return (await api('/perfis', { acesso: admin.acesso, dados: { nome, canal: 'web', permissoes }, status: 201 })).corpo;
  }
  return { api, entrar, admin, criarConta, criarPerfil, senha };
}

test('perfil personalizado dá acesso por ação e a edição vale na sessão já aberta', async (t) => {
  const { api, entrar, admin, criarConta, criarPerfil } = await ambiente(t);
  const fila = { acao: 'consultarPedidos', escopo: 'operacao' };
  const estoque = { acao: 'consultarEstoque', escopo: 'operacao' };
  const perfil = await criarPerfil([fila]);
  const conta = await criarConta([perfil.codigo]);
  const operador = await entrar(conta.login);
  assert.deepEqual(operador.conta.acessos[0].permissoes, [fila]);
  await api('/pedidos', operador);
  await api('/estoque/apresentacoes', { ...operador, status: 403 });
  await api('/perfis', { ...operador, status: 403 });
  await api('/perfis/' + perfil.codigo, {
    ...admin, metodo: 'PATCH', dados: { nome: perfil.nome, permissoes: [estoque] },
  });
  await api('/pedidos', { ...operador, status: 403 });
  await api('/estoque/apresentacoes', operador);
  for (const acao of ['confirmarCampo', 'aprovarCorrecao', 'cancelarPendente', 'gerirUsuarios']) {
    await api('/perfis/' + perfil.codigo, {
      ...admin, metodo: 'PATCH', dados: { nome: perfil.nome, permissoes: [{ acao, escopo: 'operacao' }] }, status: 400,
    });
  }
  await api('/perfis/administrador', {
    ...admin, metodo: 'PATCH', dados: { nome: 'Outro nome', permissoes: [] }, status: 409,
  });
  const { corpo: historico } = await api(`/perfis/${perfil.codigo}/historico`, admin);
  assert.deepEqual(historico.alteracoes.map(({ tipo }) => tipo), ['editado', 'criado']);
  assert.deepEqual(historico.alteracoes[0].antes.permissoes, [fila]);
  assert.deepEqual(historico.alteracoes[0].depois.permissoes, [estoque]);
  assert.equal(historico.alteracoes[0].autorId, admin.conta.id);
  assert.equal(historico.alteracoes[0].quando, quando);
});

test('desativação revoga acesso e a reativação restaura apenas os vínculos escolhidos', async (t) => {
  const { api, entrar, admin, criarConta, criarPerfil, senha } = await ambiente(t);
  const perfil = await criarPerfil([{ acao: 'consultarEstoque', escopo: 'operacao' }]);
  const conta = await criarConta(['balcao', perfil.codigo]);
  const outra = await criarConta([perfil.codigo]);
  const operador = await entrar(conta.login);
  const outroOperador = await entrar(outra.login);
  const rota = `/perfis/${perfil.codigo}/situacao`;
  const { corpo: previa } = await api(rota, admin);
  assert.deepEqual(previa.contas.map(({ id }) => id).sort(), [conta.id, outra.id].sort());
  const contasAfetadas = previa.contas.map(({ id }) => id);
  const situacaoDoPerfil = (dados, status = 200) => api(rota, { ...admin, metodo: 'PATCH', dados, status });
  await situacaoDoPerfil({ ativo: false, contasAfetadas: [conta.id] }, 409);
  await situacaoDoPerfil({ ativo: false, contasAfetadas });
  await api('/estoque/apresentacoes', { ...operador, status: 403 });
  await api('/pedidos', operador);
  await api('/pedidos', { ...outroOperador, status: 401 });
  assert.deepEqual((await api(rota, admin)).corpo.contas.map(({ id }) => id).sort(), contasAfetadas.sort());
  await situacaoDoPerfil({ ativo: true, contasAfetadas, restaurar: [conta.id] });
  await api('/estoque/apresentacoes', operador);
  await api('/sessao/web', { dados: { login: outra.login, senha }, status: 401 });
  const { corpo: historico } = await api(`/perfis/${perfil.codigo}/historico`, admin);
  assert.deepEqual(historico.alteracoes.map(({ tipo }) => tipo), ['reativado', 'desativado', 'criado']);
  assert.deepEqual(historico.alteracoes[0].contas.map(({ id }) => id), [conta.id]);

  const situacaoDaConta = (id, dados, status = 200) => api(`/usuarios/${id}/situacao`, { ...admin, metodo: 'PATCH', dados, status });
  await situacaoDaConta(admin.conta.id, { ativo: false }, 409);
  await api('/perfis/administrador/situacao', { ...admin, metodo: 'PATCH', dados: { ativo: false, contasAfetadas: [] }, status: 409 });
  await situacaoDaConta(conta.id, { ativo: false });
  await api('/pedidos', { ...operador, status: 401 });
  const { corpo: inativa } = await api('/usuarios', admin);
  assert.deepEqual(inativa.usuarios.find(({ id }) => id === conta.id).perfis.sort(), [perfil.codigo, 'balcao'].sort());
  await situacaoDaConta(conta.id, { ativo: true, perfis: ['administrador'] }, 400);
  await situacaoDaConta(conta.id, { ativo: true, perfis: ['balcao'] });
  const reativado = await entrar(conta.login);
  await api('/pedidos', reativado);
  await api('/estoque/apresentacoes', { ...reativado, status: 403 });
  await api('/pedidos', { ...operador, status: 401 });
  const { corpo: atribuicoes } = await api(`/usuarios/${conta.id}/historico-de-atribuicoes`, admin);
  assert.deepEqual(atribuicoes.situacoes.map(({ ativo, autorId, perfis }) => [ativo, autorId, perfis.sort()]), [
    [true, admin.conta.id, ['balcao']], [false, admin.conta.id, [perfil.codigo, 'balcao'].sort()],
  ]);
});

test('a mesma conta entra nos dois canais e a autoria usa os administradores ativos no momento da ação', async (t) => {
  const { api, entrar, admin, criarConta } = await ambiente(t);
  const mudar = (id, dados, status = 200) => api(`/usuarios/${id}/situacao`, { ...admin, metodo: 'PATCH', dados, status });
  const { corpo: { usuarios } } = await api('/usuarios', admin);
  for (const conta of usuarios.filter(({ id, ativo, perfis }) => id !== admin.conta.id && ativo && perfis.includes('administrador'))) {
    await mudar(conta.id, { ativo: false });
  }
  const atribuir = ({ id, nome, login }, perfis) => api(`/usuarios/${id}`, {
    ...admin, metodo: 'PATCH', dados: { nome, login, perfis },
  });
  await atribuir(admin.conta, ['administrador', 'vendedor']);
  const adminVendedor = await entrar(admin.conta.login, 'app');
  assert.equal(adminVendedor.conta.id, admin.conta.id);
  const gerente = await criarConta(['gerente', 'vendedor']);
  const gerenteWeb = await entrar(gerente.login);
  const gerenteApp = await entrar(gerente.login, 'app');
  assert.equal(gerenteWeb.conta.id, gerenteApp.conta.id);
  await api('/usuarios', { ...gerenteApp, status: 403 });

  async function preparar(vendedor) {
    const itens = [{ apresentacaoId: 1, quantidade: '2', precoUnitarioCentavos: 1875 }];
    const { corpo: pedido } = await api('/pedidos/campo', {
      ...vendedor, dados: { vendaId: randomUUID(), clienteId: 1, fechadoEm: quando, itens }, status: 201,
    });
    const { corpo: correcao } = await api(`/pedidos/campo/${pedido.numero}/correcoes`, {
      ...vendedor, dados: { correcaoId: randomUUID(), motivo: 'Cliente pediu mais um pacote', itens: [{ ...itens[0], quantidade: '3' }] }, status: 201,
    });
    return { pedido: pedido.numero, correcao: correcao.numero };
  }
  const confirmar = ({ pedido }, ator, status = 204) => api(`/pedidos/${pedido}/confirmacao`, { ...ator, dados: {}, status });
  const aprovar = ({ pedido, correcao }, ator, status = 200) => api(`/pedidos/${pedido}/correcoes/${correcao}/aprovacao`, { ...ator, dados: {}, status });
  async function conferirPendente({ pedido }, vendedor) {
    const { corpo } = await api(`/pedidos/campo/${pedido}`, vendedor);
    assert.equal(corpo.aguardaConfirmacao, true);
    assert.equal(corpo.itens[0].quantidade, '2');
    const { corpo: correcoes } = await api(`/pedidos/${pedido}/correcoes`, admin);
    assert.equal(correcoes.correcoes[0].situacao, 'pendente');
  }

  const vendaGerente = await preparar(gerenteApp);
  await confirmar(vendaGerente, gerenteWeb, 403);
  await aprovar(vendaGerente, gerenteWeb, 403);
  await conferirPendente(vendaGerente, gerenteApp);
  await api(`/pedidos/campo/${vendaGerente.pedido}`, { ...adminVendedor, status: 404 });
  await confirmar(vendaGerente, admin);
  await aprovar(vendaGerente, admin);

  const propria = await preparar(adminVendedor);
  await confirmar(propria, admin);
  await aprovar(propria, admin);
  const motivo = 'Aprovação pelo único Administrador ativo';
  const { corpo: fila } = await api('/pedidos', admin);
  assert.deepEqual(fila.pedidos.find(({ numero }) => numero === propria.pedido).confirmacao, {
    autorId: admin.conta.id, autor: admin.conta.nome, quando, motivo,
  });
  const { corpo: correcoes } = await api(`/pedidos/${propria.pedido}/correcoes`, admin);
  assert.equal(correcoes.correcoes[0].motivoAutorizacao, motivo);
  assert.equal(correcoes.correcoes[0].autorizadaEm, quando);
  assert.equal(correcoes.correcoes[0].autorizadaPor, admin.conta.nome);

  const segundo = await criarConta(['administrador']);
  await mudar(segundo.id, { ativo: false });
  const pendente = await preparar(adminVendedor);
  await conferirPendente(pendente, adminVendedor);
  await mudar(segundo.id, { ativo: true, perfis: ['administrador'] });
  await confirmar(pendente, admin, 403);
  await aprovar(pendente, admin, 403);
  await confirmar(pendente, gerenteWeb, 403);
  await aprovar(pendente, gerenteWeb, 403);
  await conferirPendente(pendente, adminVendedor);
  const outroAdmin = await entrar(segundo.login);
  await confirmar(pendente, outroAdmin);
  await aprovar(pendente, outroAdmin);
  const { corpo: expedicao } = await api(`/pedidos/${pendente.pedido}/saidas`, outroAdmin);
  assert.equal((await api(`/pedidos/campo/${pendente.pedido}`, adminVendedor)).corpo.aguardaConfirmacao, false);
  assert.deepEqual(expedicao.saidas, []);

  await atribuir(gerente, ['gerente']);
  await api('/pedidos/campo', { ...gerenteApp, status: 401 });
  await api('/pedidos', gerenteWeb);
  await atribuir(admin.conta, ['administrador']);
  await mudar(segundo.id, { ativo: false });
});

test('a imagem do ADM inicia e responde ao verificador de saúde após a migração', { timeout: 10_000 }, async (t) => {
  await ambiente(t);
  const reserva = createServer().listen(0, '127.0.0.1');
  await once(reserva, 'listening');
  const { port } = reserva.address();
  await new Promise((resolve) => reserva.close(resolve));
  const processo = spawn(process.execPath, ['dist/server/main.js'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), APP_ENV: 'dsv', DATABASE_URL: process.env.TEST_DATABASE_URL },
  });
  const terminou = once(processo, 'exit');
  t.after(async () => { processo.kill(); await terminou; });
  let erros = '';
  processo.stderr.on('data', (saida) => { erros += saida.toString(); });
  const iniciou = new Promise((resolve) => {
    processo.stdout.on('data', (saida) => {
      if (saida.toString().includes('Administrativo disponível')) resolve(true);
    });
  });
  assert.equal(await Promise.race([iniciou, terminou.then(() => false)]), true, erros);
  const resposta = await fetch(`http://127.0.0.1:${port}/api/v1/saude`);
  assert.equal(resposta.status, 200);
  assert.deepEqual(await resposta.json(), { status: 'ok', ambiente: 'dsv' });
});
