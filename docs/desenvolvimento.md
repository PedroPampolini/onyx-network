# Guia de desenvolvimento

## Pré-requisitos (PC Windows atual)
- Node 22, npm, conta Expo (`npx eas-cli@latest login` — usuário `pedromendicino`).
- Projeto EAS: `@pedromendicino/onyx`.
- Dois Androids reais (S24+ e Redmi Note 8 Pro) na mesma rede Wi-Fi do PC.
- Opcional: JDK 21 para rodar os testes Kotlin (o JDK instalado no PC é o 17).

## Ciclo de desenvolvimento
1. **Mudou só TS/TSX?** `cd app && npm start` → nos celulares, abrir o app Onyx e escanear o QR (ou apertar `r` no
   terminal para recarregar). Não precisa de build novo.
2. **Mudou Kotlin, dependência nativa ou `app.json`?** Gerar APK novo:
   `cd app && npx eas-cli@latest build --platform android --profile development`
   e instalar pelo link/QR da página do build nos dois celulares.
3. **Atenção:** se o JS novo usa função nativa nova, **não abrir o app no APK antigo** (tela branca/erro).

## Checagens antes de pedir build
```bash
cd app
npx tsc --noEmit                                     # tipos
npx expo export --platform android --output-dir "$TEMP/onyx-export"   # empacota o JS
```
Validar Kotlin localmente (sem compilar o app inteiro):
```bash
cd app
CI=1 npx expo prebuild -p android --no-install
cd android
./gradlew :onyx-tor:compileDebugKotlin
./gradlew :app:checkDebugAarMetadata :app:mergeExtDexDebug   # pega problemas de dependências
./gradlew --stop
cd .. && rm -rf android                              # pasta gerada; não versionar
```
**Não dá para compilar o APK completo no Windows** deste PC: o C++ do `react-native-reanimated` excede o limite de
260 caracteres de caminho. Por isso o APK sai do EAS (Linux). Alternativas: habilitar `LongPathsEnabled` ou mover o
projeto para um caminho curto (ex.: `D:\onyx`).

## Testes Kotlin
```bash
cd app/android   # depois do prebuild
JAVA_HOME=<jdk21> ./gradlew :onyx-tor:testDebugUnitTest
```
Precisa de JDK 21+ porque a libsignal é bytecode Java 21 (o `build.gradle` do módulo já força o toolchain 21 só
para testes). Um JDK 21 portátil (Temurin) foi baixado para uma pasta temporária na sessão de 2026-11-23; se tiver
sumido, baixar de https://adoptium.net (zip, sem instalar).

## Testes do app (Jest)
```bash
cd app
npm test               # jest-expo; testes em app/__tests__/ (arquivos *-test.ts)
npm run test:watch
npx expo lint          # ESLint (eslint-config-expo)
```
- Testam a lógica que não depende do aparelho: nomes (conferidos contra `protocol/test-vectors/v1.json`, os mesmos
  vetores do supernó e do Kotlin), moderação, fila de envio, adiantamento com a rede ociosa e conectividade.
- O nó nativo não existe nos testes (`OnyxTor` é `null`, como no Expo Go); `jest.setup.ts` troca o kv-store e o
  `expo-sqlite` por versões em memória. Para simular o nativo num teste, `jest.doMock('../modules/onyx-tor', …)`.
- O que depende de Tor e de dois aparelhos continua no teste de ponta a ponta no celular (skill local `testar-app`).

## Pipeline (GitHub Actions)
- `ci.yml` (todo push na `main` e todo PR): app (tipos, lint, testes) e supernó (tipos, testes e conferência de que
  `protocol/test-vectors/v1.json` está em dia com o código: se mudar o protocolo, rode `npm run vectors`).
- `android.yml` (só quando mudam `app/modules/`, `protocol/`, plugins ou dependências): prebuild, compila o Kotlin e
  roda os testes nativos com JDK 21.
- `release.yml` (ao enviar uma tag `vX.Y.Z`): ver abaixo.

## Releases (GitHub, sem Play Store)
```bash
git tag v0.1.0
git push origin v0.1.0
```
A pipeline compila o APK de release (arm64-v8a e armeabi-v7a), assina com a chave de release e cria a release com
o APK, o SHA-256 e os zips do código-fonte (gerados pelo GitHub). Versões `v0.x` saem marcadas como pré-release.
- **Versão:** vem da tag (`v0.2.1` → versão `0.2.1`, versionCode `201`, ver `app/app.config.ts`). Cada release
  precisa de uma tag maior que a anterior, senão o Android recusa a atualização.
- **Chave de release:** secrets do repositório `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
  `ANDROID_KEY_ALIAS` e `ANDROID_KEY_PASSWORD`. **Guarde um backup do keystore e das senhas fora do GitHub:** sem
  essa chave, nenhum APK novo instala por cima do antigo (só desinstalando, o que apaga os dados do app).
- **Sementes embutidas:** o APK usa as sementes do `app.json` (`expo.extra.supernode.seeds`; não existe supernó
  principal, ADR 0023). Para trocar sem commit, defina a variável do repositório `ONYX_SUPERNODE` com o JSON
  `{ "seeds": [ … ] }`.

## Configuração nativa relevante (`app/app.json`)
- `expo-sqlite` com `useSQLCipher: true` (banco cifrado).
- `expo-camera` (leitura de QR, sem microfone).
- `expo-build-properties`: minSdk 26, ABIs `arm64-v8a`/`armeabi-v7a`, repositório Maven da Signal, exclusão de
  binários de desktop/teste da libsignal.
- `./plugins/withCoreLibraryDesugaring` (exigido pela libsignal).

## Armadilhas já encontradas
- `expo-sqlite`: **nunca** usar `withExclusiveTransactionAsync` no banco cifrado (abre 2ª conexão sem chave →
  "file is not a database").
- `tor-android` 0.4.9.x exige compileSdk 37.x; usamos 0.4.8.22.
- `create-expo-module` trava pedindo input no terminal deste ambiente; o módulo foi criado à mão.
- `react-dom` precisou ser fixado em 19.3.0 (conflito de peer com o expo-router).
- **"Error code 26: file is not a database" depois de reinstalar:** o backup automático do Android devolvia o banco
  e as SharedPreferences, mas a chave do Keystore não volta junto, então o banco cifrado ficava ilegível. Corrigido
  (2026-11-26) com `android.allowBackup: false` no `app.json`. Além disso, `secureDb` recria o banco vazio quando a
  chave não abre o arquivo. Num aparelho que já pegou o backup: Configurações → Apps → Onyx → Limpar armazenamento e
  restaurar a frase de novo.
- Pasta `app/android` às vezes fica "busy": rodar `./gradlew --stop` e sair da pasta antes de apagar.
- **Campo controlado que reescreve o texto no Android** (ex.: forçar minúsculas) duplica letras ao digitar rápido
  ("pppepedpedrpedro"): o teclado reaplica seu buffer de composição. Usar `keyboardType="visible-password"`
  (desliga composição/sugestões) — ver `src/features/supernode/UsernameInput.tsx`.

## Commits e branches
- `fase-1`: Fases 0 e 1. `fase-2`: Fase 2. `master`: só o commit inicial.
- Mensagens de commit em português, uma por etapa.

## Limpar o ambiente de desenvolvimento
Procedimento completo (liberar/zerar usernames, resetar supernó, celulares e builds) na skill do Claude Code
`.claude/skills/limpar-ambiente-dev/SKILL.md` — peça "limpar o ambiente" ou use `/limpar-ambiente-dev`.
Resumo: zerar usernames = parar o supernó, apagar só `supernode/data/supernode.db*` e, nos celulares,
Perfil → Apagar identidade → restaurar pela frase. **Não apagar `supernode/data/` inteira** sem querer trocar
o `.onion` e a chave do cartório.
