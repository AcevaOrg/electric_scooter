// Bundles syncCheck.ts for Node with the Supabase client swapped for the in-memory stand-in, and
// the cloud settings filled in so the code runs as it does in cloud mode (nothing goes online).
import { build } from 'esbuild';
import path from 'node:path';

const fake = path.resolve('scripts/bench/fakeSupabase.ts');

await build({
  entryPoints: ['scripts/bench/syncCheck.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: 'node_modules/.cache/bench/syncCheck.mjs',
  logLevel: 'warning',
  // Some packages (qrcode, through the printouts) require Node modules at run time.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  alias: { '@': './src' },
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://synccheck.supabase.co'),
    'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('test'),
  },
  plugins: [
    {
      name: 'fake-supabase',
      setup(b) {
        b.onResolve({ filter: /lib[\\/]supabase(\.ts)?$/ }, () => ({ path: fake }));
      },
    },
    {
      // Vite's "?url" imports (the printout font) become a plain file name in Node.
      name: 'url-imports',
      setup(b) {
        b.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: 'url-stub' }));
        b.onLoad({ filter: /.*/, namespace: 'url-stub' }, (args) => ({ contents: `export default ${JSON.stringify(args.path.split('/').pop().replace('?url', ''))};`, loader: 'js' }));
      },
    },
  ],
});
