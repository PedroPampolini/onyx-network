import fs from 'node:fs';
import path from 'node:path';

import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * O app.json traz a configuração pública (supernó principal). Por cima dela, sem ir para o git:
 *  - `supernode.local.json` (nesta pasta): seeds/onion do seu cluster local de desenvolvimento;
 *  - `ONYX_SUPERNODE` (variável de ambiente, JSON): usado pela pipeline de release.
 * Os dois aceitam o mesmo formato de `expo.extra.supernode`: { onion?, registryKey?, seeds? }.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  let override: Record<string, unknown> = {};
  const local = path.join(__dirname, 'supernode.local.json');
  if (fs.existsSync(local)) override = JSON.parse(fs.readFileSync(local, 'utf8'));
  if (process.env.ONYX_SUPERNODE) override = JSON.parse(process.env.ONYX_SUPERNODE);

  const extra = config.extra ?? {};
  return {
    ...(config as ExpoConfig),
    extra: { ...extra, supernode: { ...(extra.supernode ?? {}), ...override } },
  };
};
