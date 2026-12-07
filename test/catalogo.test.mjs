import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createPool } from 'mariadb';
import sharp from 'sharp';
import { parse } from 'valibot';
import { cabecalhoUploadFoto, catalogoProdutosSchema, limiteFotoBytes } from '../dist/contracts/catalogo.js';
import { createApp } from '../dist/server/app.js';
import { initDb } from '../dist/server/db/init.js';
import { seedPilot } from '../dist/server/db/pilot.js';

test('cadastro, edição e foto do produto preservam os vínculos e contratos do catálogo', async (t) => {
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? '');
  assert.equal(url?.protocol, 'mariadb:');
  assert.equal(url.pathname, '/amendoas_test');
  const db = createPool(url.href);
  t.after(() => db.end());
  const [banco] = await db.query('SELECT DATABASE() AS nome');
  assert.equal(banco?.nome, 'amendoas_test');
  await initDb(db);
  const senha = randomBytes(24).toString('base64url');
  await seedPilot(db, senha, { resetPilotPasswords: true });
  const server = createApp(db, { secureCookie: false }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  function request(rota, { credencial, body, method = body === undefined ? 'GET' : 'POST', headers } = {}) {
    const multipart = body instanceof FormData;
    return fetch(base + rota, {
      method,
      headers: {
        ...credencial, ...(body && !multipart && { 'Content-Type': 'application/json' }),
        ...(multipart && { [cabecalhoUploadFoto]: '1' }), ...headers,
      },
      body: multipart ? body : JSON.stringify(body),
    });
  }
  async function login(canal, usuario) {
    const resposta = await request(`/sessao/${canal}`, { body: { login: usuario, senha } });
    assert.equal(resposta.status, 200);
    return canal === 'web'
      ? { Cookie: resposta.headers.get('set-cookie').split(';')[0] }
      : { Authorization: `Bearer ${(await resposta.json()).token}` };
  }
  const admin = await login('web', 'admin.piloto');
  const estoque = await login('web', 'estoque.piloto');
  const vendedor = await login('app', 'vendedor.piloto');
  const nome = 'Castanha de teste ' + randomBytes(6).toString('hex');
  const legado = [];
  for (const unidade of ['pacote', 'caixa']) {
    const { insertId } = await db.query(
      'INSERT INTO apresentacoes (apresentacao, unidade, preco_padrao_centavos) VALUES (?, ?, ?)',
      [nome, unidade, 1835],
    );
    legado.push(Number(insertId));
  }
  const vendaBalcao = {
    vendaId: randomUUID(), clienteId: 1, fechadoEm: new Date().toISOString(), retiradaImediata: false,
    itens: [{ apresentacaoId: legado[0], quantidade: '2', precoUnitarioCentavos: 1835 }],
  };
  const venda = await request('/pedidos/balcao', { credencial: admin, body: vendaBalcao });
  assert.equal(venda.status, 201);
  const { numero } = await venda.json();
  const entrada = await request('/estoque/entradas', { credencial: estoque, body: {
    entradaId: randomUUID(), apresentacaoId: legado[0],
    lotes: [{ codigo: 'LOTE-FICTICIO', validade: '2099-12-31', quantidade: '5' }],
  } });
  assert.equal(entrada.status, 201);
  await db.query('INSERT INTO precos_clientes (cliente_id, apresentacao_id, preco_centavos) VALUES (?, ?, ?)',
    [1, legado[0], 1700]);
  const vendaCampo = {
    vendaId: randomUUID(), clienteId: 1, fechadoEm: vendaBalcao.fechadoEm,
    itens: [{ apresentacaoId: legado[0], quantidade: '3', precoUnitarioCentavos: 1700 }],
  };
  const vendaOffline = await request('/pedidos/campo', { credencial: vendedor, body: vendaCampo });
  assert.equal(vendaOffline.status, 201);
  const reciboOffline = await vendaOffline.json();
  await initDb(db);

  async function listar() {
    const resposta = await request('/produtos', { credencial: admin });
    assert.equal(resposta.status, 200);
    return parse(catalogoProdutosSchema, await resposta.json()).produtos;
  }
  const migrados = (await listar()).filter((produto) => produto.nome === nome);
  assert.equal(migrados.length, 2);
  assert.deepEqual(migrados.flatMap((produto) => produto.apresentacoes.map((item) => item.id)).sort((a, b) => a - b), legado);
  assert(migrados.every((produto) => produto.apresentacoes[0].precoPadraoCentavos === 1835));
  await initDb(db);
  assert.deepEqual((await listar()).filter((produto) => produto.nome === nome), migrados);

  const body = {
    cadastroId: randomUUID(), nome,
    apresentacao: { nome: `${nome} a granel`, unidade: 'kg', precoPadraoCentavos: 2988, estoqueMinimo: '0.375' },
  };
  assert.equal((await request('/produtos', { body })).status, 401);
  assert.equal((await request('/produtos', { credencial: estoque })).status, 403);
  assert.equal((await request('/produtos', { credencial: estoque, body })).status, 403);
  assert.equal((await request('/produtos', { credencial: vendedor, body })).status, 403);
  assert.equal((await request('/produtos', { credencial: admin, body: { ...body, apresentacao: {
    ...body.apresentacao, precoPadraoCentavos: -1,
  } } })).status, 400);
  const respostas = await Promise.all([request('/produtos', { credencial: admin, body }), request('/produtos', { credencial: admin, body })]);
  assert.deepEqual(respostas.map((r) => r.status).sort(), [200, 201]);
  const [primeiro, segundo] = await Promise.all(respostas.map((r) => r.json()));
  assert.deepEqual(primeiro, segundo);
  assert.equal((await request('/produtos', { credencial: admin, body: { ...body, nome: 'Outro cadastro' } })).status, 409);
  await initDb(db);
  const produtos = (await listar()).filter((produto) => produto.nome === nome);
  assert.equal(produtos.length, 3);
  const novo = produtos.find((produto) => produto.id === primeiro.id);
  assert.equal(novo.apresentacoes.length, 1);
  const [{ id: apresentacaoId, ...apresentacao }] = novo.apresentacoes;
  assert.deepEqual(apresentacao, body.apresentacao);
  for (const [rota, credencial] of [
    ['/cadastros/balcao', admin], ['/estoque/apresentacoes', estoque], ['/cadastros/campo/catalogo', vendedor],
  ]) {
    const resultado = await request(rota, { credencial });
    assert.equal(resultado.status, 200);
    assert.equal((await resultado.json()).apresentacoes.find((item) => item.id === apresentacaoId)?.apresentacao, apresentacao.nome);
  }
  const saldo = await request(`/estoque/saldos/${apresentacaoId}`, { credencial: estoque });
  assert.equal(saldo.status, 200);
  assert.equal(Number((await saldo.json()).totalFisico), 0);

  const original = migrados.find((produto) => produto.apresentacoes[0].id === legado[0]);
  const rota = `/produtos/${original.id}`;
  const nomeEditado = `${nome} atualizado`;
  const apresentacaoRenomeada = `${nome} pacote tradicional`;
  const novaApresentacao = { nome: `${nome} 250 g`, unidade: 'pacote', precoPadraoCentavos: 1225 };
  const edicao = {
    versao: original.versao, nome: nomeEditado,
    apresentacoes: [{ id: legado[0], nome: apresentacaoRenomeada, precoPadraoCentavos: 2150 }], novaApresentacao,
  };
  const editar = (body, credencial = admin) => request(rota, { method: 'PATCH', credencial, body });
  assert.equal((await editar(edicao, estoque)).status, 403);
  assert.equal((await editar(edicao, vendedor)).status, 403);
  assert.equal((await editar({ ...edicao, novaApresentacao: { ...novaApresentacao, precoPadraoCentavos: -1 } })).status, 400);
  assert.equal((await editar({
    ...edicao, apresentacoes: [{ ...edicao.apresentacoes[0], nome: '   ' }],
  })).status, 400);
  assert.equal((await editar({
    ...edicao, apresentacoes: [...edicao.apresentacoes, { id: legado[1], nome: apresentacaoRenomeada }],
  })).status, 422);
  assert.deepEqual((await listar()).find((produto) => produto.id === original.id), original);
  const concorrentes = await Promise.all([editar(edicao), editar(edicao)]);
  assert.deepEqual(concorrentes.map((r) => r.status).sort(), [204, 409]);
  const editado = (await listar()).find((produto) => produto.id === original.id);
  assert.equal(editado.nome, nomeEditado);
  assert.equal(editado.versao, original.versao + 1);
  assert.equal(editado.apresentacoes.length, 2);
  assert.deepEqual(editado.apresentacoes[0], {
    ...original.apresentacoes[0], nome: apresentacaoRenomeada, precoPadraoCentavos: 2150,
  });
  const [, { id: novaApresentacaoId, ...novaRegistrada }] = editado.apresentacoes;
  assert.deepEqual(novaRegistrada, { ...novaApresentacao, estoqueMinimo: '0' });
  assert.equal((await editar({ ...edicao, nome: 'Nome desatualizado' })).status, 409);
  assert.deepEqual((await listar()).find((produto) => produto.id === original.id), editado);
  for (const [rota, credencial] of [
    ['/cadastros/balcao', admin], ['/estoque/apresentacoes', estoque], ['/cadastros/campo/catalogo', vendedor],
  ]) {
    const resultado = await request(rota, { credencial });
    assert.equal(resultado.status, 200);
    const item = (await resultado.json()).apresentacoes.find((item) => item.id === legado[0]);
    assert.equal(item?.apresentacao, apresentacaoRenomeada);
    assert.equal(item?.unidade, 'pacote');
  }
  const saldoNova = await request(`/estoque/saldos/${novaApresentacaoId}`, { credencial: estoque });
  assert.equal(saldoNova.status, 200);
  assert.equal(Number((await saldoNova.json()).totalFisico), 0);
  const saldoLegado = await request(`/estoque/saldos/${legado[0]}`, { credencial: estoque });
  assert.equal(saldoLegado.status, 200);
  assert.equal(Number((await saldoLegado.json()).totalFisico), 5);
  const cotacao = await request('/cadastros/campo/cliente?id=1', { credencial: vendedor });
  assert.equal(cotacao.status, 200);
  const cotacoes = (await cotacao.json()).apresentacoes;
  const cotacaoLegada = cotacoes.find((item) => item.id === legado[0]);
  assert.equal(cotacaoLegada?.precoNegociadoCentavos, 1700);
  assert.equal(cotacaoLegada?.precoPadraoCentavos, 2150);
  assert.equal(cotacoes.find((item) => item.id === novaApresentacaoId)?.precoPadraoCentavos, 1225);
  const reenvio = await request('/pedidos/campo', { credencial: vendedor, body: vendaCampo });
  assert.equal(reenvio.status, 200);
  assert.deepEqual(await reenvio.json(), reciboOffline);
  const pedidoOffline = await request(`/pedidos/campo/${reciboOffline.numero}`, { credencial: vendedor });
  const [itemOffline] = (await pedidoOffline.json()).itens;
  assert.equal(itemOffline.precoUnitarioCentavos, 1700);
  assert.equal(itemOffline.apresentacao, nome);
  const { insertId: clienteSemNegociacao } = await db.query('INSERT INTO clientes (nome) VALUES (?)', ['Supermercado fictício']);
  const primeiraSincronizacaoTardia = await request('/pedidos/campo', {
    credencial: vendedor,
    body: {
      ...vendaCampo, vendaId: randomUUID(), clienteId: Number(clienteSemNegociacao), itens: vendaBalcao.itens,
    },
  });
  assert.equal(primeiraSincronizacaoTardia.status, 201);
  const reciboTardio = await primeiraSincronizacaoTardia.json();
  const pedidoTardio = await request(`/pedidos/campo/${reciboTardio.numero}`, { credencial: vendedor });
  assert.equal((await pedidoTardio.json()).itens[0].precoUnitarioCentavos, 1835);
  const vendaNova = { ...vendaBalcao, vendaId: randomUUID() };
  assert.equal((await request('/pedidos/balcao', { credencial: admin, body: vendaNova })).status, 422);
  vendaNova.itens = [{ ...vendaBalcao.itens[0], precoUnitarioCentavos: 2150 }];
  assert.equal((await request('/pedidos/balcao', { credencial: admin, body: vendaNova })).status, 201);
  const fila = await request('/pedidos', { credencial: admin });
  assert.equal(fila.status, 200);
  const pedido = (await fila.json()).pedidos.find((item) => item.numero === numero);
  assert.equal(pedido.itens[0].apresentacaoId, legado[0]);
  assert.equal(pedido.itens[0].apresentacao, nome);
  assert.equal(pedido.itens[0].precoUnitarioCentavos, 1835);
  assert.equal(pedido.itens[0].quantidade, '2');

  const nomePacoteEditado = `${nome} pacote de 250 g`;
  assert.equal((await editar({
    nome: nomeEditado,
    versao: editado.versao,
    apresentacoes: [{ id: legado[0], precoPadraoCentavos: 0 }, { id: novaApresentacaoId, nome: ` ${nomePacoteEditado} ` }],
  })).status, 204);
  const fichaRenomeada = (await listar()).find((produto) => produto.id === original.id);
  assert.deepEqual(fichaRenomeada.apresentacoes, [
    { ...editado.apresentacoes[0], precoPadraoCentavos: 0 },
    { ...editado.apresentacoes[1], nome: nomePacoteEditado },
  ]);

  async function imagem(formato, largura = 24, altura = 24) {
    return sharp({ create: { width: largura, height: altura, channels: 3, background: '#ac6723' } })
      .toFormat(formato).toBuffer();
  }
  function upload(arquivo, { formato = 'png', produto } = {}) {
    const form = new FormData();
    if (produto) form.set('produto', JSON.stringify(produto));
    form.set('foto', new Blob([arquivo], { type: `image/${formato}` }), `foto.${formato}`);
    return form;
  }

  const png = await imagem('png', 1400, 700);
  const jpeg = await imagem('jpeg');
  const webp = await imagem('webp');
  const cadastroComFoto = { ...body, cadastroId: randomUUID(), nome: `${nome} com foto` };
  const cadastrarComFoto = (foto, credencial = admin, headers) => request('/produtos', {
    credencial, headers, body: upload(foto, { produto: cadastroComFoto }),
  });
  assert.equal((await cadastrarComFoto(png, estoque)).status, 403);
  assert.equal((await cadastrarComFoto(png, admin, { [cabecalhoUploadFoto]: '' })).status, 415);
  assert.equal((await cadastrarComFoto(Buffer.from('texto disfarçado'))).status, 415);
  assert.equal((await listar()).filter((produto) => produto.nome === cadastroComFoto.nome).length, 0);
  const cadastroFoto = await cadastrarComFoto(png);
  assert.equal(cadastroFoto.status, 201);
  const comFoto = await cadastroFoto.json();
  const repetido = await cadastrarComFoto(png);
  assert.equal(repetido.status, 200);
  assert.deepEqual(await repetido.json(), comFoto);
  assert.equal((await cadastrarComFoto(jpeg)).status, 409);
  const rotaFoto = `/produtos/${comFoto.id}/foto`;
  const consultarFoto = (credencial = admin) => request(rotaFoto, { credencial });
  const gravarFoto = (arquivo, formato = 'png', credencial = admin) => request(rotaFoto, {
    method: 'PUT', credencial, body: upload(arquivo, { formato }),
  });
  const excluirFoto = (credencial = admin) => request(rotaFoto, { method: 'DELETE', credencial });
  assert.equal((await consultarFoto({})).status, 401);
  assert.equal((await consultarFoto(estoque)).status, 403);
  assert.equal((await gravarFoto(jpeg, 'jpeg', vendedor)).status, 403);
  assert.equal((await excluirFoto(estoque)).status, 403);
  const primeiraFoto = await consultarFoto();
  assert.equal(primeiraFoto.status, 200);
  assert.equal(primeiraFoto.headers.get('cache-control'), 'no-store');
  assert.equal(primeiraFoto.headers.get('content-type'), 'image/webp');
  const normalizada = await sharp(Buffer.from(await primeiraFoto.arrayBuffer())).metadata();
  assert.deepEqual([normalizada.format, normalizada.width, normalizada.height], ['webp', 1200, 600]);
  const primeiraVersao = (await listar()).find((produto) => produto.id === comFoto.id).fotoVersao;
  for (const [arquivo, status] of [
    [Buffer.from('texto disfarçado'), 415], [png.subarray(0, 30), 422],
    [await imagem('png', 4001, 4000), 422], [Buffer.alloc(limiteFotoBytes + 1), 413],
  ]) {
    assert.equal((await gravarFoto(arquivo)).status, status);
    assert.equal((await listar()).find((produto) => produto.id === comFoto.id).fotoVersao, primeiraVersao);
  }
  for (const [arquivo, formato] of [[jpeg, 'jpeg'], [webp, 'webp']]) {
    const troca = await gravarFoto(arquivo, formato);
    assert.equal(troca.status, 200);
    const { versao } = await troca.json();
    assert.notEqual(versao, primeiraVersao);
    assert.equal((await listar()).find((produto) => produto.id === comFoto.id).fotoVersao, versao);
  }
  assert.equal((await excluirFoto()).status, 204);
  assert.equal((await consultarFoto()).status, 404);
  assert.equal((await listar()).find((produto) => produto.id === comFoto.id).fotoVersao, null);

  await t.test('busca por produto e apresentação e pagina fichas completas em ordem estável', async () => {
    const sufixo = randomBytes(6).toString('hex');
    const termo = `acai ${sufixo}`;
    const mesmoNome = `Açaí ${sufixo}`;
    const fichas = [];
    for (let indice = 0; indice < 13; indice++) {
      const resposta = await request('/produtos', {
        credencial: admin, body: {
          cadastroId: randomUUID(),
          nome: indice === 0 ? mesmoNome.normalize('NFD') : mesmoNome,
          apresentacao: { nome: 'A granel', unidade: 'kg', precoPadraoCentavos: 1200 },
        },
      });
      assert.equal(resposta.status, 201);
      fichas.push((await resposta.json()).id);
    }
    const cadastro = await request('/produtos', { credencial: admin, body: {
      cadastroId: randomUUID(), nome: `Xarope fictício ${sufixo}`,
      apresentacao: { nome: `Garrafa de ${mesmoNome} 100%`, unidade: 'caixa', precoPadraoCentavos: 900 },
    } });
    assert.equal(cadastro.status, 201);
    const { id } = await cadastro.json();
    assert.equal((await request(`/produtos/${id}`, { credencial: admin, method: 'PATCH', body: {
      nome: `Xarope fictício ${sufixo}`, versao: 0, apresentacoes: [],
      novaApresentacao: { nome: 'Garrafa de guaraná', unidade: 'caixa', precoPadraoCentavos: 1100 },
    } })).status, 204);

    async function consultar(busca, pagina = 1) {
      const parametros = new URLSearchParams({ busca, pagina: String(pagina) });
      const r = await request(`/produtos?${parametros}`, { credencial: admin });
      assert.equal(r.status, 200);
      return parse(catalogoProdutosSchema, await r.json());
    }

    const primeiraPagina = await consultar(` ${termo.toUpperCase()} `);
    const segundaPagina = await consultar(termo, 2);
    assert.deepEqual([primeiraPagina.pagina, primeiraPagina.total, primeiraPagina.totalPaginas], [1, 14, 2]);
    assert.deepEqual([segundaPagina.pagina, segundaPagina.total, segundaPagina.totalPaginas], [2, 14, 2]);
    assert.deepEqual(primeiraPagina.produtos.map((ficha) => ficha.id), fichas.slice(0, 12));
    assert.deepEqual(segundaPagina.produtos.map((ficha) => ficha.id), [fichas[12], id]);
    assert.equal(segundaPagina.produtos[1].apresentacoes.length, 2);
    assert.deepEqual(await consultar(mesmoNome.normalize('NFD'), 3), segundaPagina);
    assert.deepEqual((await consultar(`${termo} 100%`)).produtos.map((ficha) => ficha.id), [id]);
    assert.deepEqual(await consultar('_'), { produtos: [], total: 0, pagina: 1, totalPaginas: 1 });
    assert.ok((await consultar('')).total > 14);
    assert.equal((await request('/produtos?pagina=0', { credencial: admin })).status, 400);
    assert.equal((await request('/produtos?busca=a&busca=b', { credencial: admin })).status, 400);
    assert.equal((await request('/produtos?busca=acai', { credencial: estoque })).status, 403);
  });
});
