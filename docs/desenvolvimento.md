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

## Testes Kotlin (21 testes)
```bash
cd app/android   # depois do prebuild
JAVA_HOME=<jdk21> ./gradlew :onyx-tor:testDebugUnitTest
```
Precisa de JDK 21+ porque a libsignal é bytecode Java 21 (o `build.gradle` do módulo já força o toolchain 21 só
para testes). Um JDK 21 portátil (Temurin) foi baixado para uma pasta temporária na sessão de 2026-11-23; se tiver
sumido, baixar de https://adoptium.net (zip, sem instalar).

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
Resumo: zerar usernames = parar o supernó, apagar só `Onyx-Backend/data/supernode.db*` e, nos celulares,
Perfil → Apagar identidade → restaurar pela frase. **Não apagar `Onyx-Backend/data/` inteira** sem querer trocar
o `.onion` e a chave do cartório.
