import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseConfigFileTextToJson } from 'typescript';

try {
  const configPath = 'supabase/config.jsonc';
  const { config, error } = existsSync(configPath)
    ? parseConfigFileTextToJson(configPath, readFileSync(configPath, 'utf8'))
    : { config: {} };
  if (error) throw new Error(`Invalid JSONC in ${configPath}.`);

  const root = 'supabase/functions';
  const names = readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !/^[_.]/.test(entry.name))
    .map(entry => entry.name)
    .sort();
  if (!names.length) throw new Error(`No Edge Function directories found in ${root}.`);

  for (const name of names) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) {
      throw new Error(`Invalid Edge Function name: ${name}.`);
    }
    const configuredEntrypoint = config.functions?.[name]?.entrypoint;
    const entrypoint = configuredEntrypoint
      ? resolve('supabase', configuredEntrypoint)
      : join(root, name, 'index.ts');
    if (!statSync(entrypoint, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing entrypoint for ${name}: ${entrypoint}`);
    }
  }

  console.log(process.argv.includes('--list')
    ? names.join('\n')
    : `Verified ${names.length} Edge Functions: ${names.join(', ')}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
