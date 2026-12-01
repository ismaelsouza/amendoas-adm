import type { Pool } from 'mariadb';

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
  await db.query(`INSERT INTO perfis (codigo, canal) VALUES
    ('administrador', 'web'), ('gerente', 'web'), ('estoque', 'web'), ('balcao', 'web'), ('vendedor', 'app')
    ON DUPLICATE KEY UPDATE codigo = VALUES(codigo)`);

  // As versões de perfil único ainda gravam em usuarios.perfil, inclusive durante um rollback.
  await db.query(`CREATE TRIGGER IF NOT EXISTS atualizar_atribuicao_do_piloto AFTER UPDATE ON usuarios
    FOR EACH ROW
    BEGIN
      IF NEW.perfil <> OLD.perfil THEN
        DELETE FROM usuarios_perfis WHERE usuario_id = NEW.id AND perfil_codigo = OLD.perfil;
        INSERT INTO usuarios_perfis (usuario_id, perfil_codigo) VALUES (NEW.id, NEW.perfil);
      END IF;
    END`);
  await db.query(`CREATE TRIGGER IF NOT EXISTS atribuir_perfil_do_piloto AFTER INSERT ON usuarios
    FOR EACH ROW
    INSERT INTO usuarios_perfis (usuario_id, perfil_codigo) VALUES (NEW.id, NEW.perfil)`);

  const conexao = await db.getConnection();
  try {
    await conexao.beginTransaction();
    // Uma edição do perfil legado usa a mesma linha; ela não pode intercalar com o preenchimento.
    await conexao.query('SELECT id FROM usuarios ORDER BY id FOR UPDATE');
    await conexao.query(`INSERT INTO usuarios_perfis (usuario_id, perfil_codigo)
      SELECT id, perfil FROM usuarios ORDER BY id
      ON DUPLICATE KEY UPDATE usuario_id = VALUES(usuario_id)`);
    await conexao.commit();
  } catch (error) {
    await conexao.rollback();
    throw error;
  } finally {
    conexao.release();
  }
}
