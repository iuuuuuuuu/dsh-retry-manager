import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.env.DSH_DIST) throw new Error('DSH_DIST must point to the real DSH package.json or lib/bin.js. No stub fallback.');
export const requireDsh = createRequire(resolve(process.env.DSH_DIST));
export const load = name => import(pathToFileURL(requireDsh.resolve('@deepseek-ai/' + name)).href);
const { Context } = await load('cordis');
export const llm = await load('dsh-llm');

export function createTestHost() {
  const ctx = new Context();
  const fibers = [];
  async function mount(plugin, config) {
    const fiber = typeof ctx.use === 'function' ? ctx.use(plugin, config) : ctx.plugin(plugin, config);
    fibers.push(fiber);
    // Alpha 2 resolves a function plugin to undefined. Keep the thenable out of the async return value.
    await fiber;
    return { dispose: () => fiber.dispose() };
  }
  async function start() {
    // Without a persistence backend the production data service keeps test logs in memory.
    await mount((await load('dsh-session-store')).default);
    await mount((await load('dsh-session-data-persisted')).default);
    await mount((await load('dsh-session-projection')).default);
    await mount((await load('dsh-agent')).default);
    await mount(llm.default);
    await mount((await load('dsh-system-prompt')).default, {});
    await mount((await load('dsh-tools')).default);
    await mount(await load('dsh-tool-registry-native'));
    await mount((await load('dsh-agent-loop')).default, {});
  }
  return { ctx, fibers, mount, start };
}
