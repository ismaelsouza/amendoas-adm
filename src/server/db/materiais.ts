import type { Pool } from 'mariadb';

export async function migrarMateriais(db: Pool): Promise<void> {
  await db.query(`ALTER TABLE apresentacoes
    ADD COLUMN IF NOT EXISTS tipo_material ENUM('materia_prima','embalagem','rotulo','adesivo') NULL,
    ADD COLUMN IF NOT EXISTS uso_interno BOOLEAN NOT NULL DEFAULT FALSE`);
  const tabelas = await db.query<{ tabela: 'apresentacoes' | 'entradas_estoque' }[]>(`
    SELECT TABLE_NAME AS tabela FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('apresentacoes','entradas_estoque')
      AND COLUMN_NAME = 'unidade' AND COLUMN_TYPE NOT LIKE '%''unidade''%'`);
  for (const { tabela } of tabelas) {
    await db.query(`ALTER TABLE \`${tabela}\` MODIFY unidade ENUM('pacote','caixa','kg','unidade') NOT NULL`);
  }
  await db.query(`CREATE TABLE IF NOT EXISTS saldos_materiais_producao (
    lote_id INT UNSIGNED PRIMARY KEY REFERENCES lotes_estoque(id),
    saldo DECIMAL(15,3) NOT NULL CHECK (saldo >= 0)
  ) ENGINE=InnoDB`);
  await db.query(`CREATE TABLE IF NOT EXISTS contagens_materiais (
    numero INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    operacao_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    material_id INT UNSIGNED NOT NULL REFERENCES apresentacoes(id),
    local ENUM('deposito','producao') NOT NULL,
    usuario_id INT UNSIGNED NOT NULL REFERENCES usuarios(id),
    responsavel VARCHAR(120) NOT NULL,
    quando CHAR(24) CHARACTER SET ascii NOT NULL,
    conteudo_hash CHAR(64) CHARACTER SET ascii NOT NULL,
    UNIQUE KEY contagem_por_local (material_id, local)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.query(`CREATE TABLE IF NOT EXISTS lotes_contagem_material (
    contagem_numero INT UNSIGNED NOT NULL REFERENCES contagens_materiais(numero),
    lote_id INT UNSIGNED NOT NULL REFERENCES lotes_estoque(id),
    quantidade DECIMAL(9,3) NOT NULL CHECK (quantidade > 0),
    PRIMARY KEY (contagem_numero, lote_id)
  ) ENGINE=InnoDB`);
  await db.query(`CREATE TABLE IF NOT EXISTS solicitacoes_materiais (
    numero INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    operacao_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    usuario_id INT UNSIGNED NOT NULL REFERENCES usuarios(id),
    responsavel VARCHAR(120) NOT NULL,
    quando CHAR(24) CHARACTER SET ascii NOT NULL,
    conteudo_hash CHAR(64) CHARACTER SET ascii NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.query(`CREATE TABLE IF NOT EXISTS itens_solicitacao_material (
    solicitacao_numero INT UNSIGNED NOT NULL REFERENCES solicitacoes_materiais(numero),
    material_id INT UNSIGNED NOT NULL REFERENCES apresentacoes(id),
    pedida DECIMAL(9,3) NOT NULL CHECK (pedida > 0),
    entregue DECIMAL(9,3) NOT NULL DEFAULT 0 CHECK (entregue >= 0 AND entregue <= pedida),
    PRIMARY KEY (solicitacao_numero, material_id)
  ) ENGINE=InnoDB`);
  await db.query(`CREATE TABLE IF NOT EXISTS entregas_materiais (
    numero INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    solicitacao_numero INT UNSIGNED NOT NULL REFERENCES solicitacoes_materiais(numero),
    operacao_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    usuario_id INT UNSIGNED NOT NULL REFERENCES usuarios(id),
    responsavel VARCHAR(120) NOT NULL,
    quando CHAR(24) CHARACTER SET ascii NOT NULL,
    conteudo_hash CHAR(64) CHARACTER SET ascii NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.query(`CREATE TABLE IF NOT EXISTS lotes_entrega_material (
    entrega_numero INT UNSIGNED NOT NULL REFERENCES entregas_materiais(numero),
    lote_id INT UNSIGNED NOT NULL REFERENCES lotes_estoque(id),
    quantidade DECIMAL(9,3) NOT NULL CHECK (quantidade > 0),
    PRIMARY KEY (entrega_numero, lote_id)
  ) ENGINE=InnoDB`);
}
