import type { Pool } from 'mariadb';

export async function migrarFracionamento(db: Pool): Promise<void> {
  await db.query(`ALTER TABLE lotes_estoque
    ADD COLUMN IF NOT EXISTS lote_origem_id INT UNSIGNED NOT NULL DEFAULT 0,
    ADD UNIQUE INDEX IF NOT EXISTS lote_por_origem (apresentacao_id, validade, codigo, lote_origem_id),
    DROP INDEX IF EXISTS lote_por_apresentacao`);
  await db.query(`CREATE TABLE IF NOT EXISTS fracionamentos (
    numero INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    operacao_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    conteudo_hash CHAR(64) CHARACTER SET ascii NOT NULL,
    apresentacao_id INT UNSIGNED NOT NULL REFERENCES apresentacoes(id),
    peso_unitario DECIMAL(9,3) NOT NULL CHECK (peso_unitario > 0),
    usuario_id INT UNSIGNED NOT NULL REFERENCES usuarios(id),
    responsavel VARCHAR(120) NOT NULL,
    lancado_em CHAR(24) CHARACTER SET ascii NOT NULL,
    encaminhado_por INT UNSIGNED NULL REFERENCES usuarios(id),
    responsavel_encaminhamento VARCHAR(120) NULL,
    encaminhado_em CHAR(24) CHARACTER SET ascii NULL,
    conferido_por INT UNSIGNED NULL REFERENCES usuarios(id),
    responsavel_conferencia VARCHAR(120) NULL,
    conferido_em CHAR(24) CHARACTER SET ascii NULL,
    conferencia_hash CHAR(64) CHARACTER SET ascii NULL,
    entrada_numero INT UNSIGNED NULL REFERENCES entradas_estoque(numero)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.query(`CREATE TABLE IF NOT EXISTS grupos_fracionamento (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    fracionamento_numero INT UNSIGNED NOT NULL REFERENCES fracionamentos(numero),
    origem_lote_id INT UNSIGNED NOT NULL REFERENCES lotes_estoque(id),
    codigo VARCHAR(80) COLLATE utf8mb4_bin NOT NULL,
    validade DATE NOT NULL,
    quantidade INT UNSIGNED NOT NULL CHECK (quantidade > 0),
    peso DECIMAL(9,3) NOT NULL CHECK (peso > 0),
    perda DECIMAL(9,3) NOT NULL DEFAULT 0 CHECK (perda >= 0 AND perda < peso),
    motivo VARCHAR(240) NULL,
    apta INT UNSIGNED NULL CHECK (apta <= quantidade),
    produto_lote_id INT UNSIGNED NULL REFERENCES lotes_estoque(id),
    UNIQUE KEY lote_e_validade (fracionamento_numero, origem_lote_id, validade)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}
