/** Usage: node apps/api/src/seed-cli.ts [--platform-admin you@example.com] [--demo you@example.com]
 *  Creates a platform-admin flag on an existing user and/or builds the fictional demo workspace for a user. Passwords come from SITEBID_SEED_PASSWORD (never printed). */
import { join } from 'node:path';
import { Db } from './db.ts';
import { buildApp } from './app.ts';
import './modules/index.ts';
import { createUser } from './modules/auth.ts';
import { DEMO_NAME, seedDemo } from './modules/demo.ts';
import { createTenant, addMembership } from './modules/auth.ts';

const dataDir = process.env.SITEBID_DATA_DIR ?? join(process.cwd(), 'data'); process.env.SITEBID_DATA_DIR = dataDir;
const db = new Db(process.env.SITEBID_DB ?? join(dataDir, 'sitebid.db')); db.migrate(); const app = buildApp(db);
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const pw = process.env.SITEBID_SEED_PASSWORD;
const ensureUser = (email: string) => { const u = db.get('SELECT id FROM users WHERE email = ?', [email.toLowerCase()]); if (u) return u.id as string; if (!pw) { console.error('User does not exist: set SITEBID_SEED_PASSWORD (min policy applies) to create it.'); process.exit(2); } return createUser(app, email, email.split('@')[0]!, pw); };
const pa = arg('--platform-admin'); if (pa) { const id = ensureUser(pa); db.run('UPDATE users SET is_platform_admin = 1 WHERE id = ?', [id]); console.log(`platform admin enabled for ${pa}`); }
const demo = arg('--demo'); if (demo) { const id = ensureUser(demo); const t = createTenant(app, { name: DEMO_NAME, isDemo: true, plan: 'professional', trialDays: 365 }); addMembership(app, t.tenantId, id, db.get(`SELECT id FROM roles WHERE tenant_id = ? AND key = 'owner'`, [t.tenantId])!.id); console.log('demo workspace:', JSON.stringify(await seedDemo(app, t.tenantId, id))); }
if (!pa && !demo) console.log('nothing to do; pass --platform-admin EMAIL and/or --demo EMAIL');
db.close();
