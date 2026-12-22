import type { IncomingMessage, ServerResponse } from 'http';
import { createServerApp } from '../server.ts';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await createServerApp();
  return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
