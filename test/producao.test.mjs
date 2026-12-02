import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createPool } from 'mariadb';
import { createApp } from '../dist/server/app.js';
import { initDb } from '../dist/server/db/init.js';
import { hashPassword } from '../dist/server/password.js';

async function ambiente(t) {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  assert.equal(url?.protocol, 'mariadb:');
  assert.equal(url.pathname, '/amendoas_test');
  const db = createPool(url.href);
  t.after(() => db.end());
  await initDb(db);
  const agora = () => new Date('2026-12-12T12:00:00.000Z');
  const server = createApp(db, { secureCookie: false, agora }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const sufixo = randomBytes(6).toString('hex');
  const senha = randomBytes(24).toString('base64url');
  const hash = await hashPassword(senha);
  const request = (rota, cookie, body, method = body === undefined ? 'GET' : 'POST') => fetch(base + rota, {
    method,
    headers: { ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  async function entrar(perfil) {
    const login = `${perfil}.${sufixo}`;
    const { insertId } = await db.query('INSERT INTO usuarios (nome, login, senha_hash) VALUES (?, ?, ?)', [perfil, login, hash]);
    await db.query('INSERT INTO usuarios_perfis (usuario_id, perfil_codigo) VALUES (?, ?)', [insertId, perfil]);
    const resposta = await request('/sessao/web', null, { login, senha });
    assert.equal(resposta.status, 200);
    return resposta.headers.get('set-cookie').split(';', 1)[0];
  }
  const admin = await entrar('administrador');
  const estoque = await entrar('estoque');
  const producao = await entrar('producao');
  async function dados(rota, acesso, body, status = 200) {
    const resposta = await request(rota, acesso, body);
    const payload = await resposta.json();
    assert.equal(resposta.status, status, JSON.stringify(payload));
    return payload;
  }
  async function cadastrar(nome, dadosApresentacao) {
    const nomeUnico = `${nome} ${sufixo}`;
    const { id } = await dados('/produtos', admin, {
      cadastroId: randomUUID(), nome: nomeUnico,
      apresentacao: { nome, precoPadraoCentavos: 0, ...dadosApresentacao },
    }, 201);
    const { produtos } = await dados(`/produtos?busca=${encodeURIComponent(nomeUnico)}`, admin);
    return produtos.find((produto) => produto.id === id).apresentacoes[0].id;
  }
  return { db, admin, estoque, producao, request, dados, cadastrar, agora, entrar };
}

test('Estoque transfere só o material entregue e a Produção acompanha o restante na mesma solicitação', async (t) => {
  const { admin, estoque, producao, request, dados, cadastrar } = await ambiente(t);
  const embalagem = await cadastrar('Embalagem para 250 g', { unidade: 'unidade', tipoMaterial: 'embalagem', usoInterno: true });
  const outra = await cadastrar('Embalagem para 500 g', { unidade: 'unidade', tipoMaterial: 'embalagem', usoInterno: true });
  const rota = '/materiais/solicitacoes';
  const saldo = async () => (await dados('/materiais', producao)).materiais.find(({ id }) => id === embalagem);
  const catalogo = await dados('/cadastros/balcao', admin);
  assert.ok(catalogo.apresentacoes.every(({ id }) => id !== embalagem && id !== outra));
  const embalagemExistente = await cadastrar('Caixa reaproveitada', { unidade: 'caixa' });
  const fichas = await dados('/produtos?busca=Caixa%20reaproveitada', admin);
  const ficha = fichas.produtos.find(({ apresentacoes }) => apresentacoes.some(({ id }) => id === embalagemExistente));
  const alterar = { versao: ficha.versao, nome: ficha.nome, apresentacoes: [{ id: embalagemExistente, usoInterno: true }] };
  assert.equal((await request(`/produtos/${ficha.id}`, admin, alterar, 'PATCH')).status, 422);
  alterar.apresentacoes[0].tipoMaterial = 'embalagem';
  assert.equal((await request(`/produtos/${ficha.id}`, admin, alterar, 'PATCH')).status, 204);
  assert.ok((await dados('/materiais', producao)).materiais.some(({ id, tipoMaterial }) => id === embalagemExistente && tipoMaterial === 'embalagem'));
  assert.ok((await dados('/cadastros/balcao', admin)).apresentacoes.every(({ id }) => id !== embalagemExistente));
  assert.equal((await request('/materiais', null)).status, 401);
  assert.equal((await request('/materiais/contagens', producao, {})).status, 403);
  const contagem = {
    operacaoId: randomUUID(), materialId: embalagem, local: 'deposito', lotes: [{ quantidade: '120' }],
  };
  await dados('/materiais/contagens', estoque, contagem, 201);
  await dados('/materiais/contagens', estoque, contagem, 200);
  assert.equal((await request('/materiais/contagens', estoque, { ...contagem, operacaoId: randomUUID() })).status, 409);
  assert.equal((await saldo()).disponivelDeposito, '120');
  assert.equal((await saldo()).disponivelProducao, '0');

  const solicitacao = { operacaoId: randomUUID(), itens: [{ materialId: embalagem, quantidade: '100' }] };
  assert.equal((await request(rota, estoque, solicitacao)).status, 403);
  const { numero } = await dados(rota, producao, solicitacao, 201);
  assert.deepEqual(await dados(rota, producao, solicitacao), { numero });
  assert.equal((await saldo()).disponivelDeposito, '120');
  const loteId = (await saldo()).lotes[0].loteId;
  const entrega = { operacaoId: randomUUID(), lotes: [{ loteId, quantidade: '60' }] };
  const confirmar = `${rota}/${numero}/entregas`;
  assert.equal((await request(confirmar, producao, entrega)).status, 403);
  const [primeira, repetida] = await Promise.all([
    request(confirmar, estoque, entrega), request(confirmar, estoque, entrega),
  ]);
  assert.deepEqual([primeira.status, repetida.status].sort(), [200, 201]);
  assert.equal((await saldo()).disponivelDeposito, '60');
  assert.equal((await saldo()).disponivelProducao, '60');
  const ver = async () => (await dados(rota, producao)).solicitacoes.find((item) => item.numero === numero);
  const parcial = await ver();
  assert.deepEqual(parcial.itens.map(({ pedida, entregue, pendente }) => [pedida, entregue, pendente]), [['100', '60', '40']]);
  assert.equal(parcial.entregas.length, 1);
  assert.equal((await request(confirmar, estoque, { ...entrega, operacaoId: randomUUID() })).status, 409);
  await dados(confirmar, estoque, { operacaoId: randomUUID(), lotes: [{ loteId, quantidade: '40' }] }, 201);
  const atendida = await ver();
  assert.deepEqual(atendida.itens.map(({ pedida, entregue, pendente }) => [pedida, entregue, pendente]), [['100', '100', '0']]);
  assert.equal(atendida.entregas.length, 2);
  assert.equal((await saldo()).disponivelDeposito, '20');
  assert.equal((await saldo()).disponivelProducao, '100');
});

test('fracionamento consome granel uma vez e só a entrada conferida libera os lotes para despacho', async (t) => {
  const { db, admin, estoque, producao, request, dados, cadastrar, entrar } = await ambiente(t);
  const origem = await cadastrar('Castanha a granel', { unidade: 'kg', tipoMaterial: 'materia_prima' });
  const produto = await cadastrar('Castanha em pacote 250 g', { unidade: 'pacote' });
  const criarChefia = await dados('/perfis', admin, { canal: 'web', nome: 'Chefia fictícia', permissoes: [
    { acao: 'consultarFracionamentos', escopo: 'operacao' }, { acao: 'encaminharFracionamento', escopo: 'operacao' },
  ] }, 201);
  const chefia = await entrar(criarChefia.codigo);
  const lotes = [
    { codigo: 'SOBRA', validade: '2026-12-13', quantidade: '0.100' },
    { codigo: 'A17', validade: '2026-12-14', quantidade: '1.550' },
    { codigo: 'B24', validade: '2026-12-15', quantidade: '0.550' },
    { codigo: 'D02', validade: '2026-12-20', quantidade: '0.505' },
  ];
  await dados('/estoque/entradas', estoque, { entradaId: randomUUID(), apresentacaoId: origem, lotes }, 201);
  const saldo = async () => (await dados('/materiais', producao)).materiais.find(({ id }) => id === origem);
  assert.equal((await saldo()).disponivelDeposito, '2.705');
  assert.equal((await request('/materiais/contagens', estoque, {
    operacaoId: randomUUID(), materialId: origem, local: 'deposito', lotes,
  })).status, 409, 'O granel já registrado no estoque não vira uma segunda entrada.');
  const { numero: solicitacao } = await dados('/materiais/solicitacoes', producao, {
    operacaoId: randomUUID(), itens: [{ materialId: origem, quantidade: '2.705' }],
  }, 201);
  const ids = Object.fromEntries((await saldo()).lotes.map(({ loteId, codigo }) => [codigo, loteId]));
  await dados(`/materiais/solicitacoes/${solicitacao}/entregas`, estoque, {
    operacaoId: randomUUID(), lotes: lotes.map(({ codigo, quantidade }) => ({ loteId: ids[codigo], quantidade })),
  }, 201);
  assert.deepEqual([(await saldo()).disponivelDeposito, (await saldo()).disponivelProducao], ['0.000', '2.705']);
  const rota = '/producao/fracionamentos';
  const sugeridos = await dados(`${rota}/sugestao`, producao, { materialId: origem, pesoUnitario: '0.250', quantidade: '8' });
  assert.deepEqual(sugeridos.lotes.map(({ codigo, quantidade }) => [codigo, quantidade]), [['A17', '6'], ['B24', '2']]);
  assert.equal(sugeridos.faltam, '0');
  const grupo = (codigo, quantidade, peso, mais = {}) =>
    ({ loteId: ids[codigo], quantidade, peso, validade: '2027-01-25', ...mais });
  const lancamento = {
    operacaoId: randomUUID(), apresentacaoId: produto, pesoUnitario: '0.250',
    grupos: [grupo('A17', '6', '1.500'), grupo('B24', '2', '0.500')],
  };
  assert.equal((await request(rota, estoque, lancamento)).status, 403);
  assert.equal((await request(rota, producao, {
    ...lancamento, grupos: [grupo('SOBRA', '1', '0.100'), grupo('A17', '1', '0.150')],
  })).status, 422, 'Uma unidade não pode combinar a sobra de dois lotes.');
  const repetidos = await Promise.all([request(rota, producao, lancamento), request(rota, producao, lancamento)]);
  assert.deepEqual(repetidos.map(({ status }) => status).sort(), [200, 201]);
  const [{ numero }, repetido] = await Promise.all(repetidos.map((resposta) => resposta.json()));
  assert.deepEqual(repetido, { numero });
  assert.deepEqual(await dados(rota, producao, lancamento), { numero });
  assert.equal((await saldo()).disponivelProducao, '0.705');
  assert.equal((await saldo()).disponivelDeposito, '0.000');
  const saldoPronto = async () => (await dados(`/estoque/saldos/${produto}`, estoque)).totalDisponivel;
  assert.equal(await saldoPronto(), '0');
  const consultar = async (id = numero) => (await dados(rota, producao)).fracionamentos.find((f) => f.numero === id);
  const { grupos } = await consultar();
  const confirmar = `${rota}/${numero}/entrada`;
  const conferencia = { grupos: grupos.map(({ id, quantidade }) => ({ id, apta: quantidade })) };
  assert.equal((await request(confirmar, estoque, conferencia)).status, 409);
  assert.equal((await request(`${rota}/${numero}/encaminhamento`, producao, {})).status, 403);
  await dados(`${rota}/${numero}/encaminhamento`, chefia, {});
  assert.equal(await saldoPronto(), '0');
  assert.equal((await request(confirmar, producao, conferencia)).status, 403);
  const resultados = await Promise.all([request(confirmar, estoque, conferencia), request(confirmar, estoque, conferencia)]);
  assert.deepEqual(resultados.map((resposta) => resposta.status), [200, 200]);
  assert.equal(await saldoPronto(), '8');
  const { entradaNumero } = await consultar();
  const entrada = await dados(`/estoque/entradas/${entradaNumero}`, estoque);
  assert.deepEqual(entrada.lotes.map(({ codigo, quantidade }) => [codigo, quantidade]), [['A17', '6'], ['B24', '2']]);
  const { insertId: clienteId } = await db.query('INSERT INTO clientes (nome) VALUES (?)', ['Mercado fictício']);
  const { numero: venda } = await dados('/pedidos/balcao', admin, {
    vendaId: randomUUID(), clienteId: Number(clienteId), fechadoEm: '2026-12-12T12:00:00.000Z', retiradaImediata: false,
    itens: [{ apresentacaoId: produto, quantidade: '8', precoUnitarioCentavos: 0 }],
  }, 201);
  const saidas = await dados(`/pedidos/${venda}/saidas`, estoque);
  const despacho = await dados(`/pedidos/${venda}/saidas`, estoque, {
    saidaId: randomUUID(), modalidade: 'frota_propria',
    lotes: saidas.itens[0].lotes.map(({ loteId, sugerida }) => ({ loteId, quantidade: sugerida })),
  }, 201);
  const expedicao = await dados(`/pedidos/${venda}/saidas`, estoque);
  const remessa = expedicao.saidas.find(({ numero }) => numero === despacho.numero);
  assert.deepEqual(remessa?.lotes.map(({ codigo, validade, quantidade, origem }) => [codigo, validade, quantidade, origem]),
    [['A17', '2027-01-25', '6', { loteId: ids.A17, validade: '2026-12-14' }],
      ['B24', '2027-01-25', '2', { loteId: ids.B24, validade: '2026-12-15' }]]);

  const { numero: perda } = await dados(rota, producao, {
    ...lancamento, operacaoId: randomUUID(),
    grupos: [grupo('D02', '2', '0.505', { perda: '0.005', motivo: 'Derramamento fictício', validade: '2026-12-11' })],
  }, 201);
  const vencido = await consultar(perda);
  assert.equal(vencido.grupos[0].perda, '0.005');
  assert.equal(vencido.grupos[0].motivo, 'Derramamento fictício');
  await dados(`${rota}/${perda}/encaminhamento`, chefia, {});
  const loteVencidoId = vencido.grupos[0].id;
  assert.equal((await request(`${rota}/${perda}/entrada`, estoque, { grupos: [{ id: loteVencidoId, apta: '2' }] })).status, 409);
  await dados(`${rota}/${perda}/entrada`, estoque, { grupos: [{ id: loteVencidoId, apta: '0' }] });
  assert.equal(await saldoPronto(), '0');
  assert.deepEqual([(await saldo()).disponivelDeposito, (await saldo()).disponivelProducao], ['0.000', '0.200']);
});
