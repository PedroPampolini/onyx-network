# Regras do R8 que o módulo onyx-tor leva para o app (consumerProguardFiles).
# O build de release minifica (android.enableMinifyInReleaseBuilds=true no template do Expo); os builds de
# desenvolvimento não, por isso estes erros só aparecem no APK da release.

# Tor (tor-android): o código nativo acha campos e métodos do TorService pelo NOME via JNI
# (ex.: o campo "torConfiguration"). Renomeados pelo R8 → NoSuchFieldError e o app fecha ao ligar o Tor.
-keep class org.torproject.jni.** { *; }
-keep class net.freehaven.tor.control.** { *; }

# libsignal: classes e métodos chamados de/para o Rust via JNI pelo nome.
-keep class org.signal.libsignal.** { *; }

# Java-WebSocket e BouncyCastle (Ed25519): carregam implementações por reflexão.
-keep class org.java_websocket.** { *; }
-keep class org.bouncycastle.** { *; }
-dontwarn org.bouncycastle.**
-dontwarn org.java_websocket.**
-dontwarn org.slf4j.**
