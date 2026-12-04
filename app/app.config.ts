import fs from 'node:fs';
import path from 'node:path';

import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * O app.json traz a configuração pública: as sementes da rede de supernós (por onde o app entra; não existe supernó
 * principal — ADR 0023). Por cima dela, sem ir para o git:
 *  - `supernode.local.json` (nesta pasta): sementes do seu cluster local de desenvolvimento;
 *  - `ONYX_SUPERNODE` (variável de ambiente, JSON): usado pela pipeline de release.
 * Os dois aceitam o mesmo formato de `expo.extra.supernode`: { seeds }.
 *
 * `ONYX_VERSION` (ex.: "0.2.1", vindo da tag v0.2.1 na release) define a versão e o versionCode do Android
 * (0.2.1 → 201; precisa sempre subir, senão o Android recusa a atualização).
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  let override: Record<string, unknown> = {};
  const local = path.join(__dirname, 'supernode.local.json');
  if (fs.existsSync(local)) override = JSON.parse(fs.readFileSync(local, 'utf8'));
  if (process.env.ONYX_SUPERNODE) override = JSON.parse(process.env.ONYX_SUPERNODE);

  const extra = config.extra ?? {};
  const out = {
    ...(config as ExpoConfig),
    extra: { ...extra, supernode: { ...(extra.supernode ?? {}), ...override } },
  };

  const version = process.env.ONYX_VERSION;
  if (version) {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (!m) throw new Error(`ONYX_VERSION inválida: "${version}" (use X.Y.Z)`);
    const [major, minor, patch] = m.slice(1).map(Number);
    if (minor > 99 || patch > 99) throw new Error('ONYX_VERSION: minor e patch vão até 99');
    out.version = version;
    out.android = { ...out.android, versionCode: major * 10_000 + minor * 100 + patch };
  }
  return out;
};
