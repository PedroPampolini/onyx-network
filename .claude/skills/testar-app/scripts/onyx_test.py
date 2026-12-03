#!/usr/bin/env python3
"""
Helper de testes E2E do Onyx no celular físico via ADB + UIAutomator.
(Portado da skill testar-app do MatchMyPet; sem API de staging, contas nem localização.)

Duas responsabilidades:
  1. Interagir com o app (dump da árvore de UI, tap, digitação, swipe, espera
     adaptativa, screenshot) — sempre restrito ao pacote do app.
  2. Registrar a execução em `test-reports/<run>/results.json` (fluxos, casos,
     ações, esperas, cleanup, logcat), que alimenta o `report.py`.

Uso: python .claude/skills/testar-app/scripts/onyx_test.py <comando> [args]
Rode `python onyx_test.py -h` para a lista de comandos.

Códigos de saída:
  0 = ok | 1 = erro de uso | 2 = erro de AMBIENTE (celular, adb, metro...)
  3 = timeout de espera (app não respondeu) | 4 = app fora de foco / outro app
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

# Windows: garante UTF-8 na saída (textos do app têm acento).
try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

DEFAULT_PACKAGE = "app.onyx.mobile"
DEFAULT_TIMEOUT = 120  # 2 min: sem resposta nesse tempo = falha
POLL_INTERVAL = 0.4

# Telas de sistema que o PRÓPRIO app abre e fazem parte dos fluxos.
# Qualquer outro pacote em primeiro plano = saímos do app → bloqueia a ação.
ALLOWED_OVERLAYS = {
    "com.android.vending": "Google Play Billing (compra)",
    "com.google.android.permissioncontroller": "diálogo de permissão",
    "com.android.permissioncontroller": "diálogo de permissão",
    "com.lbe.security.miui": "diálogo de permissão (MIUI)",
    "com.google.android.documentsui": "seletor de arquivos do sistema",
    "com.android.documentsui": "seletor de arquivos do sistema",
    "com.google.android.providers.media.module": "seletor de fotos do sistema",
    "com.android.providers.media.module": "seletor de fotos do sistema",
    # No Android ≤ 12 o seletor de fotos vem do Google Play services.
    "com.google.android.gms": "seletor de fotos (Google Play services)",
    "com.miui.gallery": "seletor de fotos (galeria MIUI, só como picker)",
    "android": "diálogo do sistema (ex.: 'abrir com')",
}

REPO_ROOT = Path(__file__).resolve().parents[4]
REPORTS_DIR = REPO_ROOT / "test-reports"
CURRENT_PTR = REPORTS_DIR / ".current-run"
SKILL_DIR = Path(__file__).resolve().parents[1]


# --------------------------------------------------------------------------- #
# Infra
# --------------------------------------------------------------------------- #
class EnvError(Exception):
    """Problema de ambiente (não é falha do app)."""


def now_iso() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


def find_adb() -> str:
    adb = shutil.which("adb")
    if adb:
        return adb
    for base in (os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT"),
                 os.path.expandvars(r"%LOCALAPPDATA%\Android\Sdk")):
        if base:
            cand = Path(base) / "platform-tools" / ("adb.exe" if os.name == "nt" else "adb")
            if cand.exists():
                return str(cand)
    raise EnvError("adb não encontrado no PATH nem no Android SDK.")


ADB = None
SERIAL = None


def adb(*args: str, timeout: float = 30, check: bool = True, binary: bool = False):
    global ADB
    if ADB is None:
        ADB = find_adb()
    cmd = [ADB] + (["-s", SERIAL] if SERIAL else []) + list(args)
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise EnvError(f"adb travou ({' '.join(args[:3])}...). Celular desconectado ou travado?")
    out = res.stdout if binary else res.stdout.decode("utf-8", "replace")
    err = res.stderr.decode("utf-8", "replace")
    if check and res.returncode != 0:
        low = err.lower()
        if "no devices" in low or "device offline" in low or "not found" in low or "unauthorized" in low:
            raise EnvError(f"Celular indisponível: {err.strip()}")
        raise EnvError(f"adb {' '.join(args)} falhou: {err.strip() or out}")
    return out


def shell(cmd: str, **kw) -> str:
    return adb("shell", cmd, **kw)


def pick_device() -> None:
    """Seleciona o único celular FÍSICO conectado. Emuladores são ignorados."""
    global SERIAL
    out = adb("devices", "-l")
    physical, others = [], []
    for line in out.splitlines()[1:]:
        parts = line.split()
        if len(parts) < 2:
            continue
        serial, state = parts[0], parts[1]
        if serial.startswith("emulator-"):
            continue
        (physical if state == "device" else others).append((serial, state))
    if not physical:
        if others:
            raise EnvError("Celular conectado mas não autorizado/offline: "
                           + ", ".join(f"{s} ({st})" for s, st in others)
                           + ". Desbloqueie e aceite a depuração USB.")
        raise EnvError("Nenhum celular físico conectado via ADB (emuladores não são usados).")
    if len(physical) > 1 and not os.environ.get("ONYX_SERIAL"):
        raise EnvError("Mais de um celular conectado; defina ONYX_SERIAL com o serial desejado.")
    SERIAL = os.environ.get("ONYX_SERIAL") or physical[0][0]
    if shell("getprop ro.kernel.qemu", check=False).strip() == "1":
        raise EnvError(f"{SERIAL} é um emulador; a skill só testa no celular físico.")


# --------------------------------------------------------------------------- #
# Estado da execução (results.json)
# --------------------------------------------------------------------------- #
def current_run_dir(required: bool = True) -> Path | None:
    if CURRENT_PTR.exists():
        p = Path(CURRENT_PTR.read_text(encoding="utf-8").strip())
        if p.exists():
            return p
    if required:
        raise SystemExit("Nenhuma execução ativa. Rode `run-start` primeiro.")
    return None


def load_results(run: Path) -> dict:
    return json.loads((run / "results.json").read_text(encoding="utf-8"))


def save_results(run: Path, data: dict) -> None:
    tmp = run / "results.json.tmp"
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(run / "results.json")


def active_flow(data: dict) -> dict | None:
    for f in reversed(data.get("flows", [])):
        if f.get("status") == "running":
            return f
    return None


def record(kind: str, entry: dict) -> None:
    """Anexa uma ação/espera ao fluxo ativo (se houver execução e fluxo ativos)."""
    run = current_run_dir(required=False)
    if not run:
        return
    data = load_results(run)
    flow = active_flow(data)
    if not flow:
        return
    entry = {"at": now_iso(), **entry}
    flow.setdefault(kind, []).append(entry)
    save_results(run, data)


def package() -> str:
    run = current_run_dir(required=False)
    if run:
        try:
            return load_results(run)["run"]["app"]["package"]
        except Exception:
            pass
    return os.environ.get("ONYX_PACKAGE", DEFAULT_PACKAGE)


# --------------------------------------------------------------------------- #
# UI (UIAutomator)
# --------------------------------------------------------------------------- #
BOUNDS_RE = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")


def raw_dump() -> str:
    last = ""
    for _ in range(4):
        out = adb("exec-out", "uiautomator dump /dev/tty", check=False, timeout=30)
        s, e = out.find("<?xml"), out.rfind("</hierarchy>")
        if s != -1 and e != -1:
            return out[s:e + len("</hierarchy>")]
        last = out.strip().splitlines()[-1] if out.strip() else ""
        time.sleep(0.3)  # tela animando ("could not get idle state")
    if "no devices" in last.lower() or not last:
        pick_device()  # relança EnvError se o celular sumiu
    raise EnvError(f"Não consegui ler a árvore de UI: {last}")


def parse_nodes(xml: str) -> tuple[str, list[dict]]:
    root = ET.fromstring(xml)
    nodes, pkg = [], ""
    for n in root.iter("node"):
        a = n.attrib
        pkg = pkg or a.get("package", "")
        m = BOUNDS_RE.match(a.get("bounds", ""))
        if not m:
            continue
        x1, y1, x2, y2 = map(int, m.groups())
        if x2 <= x1 or y2 <= y1:
            continue
        text, desc = a.get("text", ""), a.get("content-desc", "")
        cls = a.get("class", "").split(".")[-1]
        flags = [f for f in ("clickable", "scrollable", "checked", "focused", "selected")
                 if a.get(f) == "true"]
        if a.get("enabled") == "false":
            flags.append("disabled")
        if a.get("password") == "true":
            flags.append("password")
        interesting = text or desc or "EditText" in cls or "clickable" in flags or "scrollable" in flags
        if not interesting:
            continue
        nodes.append({
            "text": text, "desc": desc, "cls": cls, "flags": flags,
            "rid": a.get("resource-id", ""), "pkg": a.get("package", ""),
            "bounds": [x1, y1, x2, y2], "center": [(x1 + x2) // 2, (y1 + y2) // 2],
        })
    return pkg, nodes


def focused_package() -> str:
    """Pacote da janela com foco segundo o WindowManager (fonte confiável)."""
    out = shell("dumpsys window | grep mCurrentFocus", check=False)
    m = re.search(r"mCurrentFocus=Window\{\S+ \S+ ([^/\s}]+)", out)
    return m.group(1) if m else ""


def snapshot() -> tuple[str, list[dict]]:
    pkg, nodes = parse_nodes(raw_dump())
    # Durante transições (abrir app, fechar modal) o MIUI às vezes entrega só a
    # janela da barra de status no dump. Não é troca de app: lê de novo.
    for _ in range(6):
        if pkg != "com.android.systemui":
            break
        time.sleep(0.4)
        pkg, nodes = parse_nodes(raw_dump())
    if pkg == "com.android.systemui":
        focus = focused_package()
        if focus:
            pkg = focus if focus != package() else pkg
            if focus == package():
                nodes = []  # app em foco, mas a árvore ainda não está disponível
                pkg = package()
    run = current_run_dir(required=False)
    cache = (run or REPORTS_DIR) / ".last_dump.json"
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps({"pkg": pkg, "nodes": nodes}, ensure_ascii=False), encoding="utf-8")
    return pkg, nodes


def last_snapshot() -> tuple[str, list[dict]]:
    run = current_run_dir(required=False)
    cache = (run or REPORTS_DIR) / ".last_dump.json"
    if not cache.exists():
        return snapshot()
    d = json.loads(cache.read_text(encoding="utf-8"))
    return d["pkg"], d["nodes"]


def guard_foreground(pkg: str) -> None:
    app = package()
    if pkg == app or pkg in ALLOWED_OVERLAYS:
        return
    print(f"BLOQUEADO: o app em primeiro plano é '{pkg}', não '{app}'. "
          "A skill não interage com outros apps. Use `launch` para voltar ao app "
          "(se o app fechou sozinho, isso é um CRASH: registre como falha).")
    sys.exit(4)


def match_nodes(nodes, text=None, desc=None, exact=False):
    def ok(value, needle):
        if needle is None:
            return True
        if exact:
            return value.strip() == needle
        return needle.lower() in value.lower()
    out = []
    for n in nodes:
        if text is not None and not ok(n["text"], text):
            continue
        if desc is not None and not ok(n["desc"], desc):
            continue
        out.append(n)
    return out


def fmt_node(i: int, n: dict) -> str:
    label = n["text"] or ""
    if n["desc"] and n["desc"] != label:
        label += f" [desc:{n['desc']}]"
    flags = ",".join(n["flags"])
    return f"#{i:<3} {n['cls']:<14} {label[:70]!r:<74} @{n['center'][0]},{n['center'][1]} {flags}"


# --------------------------------------------------------------------------- #
# Comandos de interação
# --------------------------------------------------------------------------- #
def cmd_dump(a):
    pkg, nodes = snapshot()
    shown = nodes if a.all else [n for n in nodes if n["text"] or n["desc"] or "EditText" in n["cls"]
                                 or "clickable" in n["flags"] or "scrollable" in n["flags"]]
    print(f"pacote em primeiro plano: {pkg}"
          + ("" if pkg == package() else f"  ⚠️ ({ALLOWED_OVERLAYS.get(pkg, 'OUTRO APP')})"))
    if pkg != package() and pkg not in ALLOWED_OVERLAYS:
        # Não lê conteúdo de outros apps (notificações, telas de terceiros).
        print("(conteúdo de outro app omitido — volte ao app com `launch`)")
        return
    if not nodes:
        print("(árvore de UI ainda vazia — tela em transição; rode `dump` de novo)")
    for i, n in enumerate(nodes):
        if n in shown:
            print(fmt_node(i, n))


def resolve_target(a, nodes):
    if a.xy:
        return tuple(a.xy), f"xy {a.xy[0]},{a.xy[1]}"
    if a.index is not None:
        n = nodes[a.index]
        return tuple(n["center"]), f"#{a.index} {n['text'] or n['desc']}"
    found = match_nodes(nodes, a.text, a.desc, a.exact)
    if not found:
        return None, None
    # Prefere o nó clicável quando o texto aparece num filho não clicável.
    n = found[a.nth] if a.nth < len(found) else found[-1]
    return tuple(n["center"]), (a.text or a.desc)


def cmd_tap(a):
    t0 = time.time()
    pkg, nodes = snapshot() if (a.text or a.desc) else last_snapshot()
    guard_foreground(pkg)
    pt, label = resolve_target(a, nodes)
    if not pt:
        record("actions", {"type": "tap", "target": a.text or a.desc, "ok": False,
                           "duration_ms": int((time.time() - t0) * 1000)})
        print(f"NÃO ENCONTRADO: nenhum elemento com {'texto' if a.text else 'desc'} "
              f"{a.text or a.desc!r}. Rode `dump` para ver a tela atual.")
        sys.exit(1)
    if a.long:
        shell(f"input swipe {pt[0]} {pt[1]} {pt[0]} {pt[1]} 800")
    else:
        shell(f"input tap {pt[0]} {pt[1]}")
    record("actions", {"type": "long_tap" if a.long else "tap", "target": label, "ok": True,
                       "duration_ms": int((time.time() - t0) * 1000)})
    print(f"tap em {label} @{pt[0]},{pt[1]}")


SHELL_SPECIAL = set("()<>|;&*\\~\"'`$!?#[]{}")


def escape_input(text: str) -> str:
    out = []
    for ch in text:
        if ord(ch) > 127:
            raise SystemExit(f"`input text` do Android não digita '{ch}' (não-ASCII). "
                             "Use dados de teste sem acento/emoji.")
        if ch == " ":
            out.append("%s")
        elif ch in SHELL_SPECIAL:
            out.append("\\" + ch)
        else:
            out.append(ch)
    return "".join(out)


def cmd_type(a):
    t0 = time.time()
    pkg, nodes = snapshot()
    guard_foreground(pkg)
    if a.into:
        def find(ns):
            fields = [n for n in ns if "EditText" in n["cls"]]
            direct = [n for n in match_nodes(fields, a.into)]
            if direct:
                return direct
            # Casou com um rótulo (ex.: "Senha"): usa o campo logo abaixo dele.
            for label in match_nodes(ns, a.into):
                below = [f for f in fields if f["bounds"][1] >= label["bounds"][1]]
                if below:
                    return [min(below, key=lambda f: f["bounds"][1] - label["bounds"][1])]
            return []
        found = find(nodes)
        if not found and keyboard_shown():
            # O teclado aberto empurra campos para fora da tela (somem do dump).
            shell("input keyevent KEYCODE_BACK")
            time.sleep(0.4)
            pkg, nodes = snapshot()
            found = find(nodes)
        if not found:
            print(f"NÃO ENCONTRADO: campo {a.into!r}.")
            sys.exit(1)
        x, y = found[0]["center"]
        shell(f"input tap {x} {y}")
        time.sleep(0.3)
        pkg, nodes = snapshot()
        focused = [n for n in nodes if "focused" in n["flags"] and "EditText" in n["cls"]]
        if not focused or abs(focused[0]["center"][0] - x) > 5 or abs(focused[0]["center"][1] - y) > 400:
            print(f"FOCO ERRADO: tocar em {a.into!r} não focou o campo esperado. Nada foi digitado; "
                  "rode `dump` e use --into com o placeholder/valor do campo.")
            sys.exit(1)
    if a.clear:
        focused = [n for n in nodes if "focused" in n["flags"] and "EditText" in n["cls"]]
        n_del = len(focused[0]["text"]) + 2 if focused else 40
        shell("input keyevent KEYCODE_MOVE_END")
        shell("input keyevent " + " ".join(["KEYCODE_DEL"] * n_del))
    if a.text:
        shell(f"input text {escape_input(a.text)}")
    shown = "*" * len(a.text) if a.secret else a.text
    record("actions", {"type": "type", "target": f"{a.into or 'campo focado'} = {shown!r}", "ok": True,
                       "duration_ms": int((time.time() - t0) * 1000)})
    print(f"digitado {shown!r}" + (f" em {a.into!r}" if a.into else ""))


def screen_size() -> tuple[int, int]:
    m = re.search(r"(\d+)x(\d+)", shell("wm size"))
    return (int(m.group(1)), int(m.group(2))) if m else (1080, 2340)


def cmd_swipe(a):
    pkg, _ = last_snapshot()
    guard_foreground(pkg)
    shell(f"input swipe {a.x1} {a.y1} {a.x2} {a.y2} {a.ms}")
    record("actions", {"type": "swipe", "target": f"{a.x1},{a.y1}->{a.x2},{a.y2}", "ok": True, "duration_ms": a.ms})
    print("swipe ok")


def cmd_scroll(a):
    pkg, nodes = snapshot()
    guard_foreground(pkg)
    if a.index is not None:
        x1, y1, x2, y2 = nodes[a.index]["bounds"]
    else:
        w, h = screen_size()
        x1, y1, x2, y2 = 0, int(h * 0.15), w, int(h * 0.85)
    cx, cy = (x1 + x2) // 2, (y1 + y2) // 2
    dx, dy = int((x2 - x1) * 0.35), int((y2 - y1) * 0.3)
    vec = {"down": (cx, cy + dy, cx, cy - dy), "up": (cx, cy - dy, cx, cy + dy),
           "left": (cx + dx, cy, cx - dx, cy), "right": (cx - dx, cy, cx + dx, cy)}[a.direction]
    shell("input swipe {} {} {} {} 350".format(*vec))
    record("actions", {"type": "scroll", "target": a.direction, "ok": True, "duration_ms": 350})
    print(f"scroll {a.direction}")


KEYS = {"back": "KEYCODE_BACK", "enter": "KEYCODE_ENTER", "tab": "KEYCODE_TAB",
        "del": "KEYCODE_DEL", "escape": "KEYCODE_ESCAPE"}


def cmd_key(a):
    pkg, _ = last_snapshot()
    guard_foreground(pkg)
    shell(f"input keyevent {KEYS[a.key]}")
    record("actions", {"type": "key", "target": a.key, "ok": True, "duration_ms": 0})
    print(f"tecla {a.key}")


def keyboard_shown() -> bool:
    return "mInputShown=true" in shell("dumpsys input_method", check=False)


def cmd_hide_keyboard(a):
    if keyboard_shown():
        shell("input keyevent KEYCODE_BACK")
        print("teclado fechado")
    else:
        print("teclado já estava fechado")


def cmd_wait(a):
    """Espera adaptativa: faz polling da árvore até a condição, sem sleep fixo."""
    targets = [t for t in (a.any or "").split("|") if t] if a.any else []
    label = a.text or a.desc or a.gone or ("|".join(targets))
    t0 = time.time()
    deadline = t0 + a.timeout
    pkg = ""
    while True:
        pkg, nodes = snapshot()
        if pkg and pkg != package() and pkg not in ALLOWED_OVERLAYS:
            el = int((time.time() - t0) * 1000)
            record("waits", {"target": label, "elapsed_ms": el, "ok": False, "reason": f"app saiu do foco ({pkg})"})
            print(f"APP FORA DE FOCO após {el/1000:.1f}s: primeiro plano = {pkg}. Possível crash.")
            sys.exit(4)
        hit = None
        if a.gone is not None:
            if not match_nodes(nodes, a.gone) and not match_nodes(nodes, None, a.gone):
                hit = f"'{a.gone}' sumiu"
        elif targets:
            for t in targets:
                if match_nodes(nodes, t) or match_nodes(nodes, None, t):
                    hit = t
                    break
        elif match_nodes(nodes, a.text, a.desc, a.exact):
            hit = a.text or a.desc
        if hit:
            el = int((time.time() - t0) * 1000)
            record("waits", {"target": label, "matched": hit, "elapsed_ms": el, "ok": True})
            print(f"OK '{hit}' em {el/1000:.1f}s")
            return
        if time.time() >= deadline:
            el = int((time.time() - t0) * 1000)
            shot = take_screenshot(f"timeout-{re.sub(r'[^A-Za-z0-9]+', '-', label)[:30]}")
            record("waits", {"target": label, "elapsed_ms": el, "ok": False, "reason": "timeout",
                             "screenshot": shot})
            print(f"TIMEOUT após {el/1000:.0f}s esperando {label!r}. Screenshot: {shot}")
            sys.exit(3)
        time.sleep(POLL_INTERVAL)


def take_screenshot(name: str) -> str:
    run = current_run_dir(required=False)
    folder = (run or REPORTS_DIR) / "screenshots"
    folder.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now().strftime("%H%M%S")
    path = folder / f"{stamp}-{name}.png"
    path.write_bytes(adb("exec-out", "screencap -p", binary=True, timeout=30))
    return str(path.relative_to(run)) if run else str(path)


def cmd_screenshot(a):
    rel = take_screenshot(a.name)
    run = current_run_dir(required=False)
    print(str((run / rel) if run else rel))


def cmd_launch(a):
    pkg = package()
    if a.restart:
        shell(f"am force-stop {pkg}")
    shell(f"monkey -p {pkg} -c android.intent.category.LAUNCHER 1", check=False)
    record("actions", {"type": "launch", "target": pkg + (" (restart)" if a.restart else ""), "ok": True, "duration_ms": 0})
    print(f"app {pkg} {'reiniciado' if a.restart else 'aberto'}")


def cmd_deeplink(a):
    url = a.url if a.url.startswith("onyx://") else "onyx://" + a.url
    shell(f'am start -W -a android.intent.action.VIEW -d "{url}" {package()}')
    record("actions", {"type": "deeplink", "target": url, "ok": True, "duration_ms": 0})
    print(f"deep link {url} enviado")


def cmd_push_image(a):
    """Copia uma imagem de teste para o celular (galeria) para os fluxos com foto."""
    src = Path(a.path)
    if not src.exists():
        raise SystemExit(f"Imagem {src} não existe.")
    dest = f"/sdcard/Pictures/MMP-QA/{src.name}"
    shell("mkdir -p /sdcard/Pictures/MMP-QA")
    adb("push", str(src), dest)
    shell(f'am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d "file://{dest}"', check=False)
    print(f"imagem enviada para {dest}")


def cmd_cleanup_images(a):
    shell("rm -rf /sdcard/Pictures/MMP-QA", check=False)
    shell('am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d "file:///sdcard/Pictures/MMP-QA"', check=False)
    print("imagens de teste removidas do celular")


# --------------------------------------------------------------------------- #
# Preflight
# --------------------------------------------------------------------------- #
def device_info() -> dict:
    return {
        "serial": SERIAL,
        "model": shell("getprop ro.product.model").strip(),
        "manufacturer": shell("getprop ro.product.manufacturer").strip(),
        "android": shell("getprop ro.build.version.release").strip(),
        "sdk": shell("getprop ro.build.version.sdk").strip(),
        "screen": "x".join(map(str, screen_size())),
    }


def app_info(pkg: str) -> dict:
    out = shell(f"dumpsys package {pkg}", check=False)
    vn = re.search(r"versionName=(\S+)", out)
    vc = re.search(r"versionCode=(\d+)", out)
    flags = re.search(r"pkgFlags=\[([^\]]*)\]", out)
    return {"package": pkg, "versionName": vn.group(1) if vn else "?",
            "versionCode": vc.group(1) if vc else "?",
            "debuggable": bool(flags and "DEBUGGABLE" in flags.group(1))}


def cmd_preflight(a):
    problems, warnings, info = [], [], {}
    try:
        pick_device()
        info["device"] = device_info()
        pkg = a.package or package()
        if f"package:{pkg}" not in shell(f"pm list packages {pkg}").split():
            problems.append(f"App {pkg} não está instalado no celular (instale o APK do EAS — link em docs/testes-pendentes.md).")
        else:
            info["app"] = app_info(pkg)
        power = shell("dumpsys power", check=False)
        if "mWakefulness=Awake" not in power:
            problems.append("Tela do celular está apagada. Acenda e desbloqueie.")
        win = shell("dumpsys window", check=False)
        if re.search(r"mShowingLockscreen=true|mDreamingLockscreen=true|isStatusBarKeyguard=true", win):
            problems.append("Celular está na tela de bloqueio. Desbloqueie.")
        # Injeção de input (MIUI exige 'Depuração USB (configurações de segurança)').
        res = subprocess.run([ADB, "-s", SERIAL, "shell", "input keyevent 0"], capture_output=True)
        if b"INJECT_EVENTS" in res.stderr + res.stdout or b"SecurityException" in res.stderr + res.stdout:
            problems.append("O celular bloqueia toques via ADB. No Xiaomi, ative 'Depuração USB "
                            "(configurações de segurança)' nas Opções do desenvolvedor.")
        a11y = shell("settings get secure enabled_accessibility_services", check=False).strip()
        if a11y and a11y != "null":
            problems.append("Há serviço de acessibilidade ativo no celular (" + a11y + "). Ele faz o "
                            "UIAutomator ler a barra do sistema em vez do app. Desative-o (ex.: "
                            "'Menu de acessibilidade' em Configurações > Acessibilidade) e rode de novo.")
        if info.get("app", {}).get("debuggable"):
            adb("reverse", "tcp:8081", "tcp:8081", check=False)
            try:
                body = urllib.request.urlopen("http://localhost:8081/status", timeout=3).read().decode()
                if "packager-status:running" not in body:
                    problems.append("Metro respondeu de forma inesperada em :8081.")
            except Exception:
                problems.append("Build de debug instalado, mas o Metro não está rodando. Rode `cd app && npx expo start` "
                                "em outro terminal.")
    except EnvError as e:
        problems.append(str(e))
    print(json.dumps({"ok": not problems, "problems": problems, "warnings": warnings, **info},
                     ensure_ascii=False, indent=2))
    if problems:
        sys.exit(2)


# --------------------------------------------------------------------------- #
# Comandos de registro
# --------------------------------------------------------------------------- #
def git(*args) -> str:
    try:
        return subprocess.run(["git", *args], cwd=REPO_ROOT, capture_output=True, text=True).stdout.strip()
    except Exception:
        return "?"


def device_clock() -> str:
    """Horário do celular no formato do `logcat -T`."""
    return shell("date '+%m-%d %H:%M:%S.000'", check=False).strip()


def cmd_run_start(a):
    pick_device()
    pkg = a.package or DEFAULT_PACKAGE
    stamp = dt.datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    run = REPORTS_DIR / stamp
    (run / "screenshots").mkdir(parents=True, exist_ok=True)
    data = {
        "run": {
            "started_at": now_iso(), "ended_at": None, "mode": a.mode, "request": a.request,
            "device": device_info(), "app": app_info(pkg),
            "git": {"branch": git("rev-parse", "--abbrev-ref", "HEAD"),
                    "commit": git("rev-parse", "--short", "HEAD"),
                    "dirty": bool(git("status", "--porcelain"))},
        },
        "planned": [], "flows": [], "env_errors": [],
    }
    save_results(run, data)
    CURRENT_PTR.write_text(str(run), encoding="utf-8")
    print(f"execução iniciada: {run}")


def cmd_plan(a):
    run = current_run_dir()
    data = load_results(run)
    items = json.loads(Path(a.file).read_text(encoding="utf-8")) if a.file else json.loads(a.json)
    data["planned"] = items
    save_results(run, data)
    print(f"{len(items)} fluxos planejados")
    print_checklist(data)


ICON = {"passed": "✅", "failed": "❌", "blocked": "⚠️", "skipped": "⏭️", "running": "▶️"}


def print_checklist(data: dict) -> None:
    by_id = {f["id"]: f for f in data["flows"]}
    for p in data["planned"]:
        f = by_id.get(p["id"])
        st = f["status"] if f else "pending"
        extra = f" ({flow_duration(f):.0f}s)" if f and f.get("ended_at") else ""
        print(f"{ICON.get(st, '⏳')} {p['id']} {p['name']}{extra}")


def flow_duration(f: dict) -> float:
    if not f.get("ended_at"):
        return 0.0
    return (dt.datetime.fromisoformat(f["ended_at"]) - dt.datetime.fromisoformat(f["started_at"])).total_seconds()


def cmd_status(a):
    print_checklist(load_results(current_run_dir()))


def cmd_flow_start(a):
    run = current_run_dir()
    data = load_results(run)
    if active_flow(data):
        raise SystemExit(f"O fluxo {active_flow(data)['id']} ainda está ativo; rode `flow-end` antes.")
    data["flows"].append({"id": a.id, "name": a.name, "status": "running", "started_at": now_iso(),
                          "ended_at": None, "device_clock_start": device_clock(),
                          "baseline": a.baseline, "cases": [], "actions": [], "waits": [],
                          "cleanup": None, "logcat": None, "notes": []})
    save_results(run, data)
    print(f"▶️ fluxo {a.id} iniciado")


def cmd_case(a):
    run = current_run_dir()
    data = load_results(run)
    flow = active_flow(data)
    if not flow:
        raise SystemExit("Nenhum fluxo ativo.")
    shot = take_screenshot(f"{flow['id']}-{a.status}") if (a.screenshot or a.status == "failed") else None
    flow["cases"].append({"name": a.name, "kind": a.kind, "status": a.status, "at": now_iso(),
                          "step": a.step, "expected": a.expected, "observed": a.observed,
                          "reason": a.reason, "suspect": a.suspect, "screenshot": shot})
    save_results(run, data)
    print(f"{ICON.get(a.status, '?')} caso '{a.name}' = {a.status}" + (f" (screenshot {shot})" if shot else ""))


def cmd_note(a):
    run = current_run_dir()
    data = load_results(run)
    flow = active_flow(data)
    (flow["notes"] if flow else data.setdefault("notes", [])).append(a.text)
    save_results(run, data)
    print("nota registrada")


def cmd_cleanup(a):
    run = current_run_dir()
    data = load_results(run)
    flow = active_flow(data)
    if not flow:
        raise SystemExit("Nenhum fluxo ativo.")
    flow["cleanup"] = {"status": a.status, "note": a.note, "side_effects": a.side_effect or []}
    save_results(run, data)
    print(f"cleanup = {a.status}")


def collect_logcat(flow: dict) -> dict:
    pkg = package()
    since = flow.get("device_clock_start")
    args = ["logcat", "-d", "-v", "time"] + (["-T", since] if since else []) + \
           ["ReactNativeJS:W", "ReactNative:E", "AndroidRuntime:E", "*:S"]
    try:
        out = adb(*args, check=False, timeout=30)
    except EnvError:
        return {"js_errors": None, "js_warnings": None, "crashes": None, "samples": []}
    lines = out.splitlines()
    js_err = [l for l in lines if "ReactNativeJS" in l and re.search(r"\bE/", l)]
    js_warn = [l for l in lines if "ReactNativeJS" in l and re.search(r"\bW/", l)]
    crashes = [l for l in lines if "FATAL EXCEPTION" in l or (f"Process: {pkg}" in l)]
    return {"js_errors": len(js_err), "js_warnings": len(js_warn), "crashes": len(crashes),
            "samples": (crashes + js_err)[:8]}


def cmd_flow_end(a):
    run = current_run_dir()
    data = load_results(run)
    flow = active_flow(data)
    if not flow:
        raise SystemExit("Nenhum fluxo ativo.")
    flow["ended_at"] = now_iso()
    flow["logcat"] = collect_logcat(flow)
    if a.status:
        flow["status"] = a.status
    else:
        st = [c["status"] for c in flow["cases"]]
        flow["status"] = ("failed" if "failed" in st else "blocked" if "blocked" in st
                          else "passed" if st else "skipped")
    if flow["logcat"].get("crashes"):
        flow["status"] = "failed"
        flow["notes"].append("Crash nativo detectado no logcat.")
    if a.reason:
        flow["notes"].append(a.reason)
    save_results(run, data)
    print(f"{ICON[flow['status']]} fluxo {flow['id']} = {flow['status']} em {flow_duration(flow):.0f}s "
          f"| ações {len(flow['actions'])} | esperas {len(flow['waits'])} | logcat {flow['logcat']}")
    print("---- checklist ----")
    print_checklist(data)


def cmd_env_error(a):
    restore_network_if_needed()
    run = current_run_dir(required=False)
    if run:
        data = load_results(run)
        data["env_errors"].append({"at": now_iso(), "message": a.message})
        flow = active_flow(data)
        if flow:
            flow["notes"].append(f"Interrompido por erro de ambiente: {a.message}")
        save_results(run, data)
    print(f"erro de ambiente registrado: {a.message}")


def cmd_run_end(a):
    restore_network_if_needed()
    run = current_run_dir()
    data = load_results(run)
    flow = active_flow(data)
    if flow:  # fluxo interrompido
        flow["ended_at"] = now_iso()
        flow["status"] = "blocked"
        flow["notes"].append("Fluxo não terminou (execução encerrada).")
    data["run"]["ended_at"] = now_iso()
    save_results(run, data)
    report = Path(__file__).with_name("report.py")
    subprocess.run([sys.executable, str(report), str(run)], check=True)
    CURRENT_PTR.unlink(missing_ok=True)
    print(f"relatório: {run / 'test-report.html'}")



# --------------------------------------------------------------------------- #
# Ciclo de vida e rede
# --------------------------------------------------------------------------- #
NETWORK_OFF_FLAG = REPORTS_DIR / ".network-off"


def cmd_background(a):
    """Manda o app para o segundo plano (HOME), espera e traz de volta SEM reiniciar.

    Exercita o AppState 'active' (registro do push, refresh com token vencido).
    """
    pkg = package()
    shell("input keyevent KEYCODE_HOME")
    time.sleep(max(0.0, a.seconds))
    shell(f"monkey -p {pkg} -c android.intent.category.LAUNCHER 1", check=False)
    record("actions", {"type": "background", "target": f"{a.seconds:g}s", "ok": True,
                       "duration_ms": int(a.seconds * 1000)})
    print(f"app ficou {a.seconds:g}s em segundo plano e voltou")


def set_network(enabled: bool) -> None:
    verb = "enable" if enabled else "disable"
    shell(f"svc wifi {verb}", check=False)
    shell(f"svc data {verb}", check=False)


def cmd_network(a):
    """Liga/desliga Wi-Fi e dados móveis do celular (simula rede caída).

    Recusa com adb por Wi-Fi (derrubaria a própria conexão). O `run-end` e o
    `env-error` religam a rede se ela ficou desligada.
    """
    if SERIAL and ":" in SERIAL:
        raise EnvError("adb está conectado por Wi-Fi; desligar a rede derrubaria o adb. Use o cabo USB.")
    enabled = a.state == "on"
    set_network(enabled)
    if enabled:
        NETWORK_OFF_FLAG.unlink(missing_ok=True)
    else:
        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        NETWORK_OFF_FLAG.write_text(now_iso(), encoding="utf-8")
    record("actions", {"type": "network", "target": a.state, "ok": True, "duration_ms": 0})
    print(f"rede {'ligada' if enabled else 'desligada'} (Wi-Fi + dados)")


def restore_network_if_needed() -> None:
    if not NETWORK_OFF_FLAG.exists():
        return
    try:
        pick_device()
        set_network(True)
        NETWORK_OFF_FLAG.unlink(missing_ok=True)
        print("rede religada (tinha ficado desligada)")
    except EnvError as e:
        print(f"AVISO: não consegui religar a rede do celular: {e}. Religue o Wi-Fi manualmente.")


# --------------------------------------------------------------------------- #
def main():
    p = argparse.ArgumentParser(description="Helper E2E Onyx (ADB + UIAutomator)")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("preflight", help="checa celular, app e Metro")
    s.add_argument("--package")
    s.set_defaults(fn=cmd_preflight)

    s = sub.add_parser("dump", help="lista elementos da tela atual (índice, texto, posição)")
    s.add_argument("--all", action="store_true")
    s.set_defaults(fn=cmd_dump)

    s = sub.add_parser("tap", help="toca num elemento")
    s.add_argument("--text"); s.add_argument("--desc"); s.add_argument("--index", type=int)
    s.add_argument("--xy", nargs=2, type=int); s.add_argument("--exact", action="store_true")
    s.add_argument("--nth", type=int, default=0, help="qual ocorrência usar (0 = primeira)")
    s.add_argument("--long", action="store_true", help="toque longo")
    s.set_defaults(fn=cmd_tap)

    s = sub.add_parser("type", help="digita texto (ASCII)")
    s.add_argument("text", nargs="?", default="")
    s.add_argument("--into", help="texto/placeholder/label do campo para focar antes")
    s.add_argument("--clear", action="store_true", help="apaga o conteúdo do campo focado antes")
    s.add_argument("--secret", action="store_true", help="não grava o valor no log (senhas)")
    s.set_defaults(fn=cmd_type)

    s = sub.add_parser("swipe"); [s.add_argument(k, type=int) for k in ("x1", "y1", "x2", "y2")]
    s.add_argument("--ms", type=int, default=300); s.set_defaults(fn=cmd_swipe)

    s = sub.add_parser("scroll", help="rola a tela (down = conteúdo sobe)")
    s.add_argument("direction", choices=["down", "up", "left", "right"])
    s.add_argument("--index", type=int, help="nó rolável específico (do último dump)")
    s.set_defaults(fn=cmd_scroll)

    s = sub.add_parser("key"); s.add_argument("key", choices=list(KEYS)); s.set_defaults(fn=cmd_key)
    s = sub.add_parser("hide-keyboard"); s.set_defaults(fn=cmd_hide_keyboard)

    s = sub.add_parser("wait", help="espera adaptativa por texto/desc (timeout padrão 120s)")
    s.add_argument("--text"); s.add_argument("--desc"); s.add_argument("--gone")
    s.add_argument("--any", help="vários alvos separados por | (ex.: 'Sucesso|Erro')")
    s.add_argument("--exact", action="store_true")
    s.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT)
    s.set_defaults(fn=cmd_wait)

    s = sub.add_parser("screenshot"); s.add_argument("name", nargs="?", default="tela")
    s.set_defaults(fn=cmd_screenshot)
    s = sub.add_parser("launch"); s.add_argument("--restart", action="store_true"); s.set_defaults(fn=cmd_launch)
    s = sub.add_parser("deeplink"); s.add_argument("url"); s.set_defaults(fn=cmd_deeplink)
    s = sub.add_parser("background", help="HOME, espera N s e volta ao app sem reiniciar")
    s.add_argument("--seconds", type=float, default=3); s.set_defaults(fn=cmd_background)
    s = sub.add_parser("network", help="liga/desliga Wi-Fi + dados (rede caída)")
    s.add_argument("state", choices=["on", "off"]); s.set_defaults(fn=cmd_network)
    s = sub.add_parser("push-image"); s.add_argument("path"); s.set_defaults(fn=cmd_push_image)
    s = sub.add_parser("cleanup-images"); s.set_defaults(fn=cmd_cleanup_images)

    s = sub.add_parser("run-start"); s.add_argument("--mode", choices=["fluxo", "completo"], required=True)
    s.add_argument("--request", default=""); s.add_argument("--package"); s.set_defaults(fn=cmd_run_start)
    s = sub.add_parser("plan", help="define a lista de fluxos [{id,name}]")
    s.add_argument("--json"); s.add_argument("--file"); s.set_defaults(fn=cmd_plan)
    s = sub.add_parser("status", help="checklist dos fluxos"); s.set_defaults(fn=cmd_status)
    s = sub.add_parser("flow-start"); s.add_argument("id"); s.add_argument("name")
    s.add_argument("--baseline", help="estado original anotado antes de mexer (para o cleanup)")
    s.set_defaults(fn=cmd_flow_start)
    s = sub.add_parser("case"); s.add_argument("name")
    s.add_argument("--kind", choices=["success", "error"], required=True)
    s.add_argument("--status", choices=["passed", "failed", "blocked", "skipped"], required=True)
    s.add_argument("--step"); s.add_argument("--expected"); s.add_argument("--observed")
    s.add_argument("--reason"); s.add_argument("--suspect", help="arquivo:linha suspeito no código")
    s.add_argument("--screenshot", action="store_true"); s.set_defaults(fn=cmd_case)
    s = sub.add_parser("note"); s.add_argument("text"); s.set_defaults(fn=cmd_note)
    s = sub.add_parser("cleanup"); s.add_argument("--status", choices=["ok", "partial", "failed", "not_needed"], required=True)
    s.add_argument("--note", default=""); s.add_argument("--side-effect", action="append")
    s.set_defaults(fn=cmd_cleanup)
    s = sub.add_parser("flow-end"); s.add_argument("--status", choices=["passed", "failed", "blocked", "skipped"])
    s.add_argument("--reason"); s.set_defaults(fn=cmd_flow_end)
    s = sub.add_parser("env-error"); s.add_argument("message"); s.set_defaults(fn=cmd_env_error)
    s = sub.add_parser("run-end"); s.set_defaults(fn=cmd_run_end)

    a = p.parse_args()
    try:
        # Comandos só de registro não precisam do celular (env-error/run-end
        # precisam funcionar justamente quando ele sumiu).
        if a.cmd not in ("preflight", "run-start", "plan", "status", "note", "cleanup",
                         "env-error", "run-end"):
            pick_device()
        a.fn(a)
    except EnvError as e:
        print(f"ERRO DE AMBIENTE: {e}")
        sys.exit(2)


if __name__ == "__main__":
    main()
