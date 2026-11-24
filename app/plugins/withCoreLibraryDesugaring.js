// Config plugin local: ativa "core library desugaring" no módulo :app.
// Necessário porque a libsignal-android exige (AAR metadata: coreLibraryDesugaringEnabled=true,
// desugar_jdk_libs >= 1.1.6). O expo-build-properties não expõe essa opção.
// Ver docs/decisions/0013-e2ee-libsignal.md.
const { withAppBuildGradle } = require('expo/config-plugins');

const DESUGAR_LIB = 'com.android.tools:desugar_jdk_libs:2.1.5';
const MARKER = '// onyx: core library desugaring';

module.exports = function withCoreLibraryDesugaring(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') {
      throw new Error('withCoreLibraryDesugaring: só suporta app/build.gradle em Groovy');
    }
    let src = cfg.modResults.contents;
    if (src.includes(MARKER)) return cfg;

    if (!/^android\s*\{/m.test(src) || !/^dependencies\s*\{/m.test(src)) {
      throw new Error('withCoreLibraryDesugaring: blocos android {} / dependencies {} não encontrados');
    }
    src = src.replace(
      /^android\s*\{/m,
      (m) => `${m}\n    ${MARKER}\n    compileOptions {\n        coreLibraryDesugaringEnabled true\n    }\n`,
    );
    src = src.replace(
      /^dependencies\s*\{/m,
      (m) => `${m}\n    ${MARKER}\n    coreLibraryDesugaring '${DESUGAR_LIB}'\n`,
    );
    cfg.modResults.contents = src;
    return cfg;
  });
};
