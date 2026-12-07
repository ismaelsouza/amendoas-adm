import { useEffect, useRef, useState } from 'react';
import { literal, object, optional, pipe, safeParse, string, trim, union } from 'valibot';
import { cep, uf } from '../../../contracts/field-customers.js';
import { enderecoEntregaSchema, formatarDestino } from '../../../contracts/rotas.js';
import type { EditarRota, RotasPedido } from '../../../contracts/rotas.js';

type Cadastro = RotasPedido['enderecoSupermercado'];
type Rota = RotasPedido['rotas'][number];
const camposCep = ['logradouro', 'bairro', 'municipio', 'uf', 'complemento'] as const;
const campos = {
  cep: 'CEP', logradouro: 'Logradouro', numero: 'Número', complemento: 'Complemento',
  bairro: 'Bairro', municipio: 'Cidade', uf: 'Estado', referencia: 'Ponto de referência',
};
const vazio = { cep: '', logradouro: '', numero: '', complemento: '', bairro: '', municipio: '', uf: '', referencia: '' };
const retornoCep = union([
  object({ erro: union([literal(true), literal('true')]) }),
  object({ logradouro: optional(pipe(string(), trim()), ''), bairro: optional(pipe(string(), trim()), ''),
    localidade: pipe(string(), trim()), uf, complemento: optional(pipe(string(), trim()), '') }),
]);

function dadosAlternativos(valores: typeof vazio) {
  return { ...valores, origem: 'alternativo', complemento: valores.complemento.trim() || null,
    referencia: valores.referencia.trim() || null };
}

export function lerDestino(camposForm: FormData, cadastro: Cadastro, registrada?: Rota): EditarRota['destino'] | null {
  const modo = camposForm.get('modo-destino');
  if (modo === 'manter') return registrada?.destino ?? null;
  const dados = modo === 'supermercado' ? { ...cadastro, origem: 'supermercado', referencia: null }
    : dadosAlternativos({
      cep: String(camposForm.get('cep') ?? ''), logradouro: String(camposForm.get('logradouro') ?? ''),
      numero: String(camposForm.get('numero') ?? ''), bairro: String(camposForm.get('bairro') ?? ''),
      municipio: String(camposForm.get('municipio') ?? ''), uf: String(camposForm.get('uf') ?? ''),
      complemento: String(camposForm.get('complemento') ?? ''), referencia: String(camposForm.get('referencia') ?? ''),
    });
  const resultado = safeParse(enderecoEntregaSchema, dados);
  return resultado.success ? resultado.output : null;
}

export function EnderecoDaRota({ cadastro, registrada }: { cadastro: Cadastro; registrada?: Rota | undefined }) {
  const [modo, setModo] = useState(registrada ? 'manter' : 'supermercado');
  const anterior = registrada?.enderecoEntrega;
  const [valores, setValores] = useState(() => anterior?.origem === 'alternativo'
    ? { ...anterior, complemento: anterior.complemento ?? '', referencia: anterior.referencia ?? '' } : vazio);
  const [estadoCep, setEstadoCep] = useState('');
  const pedidoCep = useRef<AbortController | null>(null);
  useEffect(() => () => {
    pedidoCep.current?.abort();
    pedidoCep.current = null;
  }, []);

  function selecionar(proximo: string) {
    pedidoCep.current?.abort();
    pedidoCep.current = null;
    setEstadoCep('');
    setModo(proximo);
  }

  async function buscarCep(valor: string) {
    pedidoCep.current?.abort();
    pedidoCep.current = null;
    const limpo = safeParse(cep, valor);
    if (!limpo.success) {
      setEstadoCep(valor ? 'Informe um CEP válido com 8 dígitos.' : '');
      return;
    }
    const controle = new AbortController();
    pedidoCep.current = controle;
    setEstadoCep('Consultando CEP…');
    const limite = setTimeout(() => controle.abort(), 6000);
    try {
      const resposta = await fetch(`https://viacep.com.br/ws/${limpo.output}/json/`,
        { signal: controle.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!resposta.ok) throw new Error('Falha na consulta do CEP.');
      const r = safeParse(retornoCep, await resposta.json());
      if (pedidoCep.current !== controle || controle.signal.aborted) return;
      if (!r.success) throw new Error('Resposta de CEP inválida.');
      if ('erro' in r.output) {
        setEstadoCep('CEP não encontrado. Confira o código ou preencha o endereço manualmente.');
        return;
      }
      const { logradouro, bairro, localidade: municipio, uf, complemento } = r.output;
      const retornados = { logradouro, bairro, municipio, uf, complemento };
      setValores((atual) => {
        const proximo = { ...atual };
        for (const chave of camposCep) {
          if (atual[chave] === valores[chave] && (chave !== 'complemento' || !atual.complemento)) proximo[chave] = retornados[chave];
        }
        return proximo;
      });
      setEstadoCep('Confira os dados do CEP e complete o que faltar.');
    } catch {
      if (pedidoCep.current === controle) setEstadoCep('A consulta de CEP está indisponível. Preencha o endereço manualmente.');
    } finally { clearTimeout(limite); }
  }

  const completo = safeParse(enderecoEntregaSchema, modo === 'alternativo' ? dadosAlternativos(valores)
    : { ...cadastro, origem: 'supermercado', referencia: null });
  const faltantes = (['cep', 'logradouro', 'numero', 'bairro', 'municipio', 'uf'] as const)
    .filter((chave) => !cadastro?.[chave]).map((chave) => campos[chave]);
  const destino = modo === 'manter' ? anterior : completo.success ? completo.output : null;
  const previa = destino ? formatarDestino(destino) : modo === 'manter' ? registrada?.destino : null;

  return <div className="endereco-rota">
    <fieldset className="endereco-opcoes">
      <legend>Endereço de entrega</legend>
      {registrada && <label><input type="radio" name="modo-destino" value="manter" checked={modo === 'manter'}
        onChange={() => selecionar('manter')} /> Manter o endereço registrado nesta rota</label>}
      <label><input type="radio" name="modo-destino" value="supermercado" checked={modo === 'supermercado'}
        onChange={() => selecionar('supermercado')} /> Entregar no endereço do supermercado</label>
      <label><input type="radio" name="modo-destino" value="alternativo" checked={modo === 'alternativo'}
        onChange={() => selecionar('alternativo')} /> Entregar em outro endereço</label>
    </fieldset>
    {modo === 'supermercado' && !completo.success && <>
      {cadastro && <p>{[cadastro.logradouro, cadastro.numero, cadastro.complemento, cadastro.bairro, cadastro.municipio, cadastro.uf, cadastro.cep]
        .filter(Boolean).join(' · ')}</p>}
      <p role="status">{faltantes.length ? `Faltam no cadastro: ${faltantes.join(', ')}.` : 'Confira os dados do cadastro.'}
        {' '}Complete o cadastro ou informe outro endereço.</p>
    </>}
    {modo === 'alternativo' && <>
      <div className="endereco-campos">
        {(Object.keys(campos) as (keyof typeof campos)[]).map((chave) => <label key={chave}>{campos[chave]}
          {chave === 'uf' ? <select name={chave} required value={valores.uf}
            onChange={(evento) => setValores({ ...valores, uf: evento.currentTarget.value })}>
            <option value="">Selecione</option>
            {uf.options.map((sigla) => <option key={sigla}>{sigla}</option>)}
          </select> : <input name={chave} value={valores[chave]} required={chave !== 'complemento' && chave !== 'referencia'}
            maxLength={chave === 'cep' ? 9 : chave === 'numero' ? 20 : 120} inputMode={chave === 'cep' ? 'numeric' : undefined}
            onChange={(evento) => {
              const valor = evento.currentTarget.value;
              setValores({ ...valores, [chave]: valor });
              if (chave === 'cep') void buscarCep(valor);
            }} />}
        </label>)}
      </div>
      {estadoCep && <p role="status">{estadoCep}</p>}
    </>}
    {previa && <div className="endereco-previa"><strong>Destino para conferência</strong><p>{previa}</p>
      {destino?.referencia && <p>Referência: {destino.referencia}</p>}</div>}
  </div>;
}
