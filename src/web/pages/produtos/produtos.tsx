import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { nullable, parse, safeParse, strictObject, transform, union, pipe } from 'valibot';
import {
  catalogoProdutosSchema, limiteBuscaProdutos, novoProdutoSchema, produtoCadastradoSchema, versaoFotoSchema,
} from '../../../contracts/catalogo.js';
import type { CatalogoProdutos, ConsultaProdutos } from '../../../contracts/catalogo.js';
import { api, json } from '../../shared/api/index.js';
import { CamposApresentacao, lerApresentacao, rotulosUnidade } from './campos-apresentacao.js';
import { EditarProduto } from './editar-produto.js';
import { Miniatura, motivoFotoInvalida, SeletorFoto, uploadFoto, urlFoto } from './foto.js';
import './produtos.css';

const dinheiro = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const envioPendenteSchema = union([
  strictObject({ produto: novoProdutoSchema, fotoHash: nullable(versaoFotoSchema) }),
  pipe(novoProdutoSchema, transform((produto) => ({ produto, fotoHash: null }))),
]);

function recuperarCadastro(chave: string) {
  try {
    const salvo = sessionStorage.getItem(chave);
    return salvo ? parse(envioPendenteSchema, JSON.parse(salvo)) : null;
  } catch {
    return null;
  }
}

function FormularioProduto({ chave, aoSalvar, aoCancelar }: {
  chave: string; aoSalvar: (nome: string) => void; aoCancelar: () => void;
}) {
  const [pendente, setPendente] = useState(() => recuperarCadastro(chave));
  const [foto, setFoto] = useState<File | null>(null);
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const erroFoto = foto ? motivoFotoInvalida(foto) : '';
  const nomeProduto = useRef<HTMLInputElement>(null);
  useEffect(() => nomeProduto.current?.focus(), []);

  function limparEnvio() {
    setPendente(null);
    try {
      sessionStorage.removeItem(chave);
    } catch {
      // O navegador pode bloquear o armazenamento da aba.
    }
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (salvando || erroFoto) return;
    const campos = new FormData(event.currentTarget);
    const dados = safeParse(novoProdutoSchema, pendente?.produto ?? {
      cadastroId: crypto.randomUUID(),
      nome: campos.get('nomeProduto'),
      apresentacao: lerApresentacao(campos),
    });
    if (!dados.success) {
      setErro('Confira os nomes, a unidade e o preço em reais. Use até duas casas decimais.');
      return;
    }
    setSalvando(true);
    setErro('');
    let fotoHash: string | null = null;
    try {
      if (foto) {
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await foto.arrayBuffer()));
        fotoHash = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      }
    } catch {
      setErro('Não foi possível ler o arquivo de foto. Selecione-o novamente.');
      setSalvando(false);
      return;
    }
    if (pendente && fotoHash !== pendente.fotoHash) {
      setErro('Para confirmar o envio, selecione o mesmo arquivo de foto usado no cadastro.');
      setSalvando(false);
      return;
    }
    const envio = { produto: dados.output, fotoHash };
    setPendente(envio);
    try {
      sessionStorage.setItem(chave, JSON.stringify(envio));
    } catch {
      // A mesma aba ainda consegue reenviar o cadastro com o mesmo identificador.
    }
    const resultado = await api('/produtos', (valor) => parse(produtoCadastradoSchema, valor),
      foto ? uploadFoto('POST', foto, dados.output) : json('POST', dados.output));
    setSalvando(false);
    if (resultado.success) {
      limparEnvio();
      aoSalvar(dados.output.nome);
    } else {
      if ([400, 409, 413, 415, 422].includes(resultado.status)) limparEnvio();
      setErro(resultado.mensagem);
    }
  }

  return <form className="panel form-panel" onSubmit={salvar} aria-labelledby="novo-produto-titulo">
    <h2 id="novo-produto-titulo">Novo produto</h2>
    <fieldset disabled={pendente !== null || salvando}>
      <label>Nome do produto
        <input ref={nomeProduto} name="nomeProduto" maxLength={120} required defaultValue={pendente?.produto.nome} />
      </label>
    </fieldset>
    <CamposApresentacao legenda="Apresentação inicial" apresentacao={pendente?.produto.apresentacao}
      desabilitado={pendente !== null || salvando} />
    <fieldset className="produto-apresentacao">
      <legend>Foto opcional</legend>
      <SeletorFoto foto={foto} desabilitado={salvando || (pendente !== null && pendente.fotoHash === null)}
        aoEscolher={(arquivo) => {
          setErro('');
          setFoto(arquivo);
        }} />
    </fieldset>
    {(erro || erroFoto) && <p className="erro" role="alert">{erro || erroFoto}</p>}
    {pendente && !salvando && <p className="status">
      {pendente.fotoHash && !foto ? 'Envio sem confirmação. Selecione a mesma foto para confirmar o envio.'
        : 'Envio sem confirmação. Tente confirmar novamente ou volte à grade para conferir se o produto já aparece.'}
    </p>}
    <div className="actions">
      <button type="submit" disabled={salvando || Boolean(erroFoto) || (Boolean(pendente?.fotoHash) && !foto)}>
        {salvando ? 'Salvando…' : pendente ? 'Confirmar envio' : 'Salvar produto'}
      </button>
      <button type="button" className="secondary" disabled={salvando} onClick={() => {
        limparEnvio();
        aoCancelar();
      }}>{pendente ? 'Voltar à grade' : 'Cancelar'}</button>
    </div>
  </form>;
}

export function Produtos({ usuarioId }: { usuarioId: number }) {
  const chave = `amendoas:novo-produto:${usuarioId}`;
  const [catalogo, setCatalogo] = useState<CatalogoProdutos | null>(null);
  const [consulta, setConsulta] = useState<ConsultaProdutos>({ busca: '', pagina: 1 });
  const [termo, setTermo] = useState('');
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const [mensagem, setMensagem] = useState('');
  const [mostraFormulario, setMostraFormulario] = useState(() => recuperarCadastro(chave) !== null);
  const [edicaoId, setEdicaoId] = useState<number | null>(null);
  const requisicao = useRef<AbortController | null>(null);
  const botaoNovo = useRef<HTMLButtonElement>(null);
  const titulo = useRef<HTMLHeadingElement>(null);
  const campoBusca = useRef<HTMLInputElement>(null);
  const emEdicao = catalogo?.produtos.find((produto) => produto.id === edicaoId);
  const editando = mostraFormulario || emEdicao !== undefined;
  const paginacaoBloqueada = carregando || Boolean(erro) || editando;

  const carregar = useCallback(async (consultaSolicitada: ConsultaProdutos) => {
    requisicao.current?.abort();
    const controller = new AbortController();
    requisicao.current = controller;
    setConsulta(consultaSolicitada);
    setCarregando(true);
    setErro('');
    const params = new URLSearchParams({ busca: consultaSolicitada.busca, pagina: String(consultaSolicitada.pagina) });
    const resultado = await api(`/produtos?${params}`, (valor) => parse(catalogoProdutosSchema, valor), { signal: controller.signal });
    if (controller.signal.aborted) return;
    if (resultado.success) {
      setCatalogo(resultado.data);
      setConsulta({ busca: consultaSolicitada.busca, pagina: resultado.data.pagina });
    } else {
      setErro(resultado.mensagem);
    }
    setCarregando(false);
  }, []);
  useEffect(() => {
    void carregar({ busca: '', pagina: 1 });
    return () => requisicao.current?.abort();
  }, [carregar]);

  function pesquisar(busca: string) {
    setTermo(busca);
    setCatalogo(null);
    setMensagem('');
    void carregar({ busca: busca.trim(), pagina: 1 });
  }

  function trocarPagina(pagina: number) {
    if (paginacaoBloqueada || !catalogo || pagina < 1 || pagina > catalogo.totalPaginas) return;
    void carregar({ busca: consulta.busca, pagina });
  }

  function fecharFormulario() {
    setMostraFormulario(false);
    botaoNovo.current?.focus();
  }

  function fecharEdicao() {
    setEdicaoId(null);
    void carregar(consulta);
    titulo.current?.focus();
  }

  return <>
    <header className="page-header">
      <div><h1 ref={titulo} tabIndex={-1}>Produtos</h1><p>Cadastre produtos, fotos e preços padrão por apresentação.</p></div>
      <button ref={botaoNovo} type="button" aria-expanded={mostraFormulario} disabled={emEdicao !== undefined} onClick={() => {
        setMensagem('');
        setMostraFormulario(true);
      }}>Novo produto</button>
    </header>
    {mostraFormulario && <FormularioProduto chave={chave} aoCancelar={() => {
      fecharFormulario();
      void carregar(consulta);
    }} aoSalvar={(nome) => {
      fecharFormulario();
      setMensagem(`Produto ${nome} cadastrado.`);
      void carregar(consulta);
    }} />}
    {emEdicao && <EditarProduto key={emEdicao.id} produto={emEdicao} aoFechar={fecharEdicao}
      aoSalvar={(nome) => {
        fecharEdicao();
        setMensagem(`Produto ${nome} atualizado.`);
      }}
      aoAtualizarFoto={(fotoVersao) => setCatalogo((atual) => atual && {
        ...atual,
        produtos: atual.produtos.map((produto) => produto.id === emEdicao.id ? { ...produto, fotoVersao } : produto),
      })} />}
    <div role="status">{mensagem && <p className="confirmed">{mensagem}</p>}</div>
    <form className="panel produto-busca" role="search" aria-label="Catálogo de produtos"
      onSubmit={(evento) => { evento.preventDefault(); pesquisar(termo); }}>
      <fieldset disabled={editando}>
        <label>Nome do produto ou da apresentação
          <input ref={campoBusca} type="search" value={termo} maxLength={limiteBuscaProdutos}
            placeholder="Ex.: castanha ou pacote 250 g" onChange={(evento) => {
              const texto = evento.target.value;
              if (!texto && consulta.busca) pesquisar('');
              else setTermo(texto);
            }} />
        </label>
        <div className="actions">
          <button type="submit">Buscar</button>
          <button type="button" className="secondary" disabled={!termo && !consulta.busca} onClick={() => {
            pesquisar('');
            campoBusca.current?.focus();
          }}>Limpar busca</button>
        </div>
      </fieldset>
    </form>
    {erro ? <>
      <p className="erro" role="alert">{erro}</p>
      <button type="button" className="secondary" onClick={() => void carregar(consulta)}>Tentar novamente</button>
    </> : carregando || catalogo === null ? <p className="status" role="status">Carregando produtos…</p>
      : catalogo.total === 0 ? <div className="panel produtos-vazio" role="status">
        {consulta.busca ? <>
          <h2>Nenhum produto encontrado</h2><p>Tente outro nome ou limpe a busca.</p>
        </> : <>
          <h2>Nenhum produto cadastrado</h2><p>Cadastre um produto para adicioná-lo ao catálogo.</p>
        </>}
      </div> : <ul className="produtos-grade" aria-label="Catálogo de produtos">
        {catalogo.produtos.map((produto) => {
          const nome = produto.nome.trim() || `Produto #${produto.id}`;
          const foto = urlFoto(produto.id, produto.fotoVersao);
          return <li key={produto.id}>
            <details className="produto-ficha">
              <summary>
                <Miniatura key={foto} url={foto} descricao={`Foto de ${nome}`} mini />
                <div className="produto-resumo">
                  <strong>{nome}</strong>
                  <span>{produto.apresentacoes.map((item) => {
                    const apresentacao = item.nome.trim();
                    return !apresentacao || apresentacao === nome ? rotulosUnidade[item.unidade] : apresentacao;
                  }).join(' · ')}</span>
                </div>
              </summary>
              <dl aria-label={`Apresentações de ${nome}`}>
                {produto.apresentacoes.map((item) => <div key={item.id}>
                  <dt>{item.nome.trim() || `Apresentação #${item.id}`}</dt>
                  <dd>{rotulosUnidade[item.unidade]} · {dinheiro.format(item.precoPadraoCentavos / 100)}</dd>
                </div>)}
              </dl>
              <div className="produto-ficha-acoes">
                <button type="button" className="secondary" disabled={editando}
                  onClick={() => { setMensagem(''); setEdicaoId(produto.id); }}>Editar produto</button>
              </div>
            </details>
          </li>;
        })}
      </ul>}
    {catalogo && catalogo.total > 0 && <nav className="produtos-paginacao" aria-label="Páginas do catálogo">
      <p role="status">
        <strong>{catalogo.total} {catalogo.total === 1 ? 'produto' : 'produtos'}</strong>
        {' · '}Página {catalogo.pagina} de {catalogo.totalPaginas}
      </p>
      <div className="actions">
        <button type="button" className="secondary"
          aria-disabled={paginacaoBloqueada || catalogo.pagina <= 1}
          onClick={() => trocarPagina(catalogo.pagina - 1)}>Anterior</button>
        <button type="button" className="secondary"
          aria-disabled={paginacaoBloqueada || catalogo.pagina >= catalogo.totalPaginas}
          onClick={() => trocarPagina(catalogo.pagina + 1)}>Próxima</button>
      </div>
    </nav>}
  </>;
}
