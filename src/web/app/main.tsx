import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { parse } from 'valibot';
import { loginWebConfigSchema } from '../../contracts/login-web.js';
import { ambienteSchema, sessaoSchema } from '../../contracts/pilot.js';
import type { Ambiente, Usuario } from '../../contracts/pilot.js';
import { perfisEstoque } from '../../contracts/stock.js';
import { CadastrosPendentes, useTotalCadastrosPendentes } from '../pages/cadastros/pendentes.js';
import { Estoque } from '../pages/estoque/index.js';
import { Pedidos } from '../pages/pedidos/index.js';
import { Produtos } from '../pages/produtos/index.js';
import { Usuarios } from '../pages/usuarios/index.js';
import { api, json } from '../shared/api/index.js';
import { Icone } from '../shared/ui/icone.js';
import { nomesDePerfil } from '../shared/ui/perfis.js';
import marcaClara from './marca/fundo-claro.png';
import marcaNegativa from './marca/negativa.png';
import simbolo from './marca/simbolo.png';
import { tokenDoLogin } from './recaptcha.js';
import '@fontsource-variable/domine/wght.css';
import '@fontsource-variable/plus-jakarta-sans/wght.css';
import './style.css';

const titulos = { pedidos: 'Pedidos', estoque: 'Estoque', produtos: 'Produtos', cadastros: 'Cadastros', usuarios: 'Usuários' };
type Tela = keyof typeof titulos;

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

function Login({ ambiente, onLogin }: { ambiente: Ambiente; onLogin: (usuario: Usuario) => void }) {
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
      const resultado = await api('/sessao/web', (value) => parse(sessaoSchema, value), json('POST', {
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
  const [usuario, setUsuario] = useState<Usuario | null | undefined>(undefined);
  const [tela, setTela] = useState<Tela>('pedidos');
  const [erro, setErro] = useState('');
  const [saindo, setSaindo] = useState(false);
  const administrador = usuario?.perfil === 'administrador';
  const pendencias = useTotalCadastrosPendentes(administrador);

  useEffect(() => {
    void api('/ambiente', (value) => parse(ambienteSchema, value)).then((resultado) => {
      if (resultado.success) setAmbiente(resultado.data.ambiente);
    });
    void api('/sessao/web', (value) => parse(sessaoSchema, value)).then((resultado) => {
      setUsuario(resultado.success ? resultado.data : null);
    });
  }, []);

  useEffect(() => {
    const base = `${usuario ? titulos[tela] : 'Administrativo'} | Casa das Amêndoas`;
    document.title = ambiente === 'prd' ? base : `[${ambiente.toUpperCase()}] ${base}`;
  }, [ambiente, tela, usuario]);

  async function sair() {
    setSaindo(true);
    const resultado = await api('/sessao/web', () => null, json('DELETE', {}));
    setSaindo(false);
    if (resultado.success) {
      setUsuario(null);
      setTela('pedidos');
      setErro('');
    } else {
      setErro(resultado.mensagem);
    }
  }

  if (usuario === undefined) return <>
    <FaixaAmbiente ambiente={ambiente} />
    <main className="carregamento"><Identidade clara /><p className="status" role="status">Carregando o administrativo…</p></main>
  </>;
  if (usuario === null) return <Login ambiente={ambiente} onLogin={setUsuario} />;
  const podeOperarEstoque = perfisEstoque.includes(usuario.perfil);

  function abrirTela(destino: Tela) {
    setTela(destino);
    document.getElementById('conteudo')?.focus();
    window.scrollTo(0, 0);
  }

  function itemDeMenu(destino: Tela, total: number | null = null) {
    return <button type="button" aria-current={tela === destino ? 'page' : undefined} onClick={() => abrirTela(destino)}>
      <Icone nome={destino} /><span>{titulos[destino]}{total !== null && total > 0 &&
        <span className="contador-cadastros"> ({total})</span>}</span>
    </button>;
  }

  return <>
    <a href="#conteudo" className="skip-link">Ir para o conteúdo</a>
    <FaixaAmbiente ambiente={ambiente} />
    <div className="workspace">
      <aside className="sidebar">
        <Identidade />
        <nav aria-label="Administrativo" className="nav">
          <span className="nav-label">Operação</span>
          {itemDeMenu('pedidos')}
          {podeOperarEstoque && itemDeMenu('estoque')}
          {administrador && <>
            <span className="nav-label">Administração</span>
            {itemDeMenu('produtos')}
            {itemDeMenu('cadastros', pendencias.total)}
            {itemDeMenu('usuarios')}
          </>}
        </nav>
      </aside>
      <header className="masthead">
        <div className="masthead-title">
          <img src={simbolo} alt="Casa das Amêndoas" className="simbolo-compacto" />
          <span className="masthead-desktop">Painel administrativo</span>
          <span className="masthead-mobile">{titulos[tela]}</span>
        </div>
        <div className="usuario">
          <div><strong>{usuario.nome}</strong><small>{nomesDePerfil[usuario.perfil]}</small></div>
          <button type="button" className="secondary" disabled={saindo} onClick={sair}><Icone nome="sair" /> Sair</button>
        </div>
      </header>
      <main id="conteudo" className="main" tabIndex={-1}>
        {erro && <p role="alert" className="erro">{erro}</p>}
        {tela === 'pedidos' && <Pedidos usuarioId={usuario.id} podeRegistrar={usuario.perfil !== 'estoque'}
          podeExpedir={podeOperarEstoque} podeAutorizar={administrador || usuario.perfil === 'gerente'}
          cadastros={administrador ? { ...pendencias, abrir: () => abrirTela('cadastros') } : null} />}
        {tela === 'estoque' && podeOperarEstoque && <Estoque usuarioId={usuario.id} />}
        {tela === 'produtos' && administrador && <Produtos usuarioId={usuario.id} />}
        {tela === 'cadastros' && administrador && <CadastrosPendentes aoAtualizar={pendencias.atualizar} />}
        {tela === 'usuarios' && administrador && <Usuarios usuarioAtual={usuario} />}
      </main>
    </div>
  </>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Elemento principal ausente.');
createRoot(root).render(<App />);
