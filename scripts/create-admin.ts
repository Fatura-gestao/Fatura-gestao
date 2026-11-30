/**
 * Cria o PRIMEIRO administrador do painel. Antes: crie o login em Supabase → Authentication → Users → Add user
 * (e-mail + senha, "Auto Confirm User"). Depois:   npm run admin:create -- seu@email.com
 * Rode no seu computador com DATABASE_URL no .env. Só o dono do banco pode executar (o painel não consegue).
 */
import { getPool } from "../lib/database/pool";

const email = process.argv[2];
if (!email || !email.includes("@")) { console.error("Uso: npm run admin:create -- seu@email.com"); process.exit(1); }
const pool = getPool();
try {
  await pool.query("select bootstrap_admin($1)", [email]);
  console.log(`✓ ${email.toLowerCase()} agora é administrador do painel.`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally { await pool.end(); }
