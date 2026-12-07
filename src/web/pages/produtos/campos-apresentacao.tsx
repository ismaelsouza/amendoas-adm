import { maxLength, pipe, regex, safeParse, string, transform, trim } from 'valibot';
import type { NovoProduto } from '../../../contracts/catalogo.js';
import { tiposMaterial } from '../../../contracts/materiais.js';

export const rotulosUnidade = { kg: 'Quilograma (kg)', pacote: 'Pacote', caixa: 'Caixa', unidade: 'Unidade' };
export const valorEmReais = new Intl.NumberFormat('pt-BR', {
  useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const precoEmCentavos = pipe(string(), trim(), maxLength(10), regex(/^\d{1,7}(?:[,.]\d{1,2})?$/),
  transform((valor) => {
    const [reais, centavos = ''] = valor.split(/[,.]/);
    return Number(reais) * 100 + Number(centavos.padEnd(2, '0'));
  }));

export function lerPreco(campo: FormDataEntryValue | null): number | null {
  const preco = safeParse(precoEmCentavos, campo);
  return preco.success ? preco.output : null;
}

export function lerMinimo(campo: FormDataEntryValue | null): string {
  const valor = typeof campo === 'string' ? campo.trim().replace(',', '.') : '';
  return valor.replace(/^0+(?=\d)/, '') || '0';
}

export function lerApresentacao(campos: FormData) {
  const estoqueMinimo = lerMinimo(campos.get('estoqueMinimo'));
  return {
    nome: campos.get('nomeApresentacao'),
    unidade: campos.get('unidade'),
    precoPadraoCentavos: lerPreco(campos.get('preco')),
    ...(estoqueMinimo !== '0' && { estoqueMinimo }),
    ...(campos.get('tipoMaterial') && { tipoMaterial: campos.get('tipoMaterial') }),
    ...(campos.get('usoInterno') && { usoInterno: true }),
  };
}

export function CampoTipoMaterial({ name, tipo }: { name: string; tipo?: keyof typeof tiposMaterial | undefined }) {
  return <label>Tipo de material
    <select name={name} defaultValue={tipo ?? ''}>
      <option value="" disabled={Boolean(tipo)}>Não é material de produção</option>
      {Object.entries(tiposMaterial).map(([valor, rotulo]) => <option key={valor} value={valor}>{rotulo}</option>)}
    </select>
  </label>;
}

export function CampoMinimo({ name, minimo, fracionado = true }: {
  name: string; minimo?: string | undefined; fracionado?: boolean;
}) {
  return <label>Estoque mínimo
    <input name={name} inputMode={fracionado ? 'decimal' : 'numeric'} maxLength={16} placeholder="0"
      defaultValue={minimo?.replace('.', ',')} />
  </label>;
}

export function CamposApresentacao({ legenda, apresentacao, desabilitado }: {
  legenda: string; apresentacao?: NovoProduto['apresentacao'] | undefined; desabilitado: boolean;
}) {
  return <fieldset className="produto-apresentacao" disabled={desabilitado}>
    <legend>{legenda}</legend>
    <label>Nome da apresentação
      <input name="nomeApresentacao" maxLength={120} required defaultValue={apresentacao?.nome} />
    </label>
    <div className="produto-valores">
      <label>Unidade
        <select name="unidade" required defaultValue={apresentacao?.unidade ?? ''}>
          <option value="">Selecione</option>
          {Object.entries(rotulosUnidade).map(([unidade, rotulo]) =>
            <option key={unidade} value={unidade}>{rotulo}</option>,
          )}
        </select>
      </label>
      <label>Preço padrão (R$)
        <input name="preco" inputMode="decimal" maxLength={10} placeholder="0,00" required
          defaultValue={apresentacao ? valorEmReais.format(apresentacao.precoPadraoCentavos / 100) : ''} />
      </label>
    </div>
    <CampoMinimo name="estoqueMinimo" minimo={apresentacao?.estoqueMinimo} />
    <CampoTipoMaterial name="tipoMaterial" tipo={apresentacao?.tipoMaterial} />
    <label className="produto-uso-interno"><input name="usoInterno" type="checkbox" defaultChecked={apresentacao?.usoInterno} />
      Somente uso interno (fora do catálogo de vendas)
    </label>
  </fieldset>;
}
