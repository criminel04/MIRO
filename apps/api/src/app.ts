import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { Db } from './db.ts';
import { App } from './core.ts';
import { registerCrud } from './crud.ts';
import { RESOURCES } from './schema.ts';
import { registerAuth, registerAdmin } from './modules/auth.ts';

export interface BuiltApp { app: App; db: Db; server: Server; }
/** Module registration hooks are appended here as modules are added (see registerAll). */
export const moduleRegistrars: ((app: App) => void)[] = [];
export function buildApp(db: Db, opts: { production?: boolean } = {}): App {
  const app = new App(db, opts);
  registerAuth(app); registerAdmin(app);
  const skip = new Set<string>();
  for (const m of moduleRegistrars) m(app);
  for (const s of (app.hooks.skipCrud as unknown as string[] | undefined) ?? []) skip.add(s);
  registerCrud(app, RESOURCES, skip);
  return app;
}
export function serve(app: App, port = 0): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => { void app.handle(req, res); });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, port: (server.address() as any).port })));
}
