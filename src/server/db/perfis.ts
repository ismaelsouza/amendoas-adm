import type { Pool } from 'mariadb';
import { codigosDosPerfis, perfisIniciais } from '../../contracts/acesso.js';

export async function migrarPerfisDoPiloto(db: Pool): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS perfis (
    codigo VARCHAR(60) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    canal ENUM('app', 'web') NOT NULL
  ) ENGINE=InnoDB`);
  await db.query(`CREATE TABLE IF NOT EXISTS usuarios_perfis (
    usuario_id INT UNSIGNED NOT NULL REFERENCES usuarios(id),
    perfil_codigo VARCHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL REFERENCES perfis(codigo),
    PRIMARY KEY (usuario_id, perfil_codigo)
  ) ENGINE=InnoDB`);
  await db.query(`ALTER TABLE perfis ADD COLUMN IF NOT EXISTS nome VARCHAR(120) CHARACTER SET utf8mb4 NULL,
    ADD COLUMN IF NOT EXISTS permissoes JSON NULL, ADD COLUMN IF NOT EXISTS ativo BOOLEAN NOT NULL DEFAULT TRUE`);
  await db.query('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS ativo BOOLEAN NOT NULL DEFAULT TRUE');
  await db.query('ALTER TABLE usuarios_perfis ADD COLUMN IF NOT EXISTS ativo BOOLEAN NOT NULL DEFAULT TRUE');
  await db.batch(`INSERT INTO perfis (codigo, canal) VALUES (?, ?)
    ON DUPLICATE KEY UPDATE codigo = VALUES(codigo)`,
  codigosDosPerfis.map((codigo) => [codigo, perfisIniciais[codigo].canal]));
  await db.query(`CREATE TABLE IF NOT EXISTS historico_atribuicoes (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    usuario_id INT UNSIGNED NOT NULL REFERENCES usuarios(id),
    autor_id INT UNSIGNED NOT NULL REFERENCES usuarios(id),
    autor VARCHAR(120) NOT NULL,
    quando CHAR(24) CHARACTER SET ascii NOT NULL,
    perfil_codigo VARCHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL REFERENCES perfis(codigo),
    mudanca ENUM('adicionado', 'retirado') NOT NULL,
    KEY por_usuario (usuario_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.query(`CREATE TABLE IF NOT EXISTS historico_situacoes_conta (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    usuario_id INT UNSIGNED NOT NULL REFERENCES usuarios(id), autor_id INT UNSIGNED NOT NULL REFERENCES usuarios(id),
    autor VARCHAR(120) NOT NULL, quando CHAR(24) CHARACTER SET ascii NOT NULL,
    ativo BOOLEAN NOT NULL, perfis JSON NOT NULL, KEY por_usuario (usuario_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.query(`CREATE TABLE IF NOT EXISTS historico_perfis (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    perfil_codigo VARCHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL REFERENCES perfis(codigo),
    autor_id INT UNSIGNED NOT NULL REFERENCES usuarios(id), autor VARCHAR(120) NOT NULL,
    quando CHAR(24) CHARACTER SET ascii NOT NULL,
    tipo VARCHAR(20) CHARACTER SET ascii NOT NULL,
    antes JSON NULL, depois JSON NOT NULL, contas JSON NULL,
    KEY por_perfil (perfil_codigo, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.query('ALTER TABLE historico_perfis ADD COLUMN IF NOT EXISTS contas JSON NULL');

  const conexao = await db.getConnection();
  try {
    const [lock] = await conexao.query<{ obtido: number }[]>(
      "SELECT GET_LOCK(CONCAT(DATABASE(), '.migracao_perfis'), 30) AS obtido",
    );
    if (lock?.obtido !== 1) throw new Error('Não foi possível bloquear a migração dos perfis.');
    try {
      const colunas = await conexao.query<{ nome: string }[]>(`SELECT COLUMN_NAME AS nome
        FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usuarios'
        AND COLUMN_NAME IN ('perfil', 'perfil_legado')`);
      if (!colunas.length) return;
      // Bloqueia escritas da imagem antiga antes de remover a sincronização do piloto.
      if (colunas.some(({ nome }) => nome === 'perfil')) {
        await conexao.query('ALTER TABLE usuarios RENAME COLUMN perfil TO perfil_legado');
      }
      await conexao.query('DROP TRIGGER IF EXISTS atualizar_atribuicao_do_piloto');
      await conexao.query('DROP TRIGGER IF EXISTS atribuir_perfil_do_piloto');
      await conexao.query(`INSERT INTO usuarios_perfis (usuario_id, perfil_codigo)
        SELECT u.id, u.perfil_legado FROM usuarios u
        WHERE NOT EXISTS (SELECT 1 FROM usuarios_perfis up WHERE up.usuario_id = u.id)
        ORDER BY u.id`);
      // A ausência da coluna marca o fim da migração. Reexecutar db:init não refaz atribuições.
      await conexao.query('ALTER TABLE usuarios DROP COLUMN perfil_legado');
    } finally {
      await conexao.query("DO RELEASE_LOCK(CONCAT(DATABASE(), '.migracao_perfis'))");
    }
  } finally {
    conexao.release();
  }
}
