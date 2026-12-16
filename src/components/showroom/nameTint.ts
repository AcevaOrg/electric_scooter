/** Soft colours for avatars and category tags, picked from the text so a name keeps its colour. Not status colours. */
const NAME_TINTS = [
  'bg-primary/10 text-primary',
  'bg-violet-500/10 text-violet-600 dark:text-violet-300',
  'bg-cyan-500/10 text-cyan-700 dark:text-cyan-300',
  'bg-fuchsia-500/10 text-fuchsia-600 dark:text-fuchsia-300',
  'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300',
];
export function tintFor(text: string): string {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return NAME_TINTS[h % NAME_TINTS.length];
}
