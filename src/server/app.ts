import { fileURLToPath } from 'node:url';
import { parseCookie } from 'cookie';
import express from 'express';
import type { ErrorRequestHandler, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Pool } from 'mariadb';
import multer from 'multer';
import * as v from 'valibot';
import { permite, perfilSchema } from '../contracts/acesso.js';
import type { Acao, Canal, Escopo } from '../contracts/acesso.js';
import { cancelarSaldoSchema } from '../contracts/cancellations.js';
import { cabecalhoUploadFoto, consultaProdutosSchema, editarProdutoSchema, limiteFotoBytes, novoProdutoSchema } from '../contracts/catalogo.js';
import { solicitarCorrecaoSchema } from '../contracts/corrections.js';
import { recebimentoRotaSchema, recebimentoSchema } from '../contracts/delivery.js';
import { saidaEstoqueSchema } from '../contracts/dispatch.js';
import { cnpjSchema, novoClienteCampoSchema } from '../contracts/field-customers.js';
import { loginWebSchema } from '../contracts/login-web.js';
import { criarPerfilSchema, editarPerfilSchema, situacaoContaSchema, situacaoPerfilSchema } from '../contracts/perfis.js';
import {
  alterarUsuarioSchema, loginSchema, novoUsuarioSchema, vendaBalcaoSchema, vendaCampoSchema,
} from '../contracts/pilot.js';
import type { Ambiente, UsuarioComPerfis } from '../contracts/pilot.js';
import { devolucaoSchema } from '../contracts/returns.js';
import { criarRotaSchema, editarRotaSchema } from '../contracts/rotas.js';
import { entradaEstoqueSchema } from '../contracts/stock.js';
import {
  alterarUsuario, consultarHistoricoDeAtribuicoes, consultarSessao, criarSessao, criarUsuario, encerrarSessao,
  listarUsuarios, sessionDurationMs,
} from './accounts.js';
import { registrarCancelamento } from './cancellations.js';
import { cadastrarProduto, editarProduto, listarProdutos } from './catalogo.js';
import { aprovarCorrecao, consultarCorrecoes, solicitarCorrecao } from './corrections.js';
import { consultarEntregas, registrarRecebimento, registrarRecebimentoDaRota, resumoParaVendedor } from './delivery.js';
import { consultarExpedicao, registrarSaida } from './dispatch.js';
import { consultarDemandaProducao, consultarFaltasParaDespacho } from './dispatch-balance.js';
import { contagemMaterialSchema, entregarMateriaisSchema, solicitarMateriaisSchema } from '../contracts/materiais.js';
import { conferirEntradaFracionamentoSchema, lancarFracionamentoSchema, pedirSugestaoSchema } from '../contracts/fracionamento.js';
import {
  conferirFracionamento, consultarFracionamentos, encaminharFracionamento, lancarFracionamento,
  listarDestinosFracionamento, sugerirFracionamento,
} from './fracionamento.js';
import type { ResultadoFracionamento } from './fracionamento.js';
import { confirmarEntregaMateriais, consultarMateriais, consultarSolicitacoes, registrarContagem, solicitarMateriais } from './materiais.js';
import type { RegistroMaterial } from './materiais.js';
import { consultarCatalogoDoCliente, listarApresentacoesDeCampo, listarClientesDeCampo } from './field-catalog.js';
import { cadastrarClienteCampo, conferirClienteCampo, listarCadastrosPendentes, totalCadastrosPendentes } from './field-customers.js';
import { consultarFoto, prepararFoto, removerFoto, salvarFoto } from './fotos-produto.js';
import { isDuplicate } from './db/errors.js';
import { confirmarPedidoCampo, consultarPedidoDoVendedor, listarCadastros, listarPedidos, listarPedidosDoVendedor, registrarPedido } from './orders.js';
import { consultarPerfil, historicoPerfil, listarPerfis, salvarPerfil } from './perfis.js';
import { consultarDevolucoes, registrarDevolucao } from './returns.js';
import { consultarRotaDoEntregador, consultarRotasPedido, criarRota, editarRota, listarEntregadores, listarRotasDoEntregador } from './rotas.js';
import type { Recaptcha } from './recaptcha.js';
import { consultarImpactoPerfil, mudarSituacaoConta, mudarSituacaoPerfil } from './situacao-acessos.js';
import { consultarEntrada, consultarSaldos, listarApresentacoesEstoque, registrarEntrada } from './stock.js';

const cookieName = 'amendoas_sessao';
const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
const validarId = v.pipe(v.string(), v.regex(/^[1-9]\d{0,9}$/), v.transform(Number), v.maxValue(4_294_967_295));
const verificacaoIndisponivel = 'A verificação do login do ADM está indisponível. Tente novamente em instantes.';
const lerUploadFoto = multer({
  limits: { fileSize: limiteFotoBytes, files: 1, fields: 1, fieldSize: 4096, fieldNameSize: 20, parts: 2 },
}).single('foto');
const dadosMultipartCadastro = v.pipe(
  v.strictObject({ produto: v.pipe(v.string(), v.parseJson(), novoProdutoSchema) }),
  v.transform(({ produto }) => produto),
);

async function receberUploadFoto(req: Request, res: Response): Promise<boolean> {
  // Impede que um formulário de outra origem envie a foto com a sessão do ADM.
  if (req.get(cabecalhoUploadFoto) !== '1') {
    erro(res, 415, 'Envie a foto pela ficha do produto.');
    return false;
  }
  return new Promise((resolve) => {
    lerUploadFoto(req, res, (falha: unknown) => {
      if (falha) {
        if (falha instanceof multer.MulterError && falha.code === 'LIMIT_FILE_SIZE') {
          erro(res, 413, 'A foto deve ter até 5 MB.');
        } else {
          erro(res, 400, 'Confira os dados do envio e escolha um único arquivo de foto.');
        }
      }
      resolve(!falha);
    });
  });
}

function criarLimiteLogin() {
  return rateLimit({
    windowMs: 60_000, limit: 12, skipSuccessfulRequests: true,
    standardHeaders: 'draft-8', legacyHeaders: false,
    message: { mensagem: 'Muitas tentativas. Aguarde um minuto.' },
  });
}

function tokenDe(req: Request, canal: Canal): string | undefined {
  const token = canal === 'app'
    ? req.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_-]+)$/i)?.[1]
    : parseCookie(req.get('Cookie') ?? '')[cookieName];
  return token && tokenFormat.test(token) ? token : undefined;
}

function erro(res: Response, status: number, mensagem: string): void {
  res.status(status).json({ mensagem });
}

function responderCorrecao(res: Response, r: Awaited<ReturnType<typeof solicitarCorrecao>>): void {
  if (r.success) {
    res.status(r.criado ? 201 : 200).json({ numero: r.numero });
    return;
  }
  switch (r.error) {
    case 'pedido': return erro(res, 404, 'Pedido não encontrado.');
    case 'correcao': return erro(res, 404, 'Correção não encontrada neste pedido.');
    case 'bloqueio': return erro(res, 409, 'A primeira saída já foi confirmada e o pedido não pode ser corrigido.');
    case 'pendente': return erro(res, 409, 'Já há uma correção aguardando autorização neste pedido.');
    case 'itens': return erro(res, 422, 'Informe uma mudança nas quantidades ou preços vigentes. Pacotes e caixas exigem quantidades inteiras.');
    case 'cancelamento': return erro(res, 409, 'A nova quantidade seria menor que o saldo já cancelado.');
    case 'conflito': return erro(res, 409, 'Atualize o pedido e confira o histórico de correções.');
    case 'autoria': return erro(res, 403, 'A correção precisa ser aprovada por outra pessoa com o perfil exigido.');
  }
}

function responderRota(res: Response, resultado: Awaited<ReturnType<typeof criarRota>>): void {
  if (typeof resultado !== 'string') {
    res.status(resultado.criada ? 201 : 200).json({ numero: resultado.numero });
    return;
  }
  switch (resultado) {
    case 'pedido': return erro(res, 404, 'Pedido não encontrado.');
    case 'rota': return erro(res, 404, 'Rota não encontrada neste pedido.');
    case 'modalidade': return erro(res, 422, 'Só saídas de frota própria podem receber uma rota.');
    case 'entregador': return erro(res, 422, 'Selecione uma conta ativa com o perfil Entregador.');
    case 'conflito': return erro(res, 409, 'Este identificador já foi usado em outro planejamento.');
    case 'planejada': return erro(res, 409, 'Já existe uma rota planejada para a próxima saída deste pedido.');
    case 'semPendente': return erro(res, 409, 'O pedido precisa estar confirmado e ter saldo pendente de despacho.');
    case 'despachada': return erro(res, 409, 'A rota já está vinculada a uma remessa e não pode ser alterada.');
    case 'endereco': return erro(res, 409, 'O endereço cadastrado mudou ou está incompleto. Confira o destino atualizado.');
  }
}

function responderRecebimento(res: Response, resultado: Awaited<ReturnType<typeof registrarRecebimento>>, canal: Canal): void {
  if (resultado.success) {
    res.status(resultado.criado ? 201 : 200).json(resultado.data);
    return;
  }
  switch (resultado.error) {
    case 'remessa': return erro(res, 404, canal === 'web' ? 'Remessa não encontrada neste pedido.' : 'Rota não encontrada.');
    case 'perfil': return erro(res, 403, canal === 'web' ? 'O balcão só confirma recebimentos de retiradas.' : 'Seu perfil não pode confirmar este recebimento.');
    case 'itens': return erro(res, 422, 'Para cada item, informe o total recebido e o recusado, que devem somar o despachado. Informe o motivo de cada recusa.');
    case 'conferencia': return erro(res, 422, 'Confira o comprovante e esclareça qualquer ressalva antes de confirmar a transportadora.');
    case 'conflito': return erro(res, 409, 'Não foi possível confirmar. Atualize e confira se o recebimento já está no histórico.');
    case 'naoDespachada': return erro(res, 409, 'O Estoque precisa confirmar a saída física antes do recebimento.');
  }
}

export function createApp(db: Pool, {
  secureCookie, trustLoopbackProxy = false, ambiente = 'prd', agora = () => new Date(), recaptcha = null,
}: {
  secureCookie: boolean; trustLoopbackProxy?: boolean; ambiente?: Ambiente; agora?: () => Date;
  recaptcha?: Recaptcha | null;
}): express.Express {
  const app = express();
  app.disable('x-powered-by');
  if (trustLoopbackProxy) app.set('trust proxy', 'loopback');
  const api = express.Router();
  app.use('/api/v1', api);
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.use(express.json({ limit: '64kb' }));

  api.get('/ambiente', (_req, res) => {
    res.json({ ambiente });
  });
  api.get('/saude', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ status: 'ok', ambiente });
    } catch {
      res.status(503).json({ status: 'indisponivel', ambiente });
    }
  });

  async function autorizar(
    req: Request, res: Response, canal: Canal, acao?: Acao, escopo?: Escopo,
  ): Promise<UsuarioComPerfis | null> {
    const token = tokenDe(req, canal);
    // Distingue um usuário do outro canal de um cliente sem autenticação.
    const outroCanal = canal === 'app' ? 'web' : 'app';
    const outroToken = token ? undefined : tokenDe(req, outroCanal);
    const usuario = token ? await consultarSessao(db, canal, token) : null;
    if (!usuario) {
      if (outroToken && await consultarSessao(db, outroCanal, outroToken)) {
        erro(res, 403, 'Seu perfil não tem acesso a esta operação.');
      } else {
        erro(res, 401, 'Entre para continuar.');
      }
      return null;
    }
    if (acao && !permite(usuario.acessos, canal, acao, escopo)) {
      erro(res, 403, 'Seu perfil não tem acesso a esta operação.');
      return null;
    }
    return usuario;
  }

  const cookieOptions = { httpOnly: true, sameSite: 'strict' as const, secure: secureCookie, path: '/api/v1' };
  const limiteLogin = criarLimiteLogin();
  const limiteWeb = recaptcha === null ? limiteLogin : criarLimiteLogin();
  api.get('/sessao/web/configuracao', (_req, res) => {
    if (recaptcha === 'invalida') return erro(res, 503, verificacaoIndisponivel);
    res.json({ chaveRecaptcha: recaptcha?.chave ?? null });
  });
  for (const canal of ['app', 'web'] as const) {
    api.post('/sessao/' + canal, canal === 'web' ? limiteWeb : limiteLogin, async (req, res) => {
      const dados = v.safeParse(canal === 'web' ? loginWebSchema : loginSchema, req.body);
      if (!dados.success) return erro(res, 400, 'Informe o login e a senha.');
      if (canal === 'web' && recaptcha) {
        if (recaptcha === 'invalida') return erro(res, 503, verificacaoIndisponivel);
        const token = 'tokenRecaptcha' in dados.output ? dados.output.tokenRecaptcha : undefined;
        const verificacao = typeof token === 'string' ? await recaptcha.verificar(token) : 'recusada';
        if (verificacao === 'indisponivel') return erro(res, 503, 'A verificação do Google está indisponível. Tente novamente em instantes.');
        if (verificacao === 'recusada') return erro(res, 403, 'Não foi possível validar esta tentativa. Tente entrar novamente.');
      }
      const { login, senha } = dados.output;
      const sessao = await criarSessao(db, canal, login, senha);
      if (!sessao) return erro(res, 401, 'Login ou senha inválidos para este aplicativo.');
      if (canal === 'web') {
        res.cookie(cookieName, sessao.token, { ...cookieOptions, maxAge: sessionDurationMs });
        res.json(sessao.usuario);
      } else {
        const { id, nome, login } = sessao.usuario;
        const { acessos } = sessao.usuario;
        const vendas = acessos.some(({ codigo, permissoes }) => codigo !== 'entregador' && permissoes.length > 0);
        const perfil = vendas ? 'vendedor' : 'entregador';
        res.json({
          token: sessao.token, usuario: { id, nome, login, perfil },
          areas: {
            vendas,
            entregas: permite(acessos, 'app', 'consultarRotasAtribuidas', 'proprio'),
            confirmarRecebimento: permite(acessos, 'app', 'confirmarRecebimentoRota', 'proprio'),
          },
        });
      }
    });
    api.delete('/sessao/' + canal, async (req, res) => {
      const token = tokenDe(req, canal);
      // Evita aceitar uma solicitação de saída feita por um formulário de outro site.
      if (canal === 'web' && !req.is('application/json')) return erro(res, 415, 'Envie JSON.');
      if (token) await encerrarSessao(db, canal, token);
      if (canal === 'web') res.clearCookie(cookieName, cookieOptions);
      res.sendStatus(204);
    });
  }
  api.get('/sessao/web', async (req, res) => {
    const usuario = await autorizar(req, res, 'web');
    if (usuario) res.json(usuario);
  });

  api.get('/pedidos', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'consultarPedidos')) return;
    const cursor = v.safeParse(v.optional(validarId), req.query.antesDe);
    if (!cursor.success) return erro(res, 400, 'Página inválida.');
    res.json(await listarPedidos(db, cursor.output));
  });
  api.post('/pedidos/:numero/confirmacao', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'confirmarCampo');
    if (!usuario) return;
    if (!req.is('application/json')) return erro(res, 415, 'Envie JSON.');
    const numero = v.safeParse(validarId, req.params.numero);
    if (!numero.success) return erro(res, 400, 'Confira o número do pedido.');
    const resultado = await confirmarPedidoCampo(db, numero.output, usuario, agora);
    if (resultado === 'pedido') return erro(res, 404, 'Pedido de campo não encontrado.');
    if (resultado === 'autoria') return erro(res, 403, 'O pedido precisa ser confirmado por outra pessoa com o perfil exigido.');
    res.sendStatus(204);
  });
  api.get('/produtos', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'gerirProdutos')) return;
    const consulta = v.safeParse(consultaProdutosSchema, req.query);
    if (!consulta.success) return erro(res, 400, 'Confira o termo de busca e o número da página.');
    res.json(await listarProdutos(db, consulta.output));
  });
  api.post('/produtos', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'gerirProdutos')) return;
    const multipart = req.is('multipart/form-data');
    if (multipart && !await receberUploadFoto(req, res)) return;
    const dados = multipart
      ? v.safeParse(dadosMultipartCadastro, req.body)
      : v.safeParse(novoProdutoSchema, req.body);
    if (!dados.success) return erro(res, 400, 'Confira nome do produto, apresentação, unidade, preço padrão e estoque mínimo.');
    const foto = req.file && await prepararFoto(req.file.buffer);
    if (foto && !foto.success) return erro(res, foto.status, foto.mensagem);
    const resultado = await cadastrarProduto(db, dados.output, foto?.data);
    if (!resultado.success) return erro(res, 409, 'Este envio já foi usado para cadastrar outro produto.');
    res.status(resultado.criado ? 201 : 200).json(resultado.data);
  });
  api.patch('/produtos/:id', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'gerirProdutos')) return;
    const id = v.safeParse(validarId, req.params.id);
    const dados = v.safeParse(editarProdutoSchema, req.body);
    if (!id.success || !dados.success) return erro(res, 400, 'Confira o nome do produto e os dados das apresentações.');
    switch (await editarProduto(db, id.output, dados.output)) {
      case 'naoEncontrado': return erro(res, 404, 'Produto não encontrado.');
      case 'desatualizado': return erro(res, 409, 'Esta ficha foi atualizada. Reabra a ficha antes de editar novamente.');
      case 'apresentacoesInvalidas': return erro(res, 422, 'Edite apenas as apresentações deste produto.');
      case 'minimoInvalido': return erro(res, 422, 'Informe o estoque mínimo em quantidades inteiras para pacotes e caixas.');
      case 'materialInvalido': return erro(res, 422, 'Informe o tipo do material de uso interno. A unidade de contagem é exclusiva de uso interno.');
      case 'salvo': res.sendStatus(204);
    }
  });
  api.get('/produtos/:id/foto', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'gerirProdutos')) return;
    const id = v.safeParse(validarId, req.params.id);
    if (!id.success) return erro(res, 400, 'Confira o produto.');
    const foto = await consultarFoto(db, id.output);
    if (!foto) return erro(res, 404, 'Produto sem foto.');
    res.type('image/webp').set('X-Content-Type-Options', 'nosniff').end(foto);
  });
  api.put('/produtos/:id/foto', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'gerirProdutos')) return;
    const id = v.safeParse(validarId, req.params.id);
    if (!id.success) return erro(res, 400, 'Confira o produto.');
    if (!req.is('multipart/form-data')) return erro(res, 415, 'Escolha um arquivo de foto.');
    if (!await receberUploadFoto(req, res)) return;
    if (!req.file || Object.keys(req.body).length) return erro(res, 400, 'Escolha um único arquivo de foto.');
    const foto = await prepararFoto(req.file.buffer);
    if (!foto.success) return erro(res, foto.status, foto.mensagem);
    if (!await salvarFoto(db, id.output, foto.data)) return erro(res, 404, 'Produto não encontrado.');
    res.json({ versao: foto.data.versao });
  });
  api.delete('/produtos/:id/foto', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'gerirProdutos')) return;
    const id = v.safeParse(validarId, req.params.id);
    if (!id.success) return erro(res, 400, 'Confira o produto.');
    await removerFoto(db, id.output);
    res.sendStatus(204);
  });
  api.get('/cadastros/balcao', async (req, res) => {
    if (await autorizar(req, res, 'web', 'consultarCadastrosBalcao')) res.json(await listarCadastros(db));
  });
  api.get('/cadastros/campo/catalogo', async (req, res) => {
    if (!await autorizar(req, res, 'app', 'consultarCadastrosCampo')) return;
    res.json({ apresentacoes: await listarApresentacoesDeCampo(db, null) });
  });
  api.get('/cadastros/campo/clientes', async (req, res) => {
    if (!await autorizar(req, res, 'app', 'consultarCadastrosCampo')) return;
    res.json({ clientes: await listarClientesDeCampo(db) });
  });
  api.get('/cadastros/campo/cliente', async (req, res) => {
    if (!await autorizar(req, res, 'app', 'consultarCadastrosCampo')) return;
    const porId = req.query.id !== undefined;
    if (porId && req.query.cnpj !== undefined) return erro(res, 400, 'Informe só o CNPJ ou o ID do cliente.');
    const chave = porId ? v.safeParse(validarId, req.query.id) : v.safeParse(cnpjSchema, req.query.cnpj);
    if (!chave.success) return erro(res, 400, porId ? 'Confira o cliente informado.' : 'Confira o CNPJ informado.');
    const catalogo = await consultarCatalogoDoCliente(db, chave.output);
    if (!catalogo) return erro(res, 404, porId ? 'Cliente não cadastrado no Essentials.' : 'CNPJ não cadastrado no Essentials.');
    res.json(catalogo);
  });
  api.post('/cadastros/campo/cliente', async (req, res) => {
    const vendedor = await autorizar(req, res, 'app', 'cadastrarClienteCampo');
    if (!vendedor) return;
    const dados = v.safeParse(novoClienteCampoSchema, req.body);
    if (!dados.success) return erro(res, 400, 'Confira o CNPJ, o nome, o telefone com DDD e o endereço completo.');
    const catalogo = await cadastrarClienteCampo(db, vendedor, dados.output, agora());
    if (!catalogo) return erro(res, 409, 'Este CNPJ já está cadastrado. Consulte o cadastro existente.');
    res.status(201).json(catalogo);
  });
  api.get('/cadastros/conferencia', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'conferirCadastros')) return;
    const cursor = v.safeParse(v.optional(validarId), req.query.antesDe);
    if (!cursor.success) return erro(res, 400, 'Página inválida.');
    res.json(await listarCadastrosPendentes(db, cursor.output));
  });
  api.get('/cadastros/conferencia/total', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'conferirCadastros')) return;
    res.json({ total: await totalCadastrosPendentes(db) });
  });
  api.post('/cadastros/conferencia/:cliente/conferir', async (req, res) => {
    const administrador = await autorizar(req, res, 'web', 'conferirCadastros');
    if (!administrador) return;
    const cliente = v.safeParse(validarId, req.params.cliente);
    if (!cliente.success) return erro(res, 400, 'Cliente inválido.');
    if (!await conferirClienteCampo(db, cliente.output, administrador.id, agora())) return erro(res, 404, 'Cadastro de campo não encontrado.');
    res.sendStatus(204);
  });
  api.get('/pedidos/campo', async (req, res) => {
    const vendedor = await autorizar(req, res, 'app', 'consultarPedidos', 'proprio');
    if (!vendedor) return;
    const cursor = v.safeParse(v.optional(validarId), req.query.antesDe);
    if (!cursor.success) return erro(res, 400, 'Página inválida.');
    res.json(await listarPedidosDoVendedor(db, vendedor.id, cursor.output));
  });
  api.get('/pedidos/campo/:numero/entregas', async (req, res) => {
    const vendedor = await autorizar(req, res, 'app', 'consultarEntregas', 'proprio');
    if (!vendedor) return;
    const numero = v.safeParse(validarId, req.params.numero);
    if (!numero.success) return erro(res, 400, 'Número do pedido inválido.');
    const entrega = await consultarEntregas(db, numero.output, vendedor.id);
    if (!entrega) return erro(res, 404, 'Pedido não encontrado.');
    res.json(resumoParaVendedor(entrega));
  });
  api.get('/pedidos/campo/:numero', async (req, res) => {
    const vendedor = await autorizar(req, res, 'app', 'consultarPedidos', 'proprio');
    if (!vendedor) return;
    const numero = v.safeParse(validarId, req.params.numero);
    if (!numero.success) return erro(res, 400, 'Número do pedido inválido.');
    const pedido = await consultarPedidoDoVendedor(db, vendedor.id, numero.output);
    if (!pedido) return erro(res, 404, 'Pedido não encontrado.');
    res.json(pedido);
  });
  api.get('/pedidos/campo/:numero/correcoes', async (req, res) => {
    const vendedor = await autorizar(req, res, 'app', 'consultarCorrecoes', 'proprio');
    if (!vendedor) return;
    const numero = v.safeParse(validarId, req.params.numero);
    if (!numero.success) return erro(res, 400, 'Confira o número do pedido.');
    const r = await consultarCorrecoes(db, numero.output, vendedor.id);
    if (!r) return erro(res, 404, 'Pedido não encontrado.');
    res.json({ ...r, correcoes: r.correcoes.map(({ autorizadaPor: _, solicitadaPor: __, motivoAutorizacao: ___, ...correcao }) => correcao) });
  });
  api.post('/pedidos/campo/:numero/correcoes', async (req, res) => {
    const vendedor = await autorizar(req, res, 'app', 'solicitarCorrecao', 'proprio');
    if (!vendedor) return;
    const numero = v.safeParse(validarId, req.params.numero);
    const dados = v.safeParse(solicitarCorrecaoSchema, req.body);
    if (!numero.success || !dados.success) return erro(res, 400, 'Confira o pedido, as alterações e o motivo.');
    responderCorrecao(res, await solicitarCorrecao(db, vendedor, numero.output, dados.output, agora));
  });
  for (const origem of ['balcao', 'campo'] as const) {
    api.post('/pedidos/' + origem, async (req, res) => {
      const usuario = origem === 'campo'
        ? await autorizar(req, res, 'app', 'registrarCampo')
        : await autorizar(req, res, 'web', 'registrarBalcao');
      if (!usuario) return;
      const dados = origem === 'campo'
        ? v.safeParse(vendaCampoSchema, req.body)
        : v.safeParse(vendaBalcaoSchema, req.body);
      if (!dados.success) return erro(res, 400, 'Confira o cliente, a data, os itens e os preços do pedido.');
      const venda = dados.output;
      const retiradaImediata = 'retiradaImediata' in venda && venda.retiradaImediata === true;
      const resultado = await registrarPedido(db, usuario, venda, origem, retiradaImediata);
      if (!resultado.success) {
        if (resultado.error === 'conflito') return erro(res, 409, 'A identificação já pertence a uma venda com outros dados.');
        if (resultado.error === 'quantidade') return erro(res, 422, 'Pacotes e caixas exigem quantidade inteira.');
        if (resultado.error === 'precoMudou') return erro(res, 422, 'O preço foi atualizado. Confira o valor antes de registrar.');
        return erro(res, 422, 'Cliente ou apresentação não encontrado.');
      }
      res.status(resultado.criado ? 201 : 200).json(resultado.data);
    });
  }

  api.get('/rotas/entregadores', async (req, res) => {
    if (await autorizar(req, res, 'web', 'atribuirRotas')) res.json(await listarEntregadores(db));
  });
  api.get('/pedidos/:numero/rotas', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'atribuirRotas')) return;
    const numero = v.safeParse(validarId, req.params.numero);
    if (!numero.success) return erro(res, 400, 'Confira o número do pedido.');
    const rotas = await consultarRotasPedido(db, numero.output);
    if (!rotas) return erro(res, 404, 'Pedido não encontrado.');
    res.json(rotas);
  });
  api.post('/pedidos/:numero/rotas', async (req, res) => {
    const operador = await autorizar(req, res, 'web', 'atribuirRotas');
    if (!operador) return;
    const numero = v.safeParse(validarId, req.params.numero);
    const dados = v.safeParse(criarRotaSchema, req.body);
    if (!numero.success || !dados.success) return erro(res, 400, 'Confira o pedido, o entregador e o destino.');
    responderRota(res, await criarRota(db, numero.output, operador.id, dados.output, agora()));
  });
  api.patch('/pedidos/:numero/rotas/:rota', async (req, res) => {
    const operador = await autorizar(req, res, 'web', 'atribuirRotas');
    if (!operador) return;
    const numero = v.safeParse(validarId, req.params.numero);
    const rota = v.safeParse(validarId, req.params.rota);
    const dados = v.safeParse(editarRotaSchema, req.body);
    if (!numero.success || !rota.success || !dados.success) return erro(res, 400, 'Confira o pedido, a rota, o entregador e o destino.');
    responderRota(res, await editarRota(db, numero.output, rota.output, operador.id, dados.output, agora()));
  });
  api.get('/entregador/rotas', async (req, res) => {
    const entregador = await autorizar(req, res, 'app', 'consultarRotasAtribuidas', 'proprio');
    if (entregador) res.json(await listarRotasDoEntregador(db, entregador.id));
  });
  api.get('/entregador/rotas/:rota', async (req, res) => {
    const entregador = await autorizar(req, res, 'app', 'consultarRotasAtribuidas', 'proprio');
    if (!entregador) return;
    const numero = v.safeParse(validarId, req.params.rota);
    if (!numero.success) return erro(res, 400, 'Confira o número da rota.');
    const rota = await consultarRotaDoEntregador(db, entregador.id, numero.output, agora());
    if (!rota) return erro(res, 404, 'Rota não encontrada.');
    res.json(rota);
  });
  api.post('/entregador/rotas/:rota/recebimento', async (req, res) => {
    const entregador = await autorizar(req, res, 'app', 'confirmarRecebimentoRota', 'proprio');
    if (!entregador) return;
    const rota = v.safeParse(validarId, req.params.rota);
    const dados = v.safeParse(recebimentoRotaSchema, req.body);
    if (!rota.success || !dados.success) return erro(res, 400, 'Confira a rota e os dados do recebimento.');
    responderRecebimento(res, await registrarRecebimentoDaRota(db, entregador, rota.output, dados.output, agora), 'app');
  });

  api.get('/pedidos/:numero/saidas', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'consultarSaida')) return;
    const numero = v.safeParse(validarId, req.params.numero);
    if (!numero.success) return erro(res, 400, 'Confira o número do pedido.');
    const expedicao = await consultarExpedicao(db, numero.output, agora());
    if (!expedicao) return erro(res, 404, 'Pedido não encontrado.');
    res.json(expedicao);
  });
  api.post('/pedidos/:numero/saidas', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'registrarSaida');
    if (!usuario) return;
    const numero = v.safeParse(validarId, req.params.numero);
    const dados = v.safeParse(saidaEstoqueSchema, req.body);
    if (!numero.success || !dados.success) return erro(res, 400, 'Confira modalidade, lotes e quantidades da saída.');
    const resultado = await registrarSaida(db, usuario, numero.output, dados.output, agora);
    if (resultado.success) {
      res.status(resultado.criado ? 201 : 200).json(resultado.data);
      return;
    }
    switch (resultado.error) {
      case 'pedido': return erro(res, 404, 'Pedido não encontrado.');
      case 'naoConfirmado': return erro(res, 409, 'O pedido aguarda confirmação no administrativo.');
      case 'modalidade': return erro(res, 422, 'A saída deste pedido é por retirada no balcão.');
      case 'lote': return erro(res, 422, 'Confirme apenas lotes das apresentações pedidas.');
      case 'quantidade': return erro(res, 422, 'Pacotes e caixas exigem quantidade inteira.');
      case 'pendente': return erro(res, 409, 'A quantidade excede o que ainda falta despachar. Atualize o pedido e confira a saída.');
      case 'saldo': return erro(res, 409, 'Um lote venceu ou não tem saldo suficiente. Atualize o pedido e confira a saída.');
      case 'conflito': return erro(res, 409, 'O identificador já pertence a outra saída.');
      case 'concorrencia': return erro(res, 409, 'Houve outra movimentação ao mesmo tempo. Atualize o pedido e confira a saída.');
      case 'rotaMudou': return erro(res, 409, 'A rota para esta saída mudou. Atualize a sugestão e confira a atribuição.');
      case 'rotaModalidade': return erro(res, 422, 'Só saídas de frota própria podem vincular uma rota.');
    }
  });

  api.get('/pedidos/:numero/entregas', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'consultarEntregas')) return;
    const numero = v.safeParse(validarId, req.params.numero);
    if (!numero.success) return erro(res, 400, 'Confira o número do pedido.');
    const entregas = await consultarEntregas(db, numero.output);
    if (!entregas) return erro(res, 404, 'Pedido não encontrado.');
    res.json(entregas);
  });
  api.get('/pedidos/:numero/correcoes', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'consultarCorrecoes')) return;
    const numero = v.safeParse(validarId, req.params.numero);
    if (!numero.success) return erro(res, 400, 'Confira o número do pedido.');
    const r = await consultarCorrecoes(db, numero.output);
    if (!r) return erro(res, 404, 'Pedido não encontrado.');
    res.json(r);
  });
  api.post('/pedidos/:numero/correcoes/:correcao/aprovacao', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'aprovarCorrecao');
    if (!usuario) return;
    const numero = v.safeParse(validarId, req.params.numero);
    const correcao = v.safeParse(validarId, req.params.correcao);
    if (!numero.success || !correcao.success) return erro(res, 400, 'Confira o pedido e a correção.');
    responderCorrecao(res, await aprovarCorrecao(db, usuario, numero.output, correcao.output, agora));
  });
  api.post('/pedidos/:numero/cancelamentos', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'cancelarPendente');
    if (!usuario) return;
    const numero = v.safeParse(validarId, req.params.numero);
    const dados = v.safeParse(cancelarSaldoSchema, req.body);
    if (!numero.success || !dados.success) return erro(res, 400, 'Confira o pedido, as quantidades e o motivo do cancelamento.');
    const r = await registrarCancelamento(db, usuario, numero.output, dados.output, agora);
    if (r.success) {
      res.status(r.criado ? 201 : 200).json(r.data);
      return;
    }
    switch (r.error) {
      case 'pedido': return erro(res, 404, 'Pedido não encontrado.');
      case 'quantidade': return erro(res, 422, 'Use as apresentações do pedido. Pacotes e caixas exigem quantidades inteiras.');
      case 'pendente': return erro(res, 409, 'O cancelamento excede o saldo a despachar. Atualize as entregas para conferir.');
      case 'conflito': return erro(res, 409, 'Atualize as entregas e confira o histórico de cancelamentos.');
    }
  });
  api.post('/pedidos/:numero/saidas/:saida/recebimento', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'confirmarRecebimento', 'retirada');
    if (!usuario) return;
    const numero = v.safeParse(validarId, req.params.numero);
    const saida = v.safeParse(validarId, req.params.saida);
    const dados = v.safeParse(recebimentoSchema, req.body);
    if (!numero.success || !saida.success || !dados.success) return erro(res, 400, 'Confira a remessa e os dados do recebimento.');
    responderRecebimento(res, await registrarRecebimento(db, usuario, numero.output, saida.output, dados.output, agora), 'web');
  });

  api.get('/pedidos/:numero/saidas/:saida/devolucoes', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'consultarDevolucoes')) return;
    const numero = v.safeParse(validarId, req.params.numero);
    const saida = v.safeParse(validarId, req.params.saida);
    if (!numero.success || !saida.success) return erro(res, 400, 'Confira o pedido e a remessa.');
    const resultado = await consultarDevolucoes(db, numero.output, saida.output, agora());
    if (!resultado) return erro(res, 404, 'Remessa não encontrada neste pedido.');
    res.json(resultado);
  });
  api.post('/pedidos/:numero/saidas/:saida/devolucoes', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'registrarDevolucao');
    if (!usuario) return;
    const numero = v.safeParse(validarId, req.params.numero);
    const saida = v.safeParse(validarId, req.params.saida);
    const dados = v.safeParse(devolucaoSchema, req.body);
    if (!numero.success || !saida.success || !dados.success) return erro(res, 400, 'Confira a remessa e os dados da devolução.');
    const resultado = await registrarDevolucao(db, usuario, numero.output, saida.output, dados.output, agora);
    if (resultado.success) {
      res.status(resultado.criado ? 201 : 200).json(resultado.data);
      return;
    }
    switch (resultado.error) {
      case 'remessa': return erro(res, 404, 'Remessa não encontrada neste pedido.');
      case 'recebimento': return erro(res, 409, 'Confirme o recebimento da remessa primeiro.');
      case 'quantidade': return erro(res, 422, 'Confira os lotes da remessa, as quantidades e o motivo de cada descarte.');
      case 'vencido': return erro(res, 422, 'Lote vencido não pode voltar para venda.');
      case 'limite': return erro(res, 409, 'A devolução excede o saldo devolvível do lote ou da origem selecionada.');
      case 'conflito': return erro(res, 409, 'Atualize a remessa e confira se a devolução já está no histórico.');
    }
  });

  api.get('/estoque/apresentacoes', async (req, res) => {
    const usuario = await autorizar(req, res, 'web');
    if (!usuario) return;
    if (!permite(usuario.acessos, 'web', 'consultarEstoque') && !permite(usuario.acessos, 'web', 'registrarEntrada')) {
      return erro(res, 403, 'Seu perfil não tem acesso a esta operação.');
    }
    res.json(await listarApresentacoesEstoque(db));
  });
  api.get('/estoque/faltas-para-despacho', async (req, res) => {
    if (await autorizar(req, res, 'web', 'consultarEstoque')) res.json(await consultarFaltasParaDespacho(db, agora()));
  });
  api.get('/producao/demanda', async (req, res) => {
    if (await autorizar(req, res, 'web', 'consultarDemandaProducao')) res.json(await consultarDemandaProducao(db, agora()));
  });
  function responderMaterial(res: Response, resultado: RegistroMaterial | ResultadoFracionamento): void {
    if (typeof resultado !== 'string') {
      res.status(resultado.criado ? 201 : 200).json({ numero: resultado.numero });
      return;
    }
    switch (resultado) {
      case 'cadastro': return erro(res, 422, 'Confira os materiais e os lotes selecionados.');
      case 'quantidade': return erro(res, 422, 'Informe lote e validade para kg. Materiais contados exigem quantidade inteira.');
      case 'contado': return erro(res, 409, 'Esse material já tem saldo ou contagem nesse local.');
      case 'saldo': return erro(res, 409, 'Confira o saldo apto do lote e a quantidade ainda pendente.');
      case 'conflito': return erro(res, 409, 'Este identificador já foi usado em outro envio.');
      case 'naoEncontrado': return erro(res, 404, 'Solicitação não encontrada.');
      case 'peso': return erro(res, 422, 'Cada lote deve ter peso suficiente para as unidades inteiras informadas, além da perda.');
      case 'estado': return erro(res, 409, 'A chefia precisa encaminhar o fracionamento antes da conferência de entrada.');
      case 'vencido': return erro(res, 409, 'O lote vencido não pode ser liberado como apto.');
    }
  }
  api.get('/materiais', async (req, res) => {
    if (await autorizar(req, res, 'web', 'consultarMateriais')) res.json(await consultarMateriais(db, agora()));
  });
  api.get('/materiais/solicitacoes', async (req, res) => {
    if (await autorizar(req, res, 'web', 'consultarMateriais')) res.json(await consultarSolicitacoes(db));
  });
  api.post('/materiais/contagens', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'registrarContagemMaterial');
    if (!usuario) return;
    const dados = v.safeParse(contagemMaterialSchema, req.body);
    if (!dados.success) return erro(res, 400, 'Confira material, local e quantidades da contagem.');
    responderMaterial(res, await registrarContagem(db, usuario, dados.output, agora()));
  });
  api.post('/materiais/solicitacoes', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'solicitarMateriais');
    if (!usuario) return;
    const dados = v.safeParse(solicitarMateriaisSchema, req.body);
    if (!dados.success) return erro(res, 400, 'Confira os materiais e as quantidades.');
    responderMaterial(res, await solicitarMateriais(db, usuario, dados.output, agora()));
  });
  api.post('/materiais/solicitacoes/:numero/entregas', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'entregarMateriais');
    if (!usuario) return;
    const numero = v.safeParse(validarId, req.params.numero);
    const dados = v.safeParse(entregarMateriaisSchema, req.body);
    if (!numero.success || !dados.success) return erro(res, 400, 'Confira a solicitação, os lotes e as quantidades.');
    responderMaterial(res, await confirmarEntregaMateriais(db, usuario, numero.output, dados.output, agora()));
  });
  api.get('/producao/fracionamentos', async (req, res) => {
    if (await autorizar(req, res, 'web', 'consultarFracionamentos')) res.json(await consultarFracionamentos(db));
  });
  api.get('/producao/fracionamentos/destinos', async (req, res) => {
    if (await autorizar(req, res, 'web', 'lancarFracionamento')) res.json(await listarDestinosFracionamento(db));
  });
  api.post('/producao/fracionamentos/sugestao', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'lancarFracionamento')) return;
    const dados = v.safeParse(pedirSugestaoSchema, req.body);
    if (!dados.success) return erro(res, 400, 'Confira matéria-prima, quantidade e peso por unidade.');
    res.json(await sugerirFracionamento(db, dados.output, agora()));
  });
  api.post('/producao/fracionamentos', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'lancarFracionamento');
    if (!usuario) return;
    const dados = v.safeParse(lancarFracionamentoSchema, req.body);
    if (!dados.success) return erro(res, 400, 'Confira os lotes, pesos, quantidades, validades e motivos de perda.');
    responderMaterial(res, await lancarFracionamento(db, usuario, dados.output, agora()));
  });
  api.post('/producao/fracionamentos/:numero/encaminhamento', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'encaminharFracionamento');
    if (!usuario) return;
    const numero = v.safeParse(validarId, req.params.numero);
    if (!numero.success) return erro(res, 400, 'Confira o número do fracionamento.');
    const resultado = await encaminharFracionamento(db, numero.output, usuario, agora());
    if (resultado === 'naoEncontrado') return erro(res, 404, 'Fracionamento não encontrado.');
    responderMaterial(res, resultado);
  });
  api.post('/producao/fracionamentos/:numero/entrada', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'conferirFracionamento');
    if (!usuario) return;
    const numero = v.safeParse(validarId, req.params.numero);
    const dados = v.safeParse(conferirEntradaFracionamentoSchema, req.body);
    if (!numero.success || !dados.success) return erro(res, 400, 'Informe a quantidade apta de cada grupo.');
    const resultado = await conferirFracionamento(db, numero.output, usuario, dados.output, agora());
    if (resultado === 'naoEncontrado') return erro(res, 404, 'Fracionamento não encontrado.');
    if (resultado === 'quantidade') return erro(res, 422, 'Informe para cada grupo uma quantidade apta até o total produzido.');
    responderMaterial(res, resultado);
  });
  api.get('/estoque/saldos/:apresentacaoId', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'consultarEstoque')) return;
    const id = v.safeParse(validarId, req.params.apresentacaoId);
    if (!id.success) return erro(res, 400, 'Confira a apresentação.');
    const saldos = await consultarSaldos(db, id.output, agora());
    if (!saldos) return erro(res, 404, 'Apresentação não encontrada.');
    res.json(saldos);
  });
  api.get('/estoque/entradas/:numero', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'consultarEstoque')) return;
    const numero = v.safeParse(validarId, req.params.numero);
    if (!numero.success) return erro(res, 400, 'Confira o número da entrada.');
    const entrada = await consultarEntrada(db, numero.output);
    if (!entrada) return erro(res, 404, 'Entrada não encontrada.');
    res.json(entrada);
  });
  api.post('/estoque/entradas', async (req, res) => {
    const usuario = await autorizar(req, res, 'web', 'registrarEntrada');
    if (!usuario) return;
    const dados = v.safeParse(entradaEstoqueSchema, req.body);
    if (!dados.success) return erro(res, 400, 'Confira apresentação, códigos, validades e quantidades. Não repita lote e validade.');
    const resultado = await registrarEntrada(db, usuario, dados.output, agora());
    if (!resultado.success) {
      if (resultado.error === 'conflito') return erro(res, 409, 'O identificador já pertence a outra entrada.');
      if (resultado.error === 'quantidade') return erro(res, 422, 'Pacotes e caixas exigem quantidade inteira.');
      return erro(res, 422, 'Apresentação não encontrada.');
    }
    res.status(resultado.criado ? 201 : 200).json(resultado.data);
  });

  api.get('/usuarios', async (req, res) => {
    if (await autorizar(req, res, 'web', 'gerirUsuarios')) res.json({ usuarios: await listarUsuarios(db) });
  });
  api.get('/perfis', async (req, res) => {
    if (await autorizar(req, res, 'web', 'gerirUsuarios')) res.json({ perfis: await listarPerfis(db) });
  });
  api.get('/perfis/:codigo/historico', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'gerirUsuarios')) return;
    const codigo = v.safeParse(perfilSchema, req.params.codigo);
    const cursor = v.safeParse(v.optional(validarId), req.query.antesDe);
    if (!codigo.success || !cursor.success) return erro(res, 400, 'Confira o perfil e a página.');
    if (!await consultarPerfil(db, codigo.output)) return erro(res, 404, 'Perfil não encontrado.');
    res.json(await historicoPerfil(db, codigo.output, cursor.output));
  });
  function responderPerfil(res: Response, resultado: Awaited<ReturnType<typeof salvarPerfil>>, status: number): void {
    if (resultado.success) { res.status(status).json(resultado.data); return; }
    switch (resultado.error) {
      case 'permissao': return erro(res, 403, 'Seu perfil não tem acesso a esta operação.');
      case 'protegido': return erro(res, 409, 'O perfil Administrador é protegido.');
      case 'invalido': return erro(res, 400, 'Confira as permissões disponíveis para o perfil e o canal.');
      case 'naoEncontrado': return erro(res, 404, 'Perfil não encontrado.');
    }
  }
  api.post('/perfis', async (req, res) => {
    const autor = await autorizar(req, res, 'web', 'gerirUsuarios');
    if (!autor) return;
    const dados = v.safeParse(criarPerfilSchema, req.body);
    if (!dados.success) return erro(res, 400, 'Confira nome, canal e permissões.');
    responderPerfil(res, await salvarPerfil(db, autor.id, { canal: dados.output.canal }, dados.output, agora), 201);
  });
  api.patch('/perfis/:codigo', async (req, res) => {
    const autor = await autorizar(req, res, 'web', 'gerirUsuarios');
    if (!autor) return;
    const codigo = v.safeParse(perfilSchema, req.params.codigo);
    const dados = v.safeParse(editarPerfilSchema, req.body);
    if (!codigo.success || !dados.success) return erro(res, 400, 'Confira nome e permissões.');
    responderPerfil(res, await salvarPerfil(db, autor.id, { codigo: codigo.output }, dados.output, agora), 200);
  });
  function responderSituacao(res: Response, resultado: Awaited<ReturnType<typeof mudarSituacaoConta>>): void {
    switch (resultado) {
      case 'salvo': res.json({ salvo: true }); return;
      case 'permissao': return erro(res, 403, 'Seu perfil não tem acesso a esta operação.');
      case 'protegido': return erro(res, 409, 'O Administrador precisa manter seu acesso.');
      case 'invalido': return erro(res, 400, 'Selecione somente os vínculos disponíveis na revisão.');
      case 'naoEncontrado': return erro(res, 404, 'Registro não encontrado.');
      case 'desatualizado': return erro(res, 409, 'Os vínculos ou a situação mudaram. Reabra a revisão antes de confirmar.');
    }
  }
  api.get('/perfis/:codigo/situacao', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'gerirUsuarios')) return;
    const codigo = v.safeParse(perfilSchema, req.params.codigo);
    if (!codigo.success) return erro(res, 400, 'Confira o perfil.');
    const dados = await consultarImpactoPerfil(db, codigo.output);
    if (!dados) return erro(res, 404, 'Perfil não encontrado.');
    res.json(dados);
  });
  api.patch('/perfis/:codigo/situacao', async (req, res) => {
    const autor = await autorizar(req, res, 'web', 'gerirUsuarios');
    if (!autor) return;
    const codigo = v.safeParse(perfilSchema, req.params.codigo);
    const dados = v.safeParse(situacaoPerfilSchema, req.body);
    if (!codigo.success || !dados.success) return erro(res, 400, 'Confira o perfil e as contas revisadas.');
    responderSituacao(res, await mudarSituacaoPerfil(db, autor.id, codigo.output, dados.output, agora));
  });
  api.patch('/usuarios/:id/situacao', async (req, res) => {
    const autor = await autorizar(req, res, 'web', 'gerirUsuarios');
    if (!autor) return;
    const id = v.safeParse(validarId, req.params.id);
    const dados = v.safeParse(situacaoContaSchema, req.body);
    if (!id.success || !dados.success) return erro(res, 400, 'Confira a conta e os perfis revisados.');
    responderSituacao(res, await mudarSituacaoConta(db, autor.id, id.output, dados.output, agora));
  });
  api.get('/usuarios/:id/historico-de-atribuicoes', async (req, res) => {
    if (!await autorizar(req, res, 'web', 'gerirUsuarios')) return;
    const id = v.safeParse(validarId, req.params.id);
    const cursor = v.safeParse(v.optional(validarId), req.query.antesDe);
    if (!id.success || !cursor.success) return erro(res, 400, 'Confira o usuário e a página.');
    res.json(await consultarHistoricoDeAtribuicoes(db, id.output, cursor.output));
  });
  api.post('/usuarios', async (req, res) => {
    const administrador = await autorizar(req, res, 'web', 'gerirUsuarios');
    if (!administrador) return;
    const dados = v.safeParse(novoUsuarioSchema, req.body);
    if (!dados.success) return erro(res, 400, 'Confira nome, login, perfis e senha de pelo menos 12 caracteres.');
    const resultado = await criarUsuario(db, administrador.id, dados.output, agora);
    if (!resultado.success) {
      if (resultado.error === 'perfisInvalidos') return erro(res, 400, 'Escolha perfis existentes e disponíveis.');
      return erro(res, 403, 'Seu perfil não tem acesso a esta operação.');
    }
    res.status(201).json(resultado.data);
  });
  api.patch('/usuarios/:id', async (req, res) => {
    const administrador = await autorizar(req, res, 'web', 'gerirUsuarios');
    if (!administrador) return;
    const id = v.safeParse(validarId, req.params.id);
    const dados = v.safeParse(alterarUsuarioSchema, req.body);
    if (!id.success || !dados.success) return erro(res, 400, 'Confira os dados do usuário e os perfis de acesso.');
    const resultado = await alterarUsuario(db, administrador.id, id.output, dados.output, agora);
    if (resultado.success) {
      res.json(resultado.data);
    } else if (resultado.error === 'perfilProprio') {
      erro(res, 409, 'O administrador precisa manter o próprio perfil.');
    } else if (resultado.error === 'permissao') {
      erro(res, 403, 'Seu perfil não tem acesso a esta operação.');
    } else if (resultado.error === 'perfisInvalidos') {
      erro(res, 400, 'Escolha perfis existentes e disponíveis.');
    } else if (resultado.error === 'contaInativa') {
      erro(res, 409, 'Reative a conta antes de editar.');
    } else {
      erro(res, 404, 'Usuário não encontrado.');
    }
  });

  api.use((_req, res) => erro(res, 404, 'Operação não encontrada.'));
  const processarErro: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (isDuplicate(error)) return erro(res, 409, 'Este login já está em uso.');
    if (error instanceof Error && 'status' in error) {
      if (error.status === 400) return erro(res, 400, 'JSON inválido.');
      if (error.status === 413) return erro(res, 413, 'O pedido excede o tamanho permitido.');
    }
    console.error('Falha ao processar a solicitação.', error instanceof Error ? error.name : typeof error);
    erro(res, 500, 'Não foi possível concluir a operação. Tente novamente.');
  };
  app.use(processarErro);
  app.use(express.static(fileURLToPath(new URL('../web/', import.meta.url))));
  return app;
}
