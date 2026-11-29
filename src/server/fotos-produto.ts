import { createHash } from 'node:crypto';
import type { Pool, PoolConnection } from 'mariadb';
import sharp from 'sharp';
import { limiteFotoBytes } from '../contracts/catalogo.js';

export type FotoProduto = { versao: string; conteudo: Buffer };
type ValidacaoFoto = { success: true; data: FotoProduto }
  | { success: false; status: 413 | 415 | 422; mensagem: string };

const assinaturaPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const assinaturaJpeg = Buffer.from([255, 216, 255]);
const limitePixels = 16_000_000;

export async function prepararFoto(arquivo: Buffer): Promise<ValidacaoFoto> {
  if (arquivo.length > limiteFotoBytes) {
    return { success: false, status: 413, mensagem: 'A foto deve ter até 5 MB.' };
  }
  const imagemRaster = arquivo.subarray(0, 8).equals(assinaturaPng) || arquivo.subarray(0, 3).equals(assinaturaJpeg)
    || (arquivo.toString('ascii', 0, 4) === 'RIFF' && arquivo.toString('ascii', 8, 12) === 'WEBP');
  if (!imagemRaster) return { success: false, status: 415, mensagem: 'Escolha uma foto JPEG, PNG ou WebP válida.' };

  try {
    const conteudo = await sharp(arquivo, { limitInputPixels: limitePixels, failOn: 'warning' })
      .rotate()
      .resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    return { success: true, data: { versao: createHash('sha256').update(arquivo).digest('hex'), conteudo } };
  } catch {
    return { success: false, status: 422, mensagem: 'Não foi possível ler a foto. Use uma imagem íntegra de até 16 megapixels.' };
  }
}

export async function consultarFoto(db: Pool, produtoId: number): Promise<Buffer | null> {
  const [foto] = await db.query<{ conteudo: Buffer }[]>('SELECT conteudo FROM produtos_fotos WHERE produto_id = ?', [produtoId]);
  return foto?.conteudo ?? null;
}

export async function salvarFoto(db: Pool | PoolConnection, produtoId: number, foto: FotoProduto): Promise<boolean> {
  const resultado = await db.query<{ affectedRows: number }>(`INSERT INTO produtos_fotos (produto_id, versao, conteudo)
    SELECT id, ?, ? FROM produtos WHERE id = ?
    ON DUPLICATE KEY UPDATE versao = VALUES(versao), conteudo = VALUES(conteudo)`,
  [foto.versao, foto.conteudo, produtoId]);
  if (resultado.affectedRows > 0) return true;
  const [produto] = await db.query<{ id: number }[]>('SELECT id FROM produtos WHERE id = ?', [produtoId]);
  return produto !== undefined;
}

export async function removerFoto(db: Pool, produtoId: number): Promise<void> {
  await db.query('DELETE FROM produtos_fotos WHERE produto_id = ?', [produtoId]);
}
