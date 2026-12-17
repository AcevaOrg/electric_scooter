// Bundles multiScooterCheck.ts for Node. The printouts import the Urdu font with Vite's "?url";
// in Node that becomes a plain file name.
import { build } from 'esbuild';

await build({
  entryPoints: ['scripts/bench/multiScooterCheck.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: 'node_modules/.cache/bench/multiScooterCheck.mjs',
  logLevel: 'warning',
  // Some packages (qrcode, through the printouts) require Node modules at run time.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  alias: { '@': './src' },
  plugins: [
    {
      name: 'url-imports',
      setup(b) {
        b.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: 'url-stub' }));
        b.onLoad({ filter: /.*/, namespace: 'url-stub' }, (args) => ({ contents: `export default ${JSON.stringify(args.path.split('/').pop().replace('?url', ''))};`, loader: 'js' }));
      },
    },
  ],
});
