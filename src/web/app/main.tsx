import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { parse } from 'valibot';
import { loginWebConfigSchema } from '../../contracts/login-web.js';
import { permite } from '../../contracts/acesso.js';
import type { Acao } from '../../contracts/acesso.js';
import { ambienteSchema, usuarioComPerfisSchema } from '../../contracts/pilot.js';
import type { Ambiente, UsuarioComPerfis } from '../../contracts/pilot.js';
import { CadastrosPendentes, useTotalCadastrosPendentes } from '../pages/cadastros/pendentes.js';
import { Estoque } from '../pages/estoque/index.js';
import { Pedidos } from '../pages/pedidos/index.js';
import { Demanda } from '../pages/producao/demanda.js';
import { Fracionamentos } from '../pages/producao/fracionamentos.js';
import { Materiais } from '../pages/producao/materiais.js';
import { Produtos } from '../pages/produtos/index.js';
import { Perfis } from '../pages/perfis/perfis.js';
import { Usuarios } from '../pages/usuarios/index.js';
import { acessoRecusado, api, json } from '../shared/api/index.js';
import { Icone } from '../shared/ui/icone.js';
import { EstadoVazio } from '../shared/ui/pagina.js';
import marcaClara from './marca/fundo-claro.png';
import marcaNegativa from './marca/negativa.png';
import simbolo from './marca/simbolo.png';
import { tokenDoLogin } from './recaptcha.js';
import '@fontsource-variable/domine/wght.css';
import '@fontsource-variable/plus-jakarta-sans/wght.css';
import './style.css';

const titulos = {
  pedidos: 'Pedidos', estoque: 'Estoque', produtos: 'Produtos', cadastros: 'Conferência de clientes', usuarios: 'Usuários',
  perfis: 'Perfis e permissões', producao: 'Demanda e saldos', materiais: 'Materiais', fracionamentos: 'Fracionamentos',
};
type Tela = keyof typeof titulos;
const acessoDaTela: Record<Tela, readonly Acao[]> = {
  pedidos: ['consultarPedidos', 'registrarBalcao', 'consultarCadastrosBalcao', 'consultarSaida', 'registrarSaida',
    'consultarEntregas', 'confirmarRecebimento', 'consultarCorrecoes', 'aprovarCorrecao', 'confirmarCampo',
    'cancelarPendente', 'consultarDevolucoes', 'registrarDevolucao'],
  estoque: ['consultarEstoque', 'registrarEntrada'], produtos: ['gerirProdutos'],
  cadastros: ['conferirCadastros'], usuarios: ['gerirUsuarios'], perfis: ['gerirUsuarios'],
  producao: ['consultarDemandaProducao'],
  materiais: ['consultarMateriais'], fracionamentos: ['consultarFracionamentos', 'lancarFracionamento'],
};
const modulos: { nome: string; grupos: { nome?: string; telas: Tela[] }[] }[] = [
  { nome: 'Administrativo', grupos: [
    { telas: ['pedidos'] }, { nome: 'Cadastros', telas: ['produtos', 'cadastros'] }, { telas: ['usuarios', 'perfis'] },
  ] },
  { nome: 'Financeiro', grupos: [] },
  { nome: 'Estoque', grupos: [{ telas: ['estoque'] }] },
  { nome: 'Produção', grupos: [{ telas: ['producao', 'materiais', 'fracionamentos'] }] },
];
const breakpointMenu = window.matchMedia('(max-width: 54rem)');

function Identidade({ clara = false }: { clara?: boolean }) {
  return <div className="brand">
    <img src={clara ? marcaClara : marcaNegativa} alt="Casa das Amêndoas" />
    <span>Administrativo</span>
  </div>;
}

function FaixaAmbiente({ ambiente }: { ambiente: Ambiente }) {
  if (ambiente === 'prd') return null;
  const mensagem = ambiente === 'hml' ? 'Ambiente de homologação (HML)' : 'Ambiente de desenvolvimento (DSV) — dados de teste';
  return <div className={`env-banner env-banner-${ambiente}`} role="note">{mensagem}</div>;
}

function ambientePorHost(): Ambiente {
  const host = window.location.hostname;
  if (/(?:^|\.)[^.]*-dsv\./i.test(host)) return 'dsv';
  if (host === 'amendoas-adm-hml.homologacao-app.com.br' || host === 'amendoas-adm.homologacao-app.com.br') return 'hml';
  return 'prd';
}

function consultarConfiguracaoLogin() {
  return api('/sessao/web/configuracao', (value) => parse(loginWebConfigSchema, value));
}

function Login({ ambiente, onLogin }: { ambiente: Ambiente; onLogin: (usuario: UsuarioComPerfis) => void }) {
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [protegeComGoogle, setProtegeComGoogle] = useState(false);
  const [mostraSenha, setMostraSenha] = useState(false);

  useEffect(() => {
    void consultarConfiguracaoLogin().then((config) => {
      if (config.success && config.data.chaveRecaptcha) setProtegeComGoogle(true);
    });
  }, []);

  async function entrar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enviando) return;
    const dados = new FormData(event.currentTarget);
    setEnviando(true);
    setErro('');
    try {
      const config = await consultarConfiguracaoLogin();
      if (!config.success) return setErro(config.mensagem);
      const chave = config.data.chaveRecaptcha;
      setProtegeComGoogle(chave !== null);
      const tokenRecaptcha = chave ? await tokenDoLogin(chave) : undefined;
      const resultado = await api('/sessao/web', (value) => parse(usuarioComPerfisSchema, value), json('POST', {
        login: dados.get('login'), senha: dados.get('senha'), tokenRecaptcha,
      }));
      if (!resultado.success) return setErro(resultado.mensagem);
      if (chave) {
        // A sessão já está no cookie. Recarregue sem levar o script do Google para o painel.
        window.location.reload();
      } else {
        onLogin(resultado.data);
      }
    } catch {
      setErro('Não foi possível carregar a verificação do Google. Confira a conexão e tente novamente.');
    } finally {
      setEnviando(false);
    }
  }

  return <>
    <FaixaAmbiente ambiente={ambiente} />
    <main className="login">
      <div className="login-header">
        <Identidade />
      </div>
      <form onSubmit={entrar} className="panel">
        <div>
          <h1>Entrar no administrativo</h1>
          <p>Use sua conta para acessar a operação.</p>
        </div>
        <label>Login<input name="login" autoComplete="username" autoCapitalize="none" required maxLength={60} /></label>
        <div className="senha">
          <label>Senha<input name="senha" type={mostraSenha ? 'text' : 'password'} autoComplete="current-password"
            required maxLength={128} /></label>
          <button type="button" className="icone-botao" aria-label={mostraSenha ? 'Ocultar senha' : 'Mostrar senha'}
            onClick={() => setMostraSenha(!mostraSenha)}><Icone nome={mostraSenha ? 'olhoFechado' : 'olho'} /></button>
        </div>
        {erro && <p role="alert" className="erro">{erro}</p>}
        <button disabled={enviando} type="submit">{enviando ? 'Entrando…' : 'Entrar'} <Icone nome="seta" /></button>
        {protegeComGoogle && <p className="login-recaptcha">
          Este site é protegido pelo reCAPTCHA. Aplicam-se a{' '}
          <a href="https://policies.google.com/privacy">Política de Privacidade</a> e os{' '}
          <a href="https://policies.google.com/terms">Termos de Serviço</a> do Google.
        </p>}
      </form>
    </main>
  </>;
}

function App() {
  const [ambiente, setAmbiente] = useState<Ambiente>(() => ambientePorHost());
  const [usuario, setUsuario] = useState<UsuarioComPerfis | null | undefined>(undefined);
  const [destino, setDestino] = useState<Tela>('pedidos');
  const [erro, setErro] = useState('');
  const [saindo, setSaindo] = useState(false);
  const [menuMobile, setMenuMobile] = useState(breakpointMenu.matches);
  const [menuAberto, setMenuAberto] = useState(false);
  const [menuFechando, setMenuFechando] = useState(false);
  const menu = useRef<HTMLDialogElement>(null);
  const botaoMenu = useRef<HTMLButtonElement>(null);
  const botaoFecharMenu = useRef<HTMLButtonElement>(null);
  const focoAposMenu = useRef<'menu' | 'conteudo'>('menu');
  const temSessao = Boolean(usuario);
  const perfis = usuario?.acessos ?? [];
  const permiteTela = (tela: Tela) => acessoDaTela[tela].some((acao) =>
    permite(perfis, 'web', acao) || (acao === 'confirmarRecebimento' && permite(perfis, 'web', acao, 'retirada')));
  const podeConferir = permite(perfis, 'web', 'conferirCadastros');
  const pendencias = useTotalCadastrosPendentes(podeConferir);
  const navegacao = modulos.map(({ nome, grupos }) => ({
    nome, grupos: grupos.map(({ nome, telas }) => ({
      nome, telas: telas.filter(permiteTela),
    })).filter(({ telas }) => telas.length > 0),
  })).filter(({ grupos }) => grupos.length > 0);
  const tela = permiteTela(destino) ? destino : navegacao[0]?.grupos[0]?.telas[0];
  const temMenu = Boolean(tela);

  useEffect(() => {
    const mudar = (evento: MediaQueryListEvent) => {
      setMenuMobile(evento.matches);
      setMenuAberto(false);
      setMenuFechando(false);
    };
    breakpointMenu.addEventListener('change', mudar);
    return () => breakpointMenu.removeEventListener('change', mudar);
  }, []);

  useEffect(() => {
    if (!menuAberto || !temSessao || !menuMobile || !temMenu) return;
    document.documentElement.classList.add('menu-mobile-aberto');
    return () => document.documentElement.classList.remove('menu-mobile-aberto');
  }, [menuAberto, temSessao, menuMobile, temMenu]);

  useEffect(() => {
    if (!menuFechando) return;
    const limite = window.setTimeout(() => menu.current?.close(), 280);
    return () => window.clearTimeout(limite);
  }, [menuFechando]);

  useEffect(() => {
    if (!temSessao || !tela) {
      setMenuAberto(false);
      setMenuFechando(false);
    }
  }, [temSessao, tela]);

  useEffect(() => {
    void api('/ambiente', (value) => parse(ambienteSchema, value)).then((resultado) => {
      if (resultado.success) setAmbiente(resultado.data.ambiente);
    });
    void api('/sessao/web', (value) => parse(usuarioComPerfisSchema, value)).then((resultado) => {
      setUsuario(resultado.success ? resultado.data : null);
    });
  }, []);

  useEffect(() => {
    if (!temSessao) return;
    let controller: AbortController | undefined;
    function atualizarAcesso() {
      controller?.abort();
      const atual = new AbortController();
      controller = atual;
      void api('/sessao/web', (value) => parse(usuarioComPerfisSchema, value), { signal: atual.signal }).then((resultado) => {
        if (atual.signal.aborted) return;
        if (resultado.success) setUsuario((anterior) => anterior ? resultado.data : anterior);
        else if (resultado.status === 401) setUsuario(null);
      });
    }
    window.addEventListener('focus', atualizarAcesso);
    window.addEventListener(acessoRecusado, atualizarAcesso);
    atualizarAcesso();
    return () => {
      controller?.abort();
      window.removeEventListener('focus', atualizarAcesso);
      window.removeEventListener(acessoRecusado, atualizarAcesso);
    };
  }, [temSessao, destino]);

  useEffect(() => {
    const base = `${tela ? titulos[tela] : 'Administrativo'} | Casa das Amêndoas`;
    document.title = ambiente === 'prd' ? base : `[${ambiente.toUpperCase()}] ${base}`;
  }, [ambiente, tela]);

  async function sair() {
    setSaindo(true);
    const resultado = await api('/sessao/web', () => null, json('DELETE', {}));
    setSaindo(false);
    if (resultado.success) {
      setUsuario(null);
      setDestino('pedidos');
      setErro('');
    } else {
      setErro(resultado.mensagem);
    }
  }

  if (usuario === undefined) return <>
    <FaixaAmbiente ambiente={ambiente} />
    <main className="carregamento"><Identidade clara /><p className="status" role="status">Carregando o administrativo…</p></main>
  </>;
  if (usuario === null) return <Login ambiente={ambiente} onLogin={(conta) => { setDestino('pedidos'); setUsuario(conta); }} />;

  function abrirTela(tela: Tela) {
    setDestino(tela);
    if (menu.current?.open) fecharMenu('conteudo');
    else document.getElementById('conteudo')?.focus();
    window.scrollTo(0, 0);
  }

  function abrirMenu() {
    if (!menu.current || menu.current.open) return;
    menu.current.showModal();
    botaoFecharMenu.current?.focus();
    setMenuAberto(true);
  }

  function fecharMenu(foco: 'menu' | 'conteudo' = 'menu') {
    if (menuFechando) return;
    focoAposMenu.current = foco;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) menu.current?.close();
    else setMenuFechando(true);
  }

  function itemDeMenu(destino: Tela) {
    const total = destino === 'cadastros' ? pendencias.total : null;
    return <button key={destino} type="button" aria-current={tela === destino ? 'page' : undefined} onClick={() => abrirTela(destino)}>
      <Icone nome={destino} /><span>{titulos[destino]}{total !== null && total > 0 &&
        <span className="contador-cadastros"> ({total})</span>}</span>
    </button>;
  }

  const itensMenu = navegacao.length > 0 && <nav aria-label="Módulos" className="nav">
    {navegacao.map(({ nome, grupos }) => <section key={nome} className="nav-modulo" aria-label={nome}>
      <h2 className="nav-label">{nome}</h2>
      {grupos.map(({ nome, telas }) => nome
        ? <div key={nome} className="nav-grupo" role="group" aria-label={nome}>
          <span className="nav-subtitulo">{nome}</span>{telas.map(itemDeMenu)}
        </div>
        : telas.map(itemDeMenu))}
    </section>)}
  </nav>;

  return <>
    <a href="#conteudo" className="skip-link">Ir para o conteúdo</a>
    <FaixaAmbiente ambiente={ambiente} />
    <div className="workspace">
      {!menuMobile && <aside className="sidebar"><Identidade />{itensMenu}</aside>}
      {menuMobile && itensMenu && <dialog ref={menu} id="menu-mobile" className="sidebar menu-mobile"
        aria-label="Menu de navegação" data-fechando={menuFechando || undefined}
        onCancel={(evento) => { evento.preventDefault(); fecharMenu(); }}
        onClick={(evento) => { if (evento.target === evento.currentTarget) fecharMenu(); }}
        onAnimationEnd={(evento) => {
          if (menuFechando && evento.target === evento.currentTarget && evento.animationName === 'recolher-menu') menu.current?.close();
        }}
        onClose={() => {
          setMenuAberto(false);
          setMenuFechando(false);
          if (focoAposMenu.current === 'conteudo') document.getElementById('conteudo')?.focus();
          else botaoMenu.current?.focus();
        }}>
        <div className="menu-mobile-painel">
          <div className="menu-mobile-cabecalho">
            <Identidade />
            <button type="button" className="menu-icone" ref={botaoFecharMenu} aria-label="Fechar menu" onClick={() => fecharMenu()}>
              <Icone nome="fechar" />
            </button>
          </div>
          {itensMenu}
        </div>
      </dialog>}
      <header className="masthead">
        <div className="masthead-title">
          {menuMobile && itensMenu && <button type="button" className="menu-icone secondary" ref={botaoMenu}
            aria-label="Abrir menu" aria-haspopup="dialog" aria-controls="menu-mobile" aria-expanded={menuAberto} onClick={abrirMenu}>
            <Icone nome="menu" />
          </button>}
          <img src={simbolo} alt="Casa das Amêndoas" className="simbolo-compacto" />
          <span className="masthead-desktop">Painel administrativo</span>
          <span className="masthead-mobile">{tela ? titulos[tela] : 'Administrativo'}</span>
        </div>
        <div className="usuario">
          <div><strong>{usuario.nome}</strong><small>{perfis.map(({ nome }) => nome).join(' · ')}</small></div>
          <button type="button" className="secondary" disabled={saindo} onClick={sair}><Icone nome="sair" /> Sair</button>
        </div>
      </header>
      <main id="conteudo" className="main" tabIndex={-1}>
        {erro && <p role="alert" className="erro">{erro}</p>}
        {!tela && <EstadoVazio titulo="Nenhum módulo disponível" descricao="Seus perfis ainda não têm acesso às rotinas publicadas no ADM." />}
        {tela === 'pedidos' && <Pedidos usuarioId={usuario.id} perfis={perfis}
          cadastros={podeConferir ? { ...pendencias, abrir: () => abrirTela('cadastros') } : null} />}
        {tela === 'estoque' && <Estoque usuarioId={usuario.id} podeRegistrar={permite(perfis, 'web', 'registrarEntrada')}
          podeConsultar={permite(perfis, 'web', 'consultarEstoque')} />}
        {tela === 'produtos' && <Produtos usuarioId={usuario.id} />}
        {tela === 'producao' && <Demanda />}
        {tela === 'materiais' && <Materiais key={usuario.id} usuarioId={usuario.id}
          podeSolicitar={permite(perfis, 'web', 'solicitarMateriais')} podeContar={permite(perfis, 'web', 'registrarContagemMaterial')}
          podeEntregar={permite(perfis, 'web', 'entregarMateriais')} />}
        {tela === 'fracionamentos' && <Fracionamentos key={usuario.id} usuarioId={usuario.id}
          podeConsultar={permite(perfis, 'web', 'consultarFracionamentos')}
          podeLancar={permite(perfis, 'web', 'lancarFracionamento') && permite(perfis, 'web', 'consultarMateriais')}
          podeEncaminhar={permite(perfis, 'web', 'encaminharFracionamento')} podeConferir={permite(perfis, 'web', 'conferirFracionamento')} />}
        {tela === 'cadastros' && <CadastrosPendentes aoAtualizar={pendencias.atualizar} />}
        {tela === 'usuarios' && <Usuarios usuarioAtual={usuario} aoEditarContaAtual={(conta) => {
          const acessos = conta.acessos.filter(({ canal, ativo }) => canal === 'web' && ativo);
          setUsuario({ ...conta, acessos, perfis: acessos.map(({ codigo }) => codigo) });
        }} />}
        {tela === 'perfis' && <Perfis />}
      </main>
    </div>
  </>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Elemento principal ausente.');
createRoot(root).render(<App />);
