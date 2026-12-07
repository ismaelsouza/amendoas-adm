import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createPool } from 'mariadb';
import { createApp } from '../dist/server/app.js';
import { initDb } from '../dist/server/db/init.js';
import { hashPassword } from '../dist/server/password.js';

async function preparar(t) {
  const url = new URL(process.env.TEST_DATABASE_URL ?? '');
  assert.equal(url.pathname, '/amendoas_test');
  const db = createPool(url.href);
  t.after(() => db.end());
  await initDb(db);
  const sufixo = randomBytes(6).toString('hex');
  const senha = randomBytes(24).toString('base64url');
  const hash = await hashPassword(senha);
  const servidor = createApp(db, { secureCookie: false, agora: () => new Date('2026-12-12T12:00:00Z') }).listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  t.after(() => new Promise((resolver) => servidor.close(resolver)));
  const base = `http://127.0.0.1:${servidor.address().port}/api/v1`;
  async function chamar(rota, acesso, corpo, status = 200, method = corpo === undefined ? 'GET' : 'POST') {
    const r = await fetch(base + rota, { method, headers: {
      ...acesso?.headers, ...(corpo !== undefined && { 'Content-Type': 'application/json' }),
    }, ...(corpo !== undefined && { body: JSON.stringify(corpo) }) });
    const dados = await r.json().catch(() => null);
    assert.ok([status].flat().includes(r.status), `${method} ${rota}: HTTP ${r.status}, esperado ${status}: ${JSON.stringify(dados)}`);
    return { dados, status: r.status, cookie: r.headers.get('set-cookie')?.split(';', 1)[0] };
  }
  async function conta(perfil, canal = 'web', nome = perfil, perfisAdicionais = []) {
    const login = `${nome}.${sufixo}`;
    const { insertId } = await db.query('INSERT INTO usuarios (nome, login, senha_hash) VALUES (?, ?, ?)', [nome, login, hash]);
    for (const codigo of [perfil, ...perfisAdicionais]) {
      await db.query('INSERT INTO usuarios_perfis (usuario_id, perfil_codigo) VALUES (?, ?)', [insertId, codigo]);
    }
    const { dados, cookie } = await chamar(`/sessao/${canal}`, null, { login, senha });
    if (canal === 'app') assert.equal(dados.usuario.perfil, perfil);
    return {
      id: Number(insertId), areas: dados.areas,
      headers: canal === 'web' ? { Cookie: cookie } : { Authorization: `Bearer ${dados.token}` },
    };
  }
  const admin = await conta('administrador');
  const estoque = await conta('estoque');
  const a = await conta('entregador', 'app', 'alice');
  const b = await conta('entregador', 'app', 'bruno');
  const vendedor = await conta('vendedor', 'app');
  const { insertId: cliente } = await db.query('INSERT INTO clientes (nome) VALUES (?)', ['Mercado fictício']);
  const { insertId: caixas } = await db.query("INSERT INTO apresentacoes (apresentacao, unidade, preco_padrao_centavos) VALUES ('Caixa fictícia', 'caixa', 1000)");
  async function pedido(retiradaImediata = false, origem = 'balcao') {
    const { dados } = await chamar(`/pedidos/${origem}`, origem === 'campo' ? vendedor : admin, {
      vendaId: randomUUID(), clienteId: Number(cliente), fechadoEm: '2026-12-12T12:00:00.000Z',
      ...(origem === 'balcao' && { retiradaImediata }),
      itens: [{ apresentacaoId: Number(caixas), quantidade: '10', precoUnitarioCentavos: 1000 }],
    }, 201);
    if (origem === 'campo') await chamar(`/pedidos/${dados.numero}/confirmacao`, admin, {}, 204);
    return dados.numero;
  }
  return { db, cliente: Number(cliente), admin, estoque, a, b, vendedor, chamar, conta, pedido, caixas: Number(caixas) };
}

test('Logística atribui rota de frota própria; só o entregador atribuído a consulta', async (t) => {
  const { admin, estoque, a, b, vendedor, chamar, conta, pedido } = await preparar(t);
  assert.deepEqual(a.areas, { vendas: false, entregas: true, confirmarRecebimento: true });
  assert.deepEqual(vendedor.areas, { vendas: true, entregas: false, confirmarRecebimento: false });
  const ambas = await conta('vendedor', 'app', 'vendedor-entregador', ['entregador']);
  assert.deepEqual(ambas.areas, { vendas: true, entregas: true, confirmarRecebimento: true });
  await chamar('/entregador/rotas', ambas);
  await chamar('/pedidos/campo', ambas);
  const { dados: perfil } = await chamar('/perfis', admin, { nome: 'Logística fictícia', canal: 'web',
    permissoes: [{ acao: 'atribuirRotas', escopo: 'operacao' }] }, 201);
  const logistica = await conta(perfil.codigo, 'web', 'logistica');
  const { dados: entregadores } = await chamar('/rotas/entregadores', logistica);
  assert.ok(entregadores.entregadores.some(({ id }) => id === a.id));
  assert.ok(!entregadores.entregadores.some(({ id }) => id === vendedor.id));
  const numero = await pedido();
  const rotas = `/pedidos/${numero}/rotas`;
  const corpo = { planejamentoId: randomUUID(), entregadorId: a.id, destino: 'Mercado fictício, Belém' };
  await chamar(rotas, estoque, corpo, 403);
  await chamar(rotas, a, corpo, 403);
  await chamar(rotas, admin, { ...corpo, entregadorId: vendedor.id }, 422);
  await chamar(`/pedidos/${await pedido(true)}/rotas`, admin, corpo, 422);
  await chamar(rotas, admin, { ...corpo, modalidade: 'transportadora' }, 400);
  const [primeira, segunda] = await Promise.all([
    chamar(rotas, logistica, corpo, [200, 201]),
    chamar(rotas, logistica, corpo, [200, 201]),
  ]);
  assert.deepEqual([primeira.status, segunda.status].sort(), [200, 201]);
  const { dados: criada } = primeira;
  assert.deepEqual(segunda.dados, criada);
  await chamar('/entregador/rotas', vendedor, undefined, 403);
  assert.deepEqual((await chamar('/entregador/rotas', a)).dados.rotas.map(({ numero }) => numero), [criada.numero]);
  assert.deepEqual((await chamar('/entregador/rotas', b)).dados, { rotas: [] });
  await chamar(`/entregador/rotas/${criada.numero}`, b, undefined, 404);
  await chamar(`/entregador/rotas/${criada.numero}`, null, undefined, 401);
  const { dados: detalhe } = await chamar(`/entregador/rotas/${criada.numero}`, a);
  assert.equal(detalhe.destino, corpo.destino);
  assert.equal(detalhe.estado, 'planejada');
  assert.equal(detalhe.pedidoNumero, numero);
});

test('Entregador registra 8 recebidas e 2 recusadas na única conferência da remessa atribuída', async (t) => {
  const { admin, estoque, a, b, vendedor, chamar, conta, pedido, caixas } = await preparar(t);
  const venda = await pedido(false, 'campo');
  const balcao = await conta('balcao');
  async function planejar(pedidoNumero, entregadorId = a.id) {
    return (await chamar(`/pedidos/${pedidoNumero}/rotas`, admin, {
      planejamentoId: randomUUID(), entregadorId, destino: 'Mercado fictício, Belém',
    }, 201)).dados;
  }
  async function despachar(pedidoNumero, codigo, modalidade = 'frota_propria') {
    await chamar('/estoque/entradas', estoque, { entradaId: randomUUID(), apresentacaoId: caixas,
      lotes: [{ codigo, quantidade: '10', validade: '2027-01-25' }],
    }, 201);
    const caminho = `/pedidos/${pedidoNumero}/saidas`;
    const { dados: expedicao } = await chamar(caminho, estoque);
    const loteId = expedicao.itens[0].lotes.find((lote) => lote.codigo === codigo).loteId;
    return (await chamar(caminho, estoque, { saidaId: randomUUID(), modalidade, lotes: [{ loteId, quantidade: '10' }] }, 201)).dados;
  }

  const rota = await planejar(venda);
  const detalhe = `/entregador/rotas/${rota.numero}`;
  const mobile = `${detalhe}/recebimento`;
  const itens = [{ apresentacaoId: caixas, recebida: '8', recusada: '2', motivo: 'Caixas avariadas', repor: true }];
  const envio = { recebimentoId: randomUUID(), itens };
  await chamar(mobile, null, envio, 401);
  await chamar(mobile, b, envio, 404);
  await chamar(mobile, vendedor, envio, 403);
  await chamar(mobile, a, envio, 409);
  const remessa = await despachar(venda, 'RECEBE');
  const web = `/pedidos/${venda}/saidas/${remessa.numero}/recebimento`;
  await chamar(web, balcao, envio, 403);
  await chamar(web, a, envio, 403);
  await chamar(mobile, b, envio, 404);
  await chamar(mobile, a, { ...envio, conferencia: 'sem_ressalvas' }, 400);
  await chamar(mobile, a, { ...envio, itens: [{ apresentacaoId: caixas, recebida: '8', recusada: '2' }] }, 422);
  await chamar(mobile, a, { ...envio, itens: [{ ...itens[0], recebida: '9' }] }, 422);
  assert.equal((await chamar(detalhe, a)).dados.recebimento, null);

  const { dados: recibo } = await chamar(mobile, a, envio, 201);
  assert.deepEqual((await chamar(mobile, a, envio)).dados, recibo);
  await chamar(mobile, a, { ...envio, itens: [{ ...itens[0], motivo: 'Outro motivo' }] }, 409);
  const confirmado = (await chamar(detalhe, a)).dados.recebimento;
  assert.equal(confirmado.numero, recibo.numero);
  assert.deepEqual(confirmado.itens, itens);
  const entrega = (await chamar(`/pedidos/${venda}/entregas`, estoque)).dados;
  assert.equal(entrega.remessas[0].recebimento.numero, recibo.numero);
  assert.equal(entrega.remessas[0].recebimento.responsavel, 'alice');
  assert.equal(entrega.remessas[0].recebimento.confirmadoEm, '2026-12-12T12:00:00.000Z');
  assert.equal(entrega.itens[0].pendenteDespacho, '2');
  const acompanhamento = (await chamar(`/pedidos/campo/${venda}/entregas`, vendedor)).dados;
  assert.equal(acompanhamento.situacao, 'entrega_parcial');
  assert.deepEqual(acompanhamento.remessas[0].recebimento.itens,
    [{ apresentacaoId: caixas, recebida: '8', recusada: '2' }]);
  assert.equal((await chamar(`/estoque/saldos/${caixas}`, estoque)).dados.totalFisico, '0');

  const outraVenda = await pedido();
  const outraRota = await planejar(outraVenda, b.id);
  const outraRemessa = await despachar(outraVenda, 'RACE');
  const envioApp = { recebimentoId: randomUUID(), itens };
  const envioWeb = { recebimentoId: randomUUID(), itens: [{ apresentacaoId: caixas, recebida: '10', recusada: '0' }] };
  const resultados = await Promise.all([
    chamar(`/entregador/rotas/${outraRota.numero}/recebimento`, b, envioApp, [201, 409]),
    chamar(`/pedidos/${outraVenda}/saidas/${outraRemessa.numero}/recebimento`, estoque, envioWeb, [201, 409]),
  ]);
  assert.deepEqual(resultados.map(({ status }) => status).sort(), [201, 409]);
  const corrida = (await chamar(`/entregador/rotas/${outraRota.numero}`, b)).dados.recebimento;
  assert.equal(corrida.itens[0].recebida, resultados[0].status === 201 ? '8' : '10');
  assert.equal(corrida.numero, resultados.find(({ status }) => status === 201).dados.numero);
  await chamar(`/usuarios/${b.id}/situacao`, admin, { ativo: false }, 200, 'PATCH');
  await chamar(`/entregador/rotas/${outraRota.numero}/recebimento`, b, envioApp, 401);
});

test('a saída física fixa uma rota por remessa e o saldo pode sair com outro entregador', async (t) => {
  const { admin, estoque, a, b, chamar, pedido, caixas } = await preparar(t);
  const venda = await pedido();
  const rotas = `/pedidos/${venda}/rotas`;
  const saidas = `/pedidos/${venda}/saidas`;
  const estoqueCaixas = `/estoque/saldos/${caixas}`;
  const app = '/entregador/rotas';
  const receber = (codigo, quantidade) => chamar('/estoque/entradas', estoque, {
    entradaId: randomUUID(), apresentacaoId: caixas, lotes: [{ codigo, quantidade, validade: '2027-01-25' }],
  }, 201);
  await receber('CX-01', '6');
  const dadosA = { entregadorId: a.id, destino: 'Mercado fictício, Belém' };
  const envioA = { planejamentoId: randomUUID(), ...dadosA };
  const { dados: primeira } = await chamar(rotas, admin, envioA, 201);
  await chamar(rotas, admin, { ...envioA, planejamentoId: randomUUID() }, 409);
  const editar = (rota, corpo, status = 200) => chamar(`${rotas}/${rota.numero}`, admin, corpo, status, 'PATCH');
  const { dados: expedicaoAnterior } = await chamar(saidas, estoque);
  const anterior = expedicaoAnterior.rotaPlanejada;
  await editar(primeira, { ...dadosA, entregadorId: b.id });
  await chamar(`${app}/${primeira.numero}`, a, undefined, 404);
  const prevista = (await chamar(`${app}/${primeira.numero}`, b)).dados;
  assert.equal(prevista.estado, 'planejada');
  assert.deepEqual(prevista.itens.map(({ pendente, disponivel }) => [pendente, disponivel]), [['10', '6']]);
  assert.equal((await chamar(estoqueCaixas, estoque)).dados.totalDisponivel, '6');

  const { dados: antes } = await chamar(saidas, estoque);
  const loteId = antes.itens[0].lotes[0].loteId;
  const envioSaida = { saidaId: randomUUID(), modalidade: 'frota_propria', lotes: [{ loteId, quantidade: '6' }],
    rotaNumero: primeira.numero, rotaVersao: antes.rotaPlanejada.versao };
  await chamar(saidas, estoque, { ...envioSaida, rotaVersao: anterior.versao }, 409);
  await chamar(saidas, estoque, { ...envioSaida, modalidade: 'transportadora' }, 422);
  await chamar(saidas, estoque, { ...envioSaida, rotaNumero: 4_294_967_295 }, 409);
  const { dados: remessa1 } = await chamar(saidas, estoque, envioSaida, 201);
  await editar(primeira, dadosA, 409);
  assert.equal((await chamar(rotas, admin, envioA)).dados.numero, primeira.numero);
  const despachada = (await chamar(`${app}/${primeira.numero}`, b)).dados;
  assert.equal(despachada.estado, 'despachada');
  assert.equal(despachada.remessaNumero, remessa1.numero);
  assert.deepEqual(despachada.itens.map(({ despachada }) => despachada), ['6']);
  assert.ok(despachada.itens.every((item) => !('disponivel' in item)));
  await chamar(`${app}/${primeira.numero}`, a, undefined, 404);

  await receber('CX-02', '4');
  const { dados: segunda } = await chamar(rotas, admin, { planejamentoId: randomUUID(), ...dadosA }, 201);
  const envio2 = { saidaId: randomUUID(), modalidade: 'frota_propria', lotes: [
    { loteId: (await chamar(saidas, estoque)).dados.itens[0].lotes[0].loteId, quantidade: '4' },
  ] };
  const { dados: remessa2 } = await chamar(saidas, estoque, envio2, 201);
  assert.deepEqual((await chamar(saidas, estoque, envioSaida)).dados, remessa1);
  assert.deepEqual((await chamar(`${app}`, a)).dados.rotas.map(({ remessaNumero }) => remessaNumero), [remessa2.numero]);
  assert.deepEqual((await chamar(`${app}`, b)).dados.rotas.map(({ remessaNumero }) => remessaNumero), [remessa1.numero]);
  await chamar(`${app}/${segunda.numero}`, b, undefined, 404);
  await chamar(`/usuarios/${b.id}/situacao`, admin, { ativo: false }, 200, 'PATCH');
  await chamar(`${app}/${primeira.numero}`, b, undefined, 401);
  assert.equal((await chamar(estoqueCaixas, estoque)).dados.totalDisponivel, '0');
});

test('uma saída por transportadora não é vinculada nem aparece para o entregador', async (t) => {
  const { admin, estoque, a, chamar, pedido, caixas } = await preparar(t);
  const venda = await pedido();
  const { dados: rota } = await chamar(`/pedidos/${venda}/rotas`, admin, {
    planejamentoId: randomUUID(), entregadorId: a.id, destino: 'Mercado fictício, Belém',
  }, 201);
  await chamar('/estoque/entradas', estoque, { entradaId: randomUUID(), apresentacaoId: caixas,
    lotes: [{ codigo: 'TRANSP', quantidade: '10', validade: '2027-01-25' }],
  }, 201);
  const { dados: antes } = await chamar(`/pedidos/${venda}/saidas`, estoque);
  await chamar(`/pedidos/${venda}/saidas`, estoque, { saidaId: randomUUID(), modalidade: 'transportadora',
    lotes: [{ loteId: antes.itens[0].lotes[0].loteId, quantidade: '10' }],
  }, 201);
  const { dados: historico } = await chamar(`/pedidos/${venda}/rotas`, admin);
  assert.equal(historico.rotas[0].remessaNumero, null);
  assert.equal(historico.podePlanejar, false);
  assert.deepEqual((await chamar('/entregador/rotas', a)).dados, { rotas: [] });
  await chamar(`/entregador/rotas/${rota.numero}`, a, undefined, 404);
});

test('copia o endereço conferido para a rota e preserva o destino após mudança de cadastro', async (t) => {
  const { db, cliente, admin, vendedor, estoque, a, b, chamar, pedido, caixas } = await preparar(t);
  const venda = await pedido();
  const rotas = `/pedidos/${venda}/rotas`;
  const saidas = `/pedidos/${venda}/saidas`;
  assert.equal((await chamar(rotas, admin)).dados.enderecoSupermercado, null);
  await db.query('INSERT INTO cnpjs_clientes (cliente_id, cnpj) VALUES (?, ?)', [cliente, String(cliente).padStart(14, '0')]);
  await db.query(`INSERT INTO cadastros_clientes_campo
    (cliente_id, vendedor_id, vendedor, cadastrado_em, telefone, cep, logradouro, numero, bairro, municipio, uf)
    VALUES (?, ?, 'Vendedor fictício', '2026-12-12T12:00:00.000Z', '91999999999', '66000000', 'Rua Fictícia', NULL, 'Centro', 'Belém', 'PA')`,
  [cliente, vendedor.id]);
  const incompleto = (await chamar(rotas, admin)).dados.enderecoSupermercado;
  assert.equal(incompleto.numero, null);
  assert.equal(incompleto.logradouro, 'Rua Fictícia');
  await db.query('UPDATE cadastros_clientes_campo SET numero = ? WHERE cliente_id = ?', ['23', cliente]);
  const cadastro = (await chamar(rotas, admin)).dados.enderecoSupermercado;
  const destino = { ...cadastro, origem: 'supermercado', referencia: null };
  const envio = { entregadorId: a.id, planejamentoId: randomUUID(), destino };
  await chamar(rotas, admin, { ...envio, destino: { ...destino, numero: '24' } }, 409);
  const { dados: rota } = await chamar(rotas, admin, envio, 201);
  const detalhe = `/entregador/rotas/${rota.numero}`;
  assert.deepEqual((await chamar(detalhe, a)).dados.enderecoEntrega, destino);
  await chamar(detalhe, b, undefined, 404);
  await db.query('UPDATE cadastros_clientes_campo SET numero = ? WHERE cliente_id = ?', ['41', cliente]);
  assert.deepEqual((await chamar(rotas, admin, envio)).dados, rota);

  await chamar('/estoque/entradas', estoque, { entradaId: randomUUID(), apresentacaoId: caixas,
    lotes: [{ codigo: 'ENDERECO', quantidade: '10', validade: '2027-01-25' }],
  }, 201);
  const { dados: antes } = await chamar(saidas, estoque);
  await chamar(saidas, estoque, { saidaId: randomUUID(), modalidade: 'frota_propria',
    rotaNumero: rota.numero, rotaVersao: antes.rotaPlanejada.versao,
    lotes: [{ loteId: antes.itens[0].lotes[0].loteId, quantidade: '6' }],
  }, 201);
  const alternativo = { ...destino, origem: 'alternativo', numero: '7', referencia: 'Ao lado da praça' };
  await chamar(`${rotas}/${rota.numero}`, admin, { entregadorId: a.id, destino: alternativo }, 409, 'PATCH');
  const { dados: outraRota } = await chamar(rotas, admin, {
    planejamentoId: randomUUID(), entregadorId: a.id, destino: alternativo,
  }, 201);
  assert.deepEqual((await chamar(detalhe, a)).dados.enderecoEntrega, destino);
  assert.deepEqual((await chamar(`/entregador/rotas/${outraRota.numero}`, a)).dados.enderecoEntrega, alternativo);
});
