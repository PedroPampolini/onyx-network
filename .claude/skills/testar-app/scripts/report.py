#!/usr/bin/env python3
"""
Gera `test-report.html` a partir de `results.json` de uma execução.

Uso: python report.py <pasta-da-execucao>
O HTML é autocontido (CSS inline, claro/escuro) e referencia os screenshots
por caminho relativo (`screenshots/...`), então fica junto do results.json.
"""
from __future__ import annotations

import datetime as dt
import html
import json
import statistics
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

STATUS_LABEL = {"passed": "Aprovado", "failed": "Falhou", "blocked": "Bloqueado",
                "skipped": "Pulado", "running": "Em andamento", "pending": "Não executado"}
CLEANUP_LABEL = {"ok": "Estado restaurado", "partial": "Restaurado em parte",
                 "failed": "NÃO restaurado", "not_needed": "Sem alteração de estado"}


def e(v) -> str:
    return html.escape("" if v is None else str(v))


def parse(ts):
    return dt.datetime.fromisoformat(ts) if ts else None


def secs(a, b) -> float:
    a, b = parse(a), parse(b)
    return (b - a).total_seconds() if a and b else 0.0


def fmt_s(s: float) -> str:
    if s >= 60:
        return f"{int(s // 60)}min {int(s % 60):02d}s"
    return f"{s:.1f}s"


def badge(status: str) -> str:
    return f'<span class="badge {e(status)}">{e(STATUS_LABEL.get(status, status))}</span>'


def flow_metrics(f: dict) -> dict:
    waits = [w for w in f.get("waits", []) if w.get("ok")]
    wait_ms = [w["elapsed_ms"] for w in waits]
    dur = secs(f.get("started_at"), f.get("ended_at"))
    total_wait = sum(w["elapsed_ms"] for w in f.get("waits", [])) / 1000
    return {
        "duration": dur,
        "actions": len(f.get("actions", [])),
        "failed_actions": sum(1 for a in f.get("actions", []) if not a.get("ok")),
        "waits": len(f.get("waits", [])),
        "timeouts": sum(1 for w in f.get("waits", []) if w.get("reason") == "timeout"),
        "wait_avg": (statistics.mean(wait_ms) / 1000) if wait_ms else 0,
        "wait_p95": (sorted(wait_ms)[max(0, int(len(wait_ms) * 0.95) - 1)] / 1000) if wait_ms else 0,
        "wait_max": (max(wait_ms) / 1000) if wait_ms else 0,
        "wait_total": total_wait,
        "wait_share": (total_wait / dur * 100) if dur else 0,
        "cases": len(f.get("cases", [])),
        "cases_passed": sum(1 for c in f.get("cases", []) if c["status"] == "passed"),
        "cases_failed": sum(1 for c in f.get("cases", []) if c["status"] == "failed"),
    }


def build(run: Path) -> str:
    data = json.loads((run / "results.json").read_text(encoding="utf-8"))
    r = data["run"]
    flows = data.get("flows", [])
    planned = data.get("planned", [])
    by_id = {f["id"]: f for f in flows}

    counts = {k: 0 for k in ("passed", "failed", "blocked", "skipped")}
    for f in flows:
        counts[f["status"]] = counts.get(f["status"], 0) + 1
    not_run = [p for p in planned if p["id"] not in by_id]
    decided = counts["passed"] + counts["failed"]
    pass_rate = (counts["passed"] / decided * 100) if decided else 0

    all_cases = [c for f in flows for c in f.get("cases", [])]
    case_ok = sum(1 for c in all_cases if c["status"] == "passed")
    succ_cases = [c for c in all_cases if c.get("kind") == "success"]
    err_cases = [c for c in all_cases if c.get("kind") == "error"]

    all_waits = [(f, w) for f in flows for w in f.get("waits", [])]
    ok_wait_ms = [w["elapsed_ms"] for _, w in all_waits if w.get("ok")]
    total_actions = sum(len(f.get("actions", [])) for f in flows)
    total_dur = secs(r.get("started_at"), r.get("ended_at"))
    total_wait = sum(w["elapsed_ms"] for _, w in all_waits) / 1000
    js_errors = sum((f.get("logcat") or {}).get("js_errors") or 0 for f in flows)
    js_warns = sum((f.get("logcat") or {}).get("js_warnings") or 0 for f in flows)
    crashes = sum((f.get("logcat") or {}).get("crashes") or 0 for f in flows)
    side_effects = [(f, s) for f in flows for s in ((f.get("cleanup") or {}).get("side_effects") or [])]
    cleanup_bad = [f for f in flows if (f.get("cleanup") or {}).get("status") in ("partial", "failed")]
    no_cleanup = [f for f in flows if f.get("cleanup") is None and f["status"] != "skipped"]
    timeouts = sum(1 for _, w in all_waits if w.get("reason") == "timeout")

    kpis = [
        ("Duração total", fmt_s(total_dur)),
        ("Fluxos aprovados", f"{counts['passed']}/{len(planned) or len(flows)}"),
        ("Taxa de aprovação", f"{pass_rate:.0f}%"),
        ("Casos aprovados", f"{case_ok}/{len(all_cases)}"),
        ("Falhas", str(counts["failed"])),
        ("Bloqueados", str(counts["blocked"])),
        ("Resposta média do app", f"{(statistics.mean(ok_wait_ms) / 1000) if ok_wait_ms else 0:.1f}s"),
        ("Tempo esperando o app", f"{(total_wait / total_dur * 100) if total_dur else 0:.0f}%"),
        ("Ações executadas", str(total_actions)),
        ("Timeouts (2 min)", str(timeouts)),
        ("Crashes / erros JS", f"{crashes} / {js_errors}"),
        ("Isolamento quebrado", str(len(cleanup_bad) + len(no_cleanup))),
    ]

    out = [HEAD.replace("{{TITLE}}", "Relatório de testes")]
    out.append('<header><h1>Relatório de testes — Onyx</h1>')
    out.append(f'<p class="sub">{e(r.get("mode") == "fluxo" and "Fluxo específico" or "Todos os fluxos")}'
               f'{(" · " + e(r.get("request"))) if r.get("request") else ""}</p></header>')

    out.append('<section class="kpis">' + "".join(
        f'<div class="kpi"><div class="kv">{e(v)}</div><div class="kl">{e(k)}</div></div>' for k, v in kpis)
        + '</section>')

    # Ambiente
    d, app, g = r.get("device", {}), r.get("app", {}), r.get("git", {})
    out.append('<section><h2>Ambiente</h2><table class="kvt">')
    for k, v in [
        ("Início", r.get("started_at")), ("Fim", r.get("ended_at") or "—"),
        ("Celular", f'{d.get("manufacturer", "")} {d.get("model", "")} · Android {d.get("android")} '
                    f'(SDK {d.get("sdk")}) · {d.get("screen")} · serial {d.get("serial")}'),
        ("App", f'{app.get("package")} · v{app.get("versionName")} ({app.get("versionCode")}) · '
                f'{"debug" if app.get("debuggable") else "release"}'),
        ("Código", f'{g.get("branch")} @ {g.get("commit")}{" (com alterações não commitadas)" if g.get("dirty") else ""}'),
    ]:
        out.append(f"<tr><th>{e(k)}</th><td>{e(v)}</td></tr>")
    out.append("</table></section>")

    if data.get("env_errors"):
        out.append('<section class="alert"><h2>Erros de ambiente (não são falhas do app)</h2><ul>')
        out += [f"<li><b>{e(x['at'])}</b> — {e(x['message'])}</li>" for x in data["env_errors"]]
        out.append("</ul></section>")

    # Checklist
    out.append('<section><h2>Fluxos</h2><table class="grid"><thead><tr><th>ID</th><th>Fluxo</th>'
               '<th>Status</th><th>Casos</th><th>Duração</th><th>Ações</th><th>Resposta média / máx.</th>'
               '<th>Isolamento</th></tr></thead><tbody>')
    rows = planned or [{"id": f["id"], "name": f["name"]} for f in flows]
    for p in rows:
        f = by_id.get(p["id"])
        if not f:
            out.append(f'<tr><td>{e(p["id"])}</td><td>{e(p["name"])}</td><td>{badge("pending")}</td>'
                       '<td colspan="5" class="muted">—</td></tr>')
            continue
        m = flow_metrics(f)
        cl = f.get("cleanup") or {}
        out.append(
            f'<tr><td><a href="#f-{e(f["id"])}">{e(f["id"])}</a></td><td>{e(f["name"])}</td>'
            f'<td>{badge(f["status"])}</td><td>{m["cases_passed"]}/{m["cases"]}</td>'
            f'<td>{fmt_s(m["duration"])}</td><td>{m["actions"]}</td>'
            f'<td>{m["wait_avg"]:.1f}s / {m["wait_max"]:.1f}s</td>'
            f'<td>{e(CLEANUP_LABEL.get(cl.get("status"), "não registrado"))}</td></tr>')
    out.append("</tbody></table></section>")

    # Lentidão
    slow = sorted([(f, w) for f, w in all_waits], key=lambda x: -x[1]["elapsed_ms"])[:10]
    if slow:
        out.append('<section><h2>Esperas mais lentas</h2><p class="muted">Tempo entre a ação e a tela reagir '
                   '(inclui latência do servidor, renderização e o polling da árvore de UI, ~0,5–1,5s).</p>'
                   '<table class="grid"><thead><tr><th>Fluxo</th><th>Esperando</th><th>Tempo</th>'
                   '<th>Resultado</th></tr></thead><tbody>')
        for f, w in slow:
            res = "ok" if w.get("ok") else w.get("reason", "falhou")
            out.append(f'<tr><td>{e(f["id"])}</td><td>{e(w["target"])}</td>'
                       f'<td>{w["elapsed_ms"] / 1000:.1f}s</td><td>{e(res)}</td></tr>')
        out.append("</tbody></table></section>")

    # Efeitos colaterais
    if side_effects or cleanup_bad or no_cleanup:
        out.append('<section class="alert"><h2>Isolamento: o que ficou diferente na conta</h2><ul>')
        out += [f"<li><b>{e(f['id'])}</b> — {e(s)}</li>" for f, s in side_effects]
        out += [f"<li><b>{e(f['id'])}</b> — cleanup {e(CLEANUP_LABEL[f['cleanup']['status']])}: "
                f"{e(f['cleanup'].get('note'))}</li>" for f in cleanup_bad]
        out += [f"<li><b>{e(f['id'])}</b> — cleanup não foi registrado.</li>" for f in no_cleanup]
        out.append("</ul></section>")

    # Detalhe por fluxo
    out.append("<section><h2>Detalhes</h2>")
    for f in flows:
        m = flow_metrics(f)
        cl = f.get("cleanup") or {}
        lc = f.get("logcat") or {}
        out.append(f'<details id="f-{e(f["id"])}" {"open" if f["status"] in ("failed", "blocked") else ""}>'
                   f'<summary>{badge(f["status"])} <b>{e(f["id"])}</b> {e(f["name"])} '
                   f'<span class="muted">· {fmt_s(m["duration"])}</span></summary><div class="body">')
        out.append('<div class="mini">' + "".join(
            f'<span><b>{e(v)}</b> {e(k)}</span>' for k, v in [
                ("ações", m["actions"]), ("ações falhas", m["failed_actions"]), ("esperas", m["waits"]),
                ("resposta média", f'{m["wait_avg"]:.1f}s'), ("p95", f'{m["wait_p95"]:.1f}s'),
                ("máx.", f'{m["wait_max"]:.1f}s'), ("% esperando", f'{m["wait_share"]:.0f}%'),
                ("timeouts", m["timeouts"]), ("erros JS", lc.get("js_errors", "?")),
                ("avisos JS", lc.get("js_warnings", "?")), ("crashes", lc.get("crashes", "?")),
            ]) + "</div>")
        if f.get("baseline"):
            out.append(f'<p><b>Estado original:</b> {e(f["baseline"])}</p>')
        out.append('<table class="grid"><thead><tr><th>Caso</th><th>Tipo</th><th>Status</th>'
                   '<th>Detalhes</th></tr></thead><tbody>')
        for c in f.get("cases", []):
            det = []
            for k, lab in (("step", "Passo"), ("expected", "Esperado"), ("observed", "Observado"),
                           ("reason", "Motivo"), ("suspect", "Suspeita no código")):
                if c.get(k):
                    det.append(f"<div><b>{lab}:</b> {e(c[k])}</div>")
            if c.get("screenshot"):
                det.append(f'<a href="{e(c["screenshot"])}"><img src="{e(c["screenshot"])}" loading="lazy"></a>')
            out.append(f'<tr><td>{e(c["name"])}</td><td>{"Sucesso" if c.get("kind") == "success" else "Erro"}</td>'
                       f'<td>{badge(c["status"])}</td><td>{"".join(det) or "—"}</td></tr>')
        out.append("</tbody></table>")
        out.append(f'<p><b>Cleanup:</b> {e(CLEANUP_LABEL.get(cl.get("status"), "não registrado"))}'
                   f'{(" — " + e(cl.get("note"))) if cl.get("note") else ""}</p>')
        if cl.get("side_effects"):
            out.append("<ul>" + "".join(f"<li>{e(s)}</li>" for s in cl["side_effects"]) + "</ul>")
        if f.get("notes"):
            out.append("<p><b>Notas:</b></p><ul>" + "".join(f"<li>{e(n)}</li>" for n in f["notes"]) + "</ul>")
        if lc.get("samples"):
            out.append("<p><b>Logcat:</b></p><pre>" + e("\n".join(lc["samples"])) + "</pre>")
        shots = [w["screenshot"] for w in f.get("waits", []) if w.get("screenshot")]
        if shots:
            out.append('<div class="shots">' + "".join(
                f'<a href="{e(s)}"><img src="{e(s)}" loading="lazy"></a>' for s in shots) + "</div>")
        out.append("</div></details>")
    out.append("</section>")

    out.append(f'<section><h2>Cobertura de casos</h2><p>Sucesso: '
               f'{sum(1 for c in succ_cases if c["status"] == "passed")}/{len(succ_cases)} aprovados · '
               f'Erro: {sum(1 for c in err_cases if c["status"] == "passed")}/{len(err_cases)} aprovados · '
               f'Não executados: {len(not_run)} fluxo(s) · Avisos JS: {js_warns}</p></section>')
    out.append(GLOSSARY)
    out.append("</main></body></html>")
    return "\n".join(out)


HEAD = """<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>{{TITLE}}</title>
<style>
:root{--bg:#f8fafc;--card:#fff;--fg:#0f172a;--muted:#64748b;--line:#e2e8f0;--brand:#f97316;
--ok:#15803d;--okbg:#dcfce7;--bad:#b91c1c;--badbg:#fee2e2;--warn:#a16207;--warnbg:#fef9c3;--neu:#475569;--neubg:#e2e8f0}
@media (prefers-color-scheme:dark){:root{--bg:#0f172a;--card:#1e293b;--fg:#e2e8f0;--muted:#94a3b8;--line:#334155;
--ok:#4ade80;--okbg:#14532d;--bad:#fca5a5;--badbg:#7f1d1d;--warn:#fde047;--warnbg:#713f12;--neu:#cbd5e1;--neubg:#334155}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px 16px 64px}h1{margin:0;font-size:26px}h2{font-size:18px;margin:0 0 12px}
header{border-left:4px solid var(--brand);padding-left:12px;margin-bottom:20px}.sub,.muted{color:var(--muted)}
section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:16px 0;overflow-x:auto}
section.alert{border-color:var(--warn)}
.kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;background:none;border:0;padding:0}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px}.kv{font-size:22px;font-weight:700}
.kl{color:var(--muted);font-size:13px}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:8px;border-bottom:1px solid var(--line);vertical-align:top}
.kvt th{width:110px;color:var(--muted);font-weight:500}.badge{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap}
.passed{background:var(--okbg);color:var(--ok)}.failed{background:var(--badbg);color:var(--bad)}
.blocked{background:var(--warnbg);color:var(--warn)}.skipped,.pending,.running{background:var(--neubg);color:var(--neu)}
details{border:1px solid var(--line);border-radius:10px;margin:8px 0}summary{cursor:pointer;padding:10px 12px}
details .body{padding:0 12px 12px}.mini{display:flex;flex-wrap:wrap;gap:6px 16px;margin:4px 0 12px;font-size:13px;color:var(--muted)}
.mini b{color:var(--fg)}img{max-width:180px;border:1px solid var(--line);border-radius:8px;margin:6px 6px 0 0}
pre{background:var(--bg);padding:10px;border-radius:8px;overflow-x:auto;font-size:12px;white-space:pre-wrap}
a{color:var(--brand)}dl dt{font-weight:600;margin-top:8px}dl dd{margin:0;color:var(--muted)}
</style></head><body><main>"""

GLOSSARY = """<section><h2>Como ler as métricas</h2><dl>
<dt>Taxa de aprovação</dt><dd>Aprovados ÷ (aprovados + falhos). Bloqueados (ambiente, falta de conta, regra de segurança) não entram na conta.</dd>
<dt>Resposta do app (média, p95, máx.)</dt><dd>Tempo entre a ação e a tela mostrar o resultado esperado, medido pela espera adaptativa. Inclui servidor, renderização e o polling da árvore de UI (~0,5–1,5s por leitura), então serve para comparar telas, não como latência exata da API.</dd>
<dt>% esperando</dt><dd>Fração da duração do fluxo gasta aguardando o app reagir. Se for alta, o fluxo depende muito do servidor ou de animações longas.</dd>
<dt>Timeouts</dt><dd>Esperas que passaram de 2 minutos sem resposta. Cada um vira falha.</dd>
<dt>Ações falhas</dt><dd>Toques em elementos que não estavam na tela. Indicam mudança de copy/layout ou tela errada.</dd>
<dt>Erros/avisos JS e crashes</dt><dd>Linhas `ReactNativeJS` de nível E/W e `FATAL EXCEPTION` no logcat durante o fluxo. Logger é silencioso em produção, então em release esses números tendem a zero.</dd>
<dt>Isolamento</dt><dd>Se a conta voltou ao estado de antes do teste. Efeitos colaterais não reversíveis (ex.: saldo de consumível gasto, mensagem enviada) aparecem listados.</dd>
</dl></section>"""


def main():
    run = Path(sys.argv[1])
    (run / "test-report.html").write_text(build(run), encoding="utf-8")
    print(f"gerado {run / 'test-report.html'}")


if __name__ == "__main__":
    main()
