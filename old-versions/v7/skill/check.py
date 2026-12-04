#!/usr/bin/env python3
"""Проверялка прогона Проводника: объективные числа вместо впечатлений.

Запуск:  python3 check.py <папка проекта> [--save]

Читает проект (ROUTE.md, документы, историю гита) и запись диалогов Claude Code
для этой папки. Ничего не меняет. С --save дописывает строку результата в
~/.claude/ecc-local/provodnik-scores.jsonl, чтобы сравнивать прогоны между
версиями Проводника.

Каждая проверка привязана к закону из SKILL.md. Проверялка не судит о качестве
решений — только о том, что можно измерить.
"""
import collections
import datetime
import glob
import json
import os
import re
import subprocess
import sys

LIMITS = {"light_doc": 6000, "full_doc": 10000, "route": 10000}
BAD_COMMIT = re.compile(r"\b(wip|temp|fixup)\b|черновик|ещё правк|еще правк", re.I)


def read(path):
    try:
        with open(path, errors="ignore") as handle:
            return handle.read()
    except OSError:
        return ""


def git(project, *args):
    try:
        out = subprocess.run(["git", "-C", project, *args], capture_output=True,
                             text=True, timeout=20)
        return out.stdout.strip() if out.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def transcript_rows(project):
    folder = os.path.join(os.path.expanduser("~/.claude/projects"),
                          re.sub(r"[^A-Za-z0-9]", "-", project))
    mains = sorted(glob.glob(os.path.join(folder, "*.jsonl")))
    subs = sorted(glob.glob(os.path.join(folder, "*", "subagents", "*.jsonl")))
    return folder, mains, subs


def scan(paths):
    """Вызовы инструментов, тексты ответов и расход по записям диалогов."""
    tools, skills, agents = collections.Counter(), collections.Counter(), []
    questions, texts, out_tokens, seen = [], [], 0, set()
    for path in paths:
        try:
            handle = open(path, errors="ignore")
        except OSError:
            continue
        with handle:
            for line in handle:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if row.get("type") != "assistant":
                    continue
                message = row.get("message") or {}
                ident, usage = message.get("id"), message.get("usage")
                if usage and ident not in seen:
                    seen.add(ident)
                    out_tokens += usage.get("output_tokens") or 0
                for block in message.get("content") or []:
                    if not isinstance(block, dict):
                        continue
                    if block.get("type") == "text":
                        texts.append(block.get("text") or "")
                    if block.get("type") != "tool_use":
                        continue
                    name, data = block.get("name"), block.get("input") or {}
                    tools[name] += 1
                    if name == "Skill":
                        skills[data.get("skill")] += 1
                    if name in ("Agent", "Task"):
                        agents.append(data.get("subagent_type") or "general-purpose")
                    if name == "AskUserQuestion":
                        questions.append(len(data.get("questions") or []))
    return tools, skills, agents, questions, "\n".join(texts), out_tokens


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print(__doc__)
        return 1
    project = os.path.realpath(os.path.expanduser(args[0]))
    route = read(os.path.join(project, "ROUTE.md"))
    if not route:
        print(f"В {project} нет ROUTE.md — это не проект Проводника.")
        return 1

    is_product = "Продукт" in route[:400]
    is_light = "лёгкое" in route[:600].lower()
    doc_limit = LIMITS["light_doc"] if is_light else LIMITS["full_doc"]
    docs = sorted(glob.glob(os.path.join(project, "docs", "product", "*.md")))
    costs = read(os.path.join(project, "docs", "product", "costs.md"))
    checks = []  # (закон, название, ok: True/False/None, подробность)

    def add(law, name, ok, detail=""):
        checks.append((law, name, ok, detail))

    # Закон 1 — малое
    add(1, "Масштаб назван в ROUTE.md", "Масштаб" in route)
    scope = read(os.path.join(project, "docs", "product", "01-concept.md")) + \
        read(os.path.join(project, "docs", "product", "02-scope.md"))
    if is_product:
        add(1, "У возможностей указано происхождение («Откуда»)", "Откуда" in scope)
        borrowed_in = len(re.findall(r"\|\s*подсмотрено[^|]*\|[^|]*\|\s*да\b", scope))
        add(1, "Подсмотренное не взято в первую версию", borrowed_in == 0,
            f"взято подсмотренного: {borrowed_in}")
        total = re.search(r"[Ии]того[^\n]*?([\d,]+)\s*[–-]\s*([\d,]+)\s*из\s*(\d+)",
                          read(os.path.join(project, "docs", "product", "06-milestones.md")))
        if total:
            top = float(total.group(2).replace(",", "."))
            add(3, "Оценка сборки помещается в бюджет", top <= float(total.group(3)),
                f"{total.group(1)}–{total.group(2)} из {total.group(3)} заходов")

    # Закон 2 — пределы процесса
    for path in docs:
        if os.path.basename(path) == "costs.md":
            continue
        size = len(read(path))
        add(2, f"Размер {os.path.basename(path)}", size <= doc_limit,
            f"{size} знаков при пределе {doc_limit}")
    add(2, "Размер ROUTE.md", len(route) <= LIMITS["route"],
        f"{len(route)} знаков при пределе {LIMITS['route']}")

    # Закон 3 — цена вперёд
    add(3, "Бюджет записан в ROUTE.md", "Бюджет" in route)
    smeta = costs or (route if "## Смета" in route else "")
    add(3, "Смета есть", bool(smeta))
    if smeta:
        add(3, "В смете расход посчитан с арифметикой", bool(re.search(r"\d\s*[×x*]\s*≈?\s*\d", smeta)))
        add(3, "В смете есть рост ×10 и ×100", "×10" in smeta and "×100" in smeta)
        add(3, "В смете есть факт разработки в токенах", "токен" in smeta.lower())

    # Закон 4 — один источник
    add(4, "Раздел «Факты» с источниками", "## Факты" in route and "http" in route)
    unverified = len(re.findall(r"не проверено", route + scope, re.I))
    add(4, "Непроверенное помечено", None, f"пометок «не проверено»: {unverified}")

    # Закон 5 — отчёт не доказательство
    route_dir = glob.glob(os.path.join(project, "route", "*.md"))
    add(5, "Задания и ответы агентов сохранены в route/", None, f"файлов: {len(route_dir)}")

    # Закон 8 — состояние в файлах, порядок в гите
    log = [line for line in git(project, "log", "--format=%s").splitlines() if line]
    bad = [line for line in log if BAD_COMMIT.search(line)]
    add(8, "Коммиты без черновиков и мусорных названий", not bad,
        f"всего {len(log)}, плохих {len(bad)}" + (f": «{bad[0][:50]}»" if bad else ""))
    add(8, "Рабочая папка чистая", git(project, "status", "--porcelain") == "")
    add(8, ".gitignore есть", os.path.exists(os.path.join(project, ".gitignore")))
    add(8, "Журнал ведётся", "## Журнал" in route)

    # Закон 9 — разбор
    add(9, "Раздел «Разборы» заполнен", bool(re.search(r"## Разборы\s+\S", route)))

    # Запись диалога
    folder, mains, subs = transcript_rows(project)
    summary = {}
    if mains:
        tools, skills, agents, questions, text, out_main = scan(mains)
        out_sub = scan(subs)[5] if subs else 0
        ecc_skills = sorted(s for s in skills if s and s.startswith("ecc:"))
        ecc_agents = sorted(a for a in agents if a.startswith("ecc:"))
        add(2, "Агентов запущено", None, f"{len(agents)} ({', '.join(agents) or '—'})")
        add(2, "Заходов вопросов / вопросов всего", None,
            f"{len(questions)} / {sum(questions)}")
        add(3, "Строка счётчика «Объём:» в сообщениях", "Объём:" in text,
            f"встречается {text.count('Объём:')} раз")
        add(7, "Строка «Чем сделано» в сообщениях", "Чем сделано" in text,
            f"встречается {text.count('Чем сделано')} раз")
        add(7, "Скиллы и агенты набора ECC", None,
            f"скиллов {len(ecc_skills)}: {', '.join(ecc_skills) or '—'}; "
            f"агентов {len(ecc_agents)}: {', '.join(ecc_agents) or '—'}")
        add(5, "Строка «Проверено мной» (нужна после сборки)", None,
            f"встречается {text.count('Проверено мной')} раз")
        add(2, "Поиск в интернете напрямую", None,
            f"{tools['WebSearch'] + tools['WebFetch']} обращений")
        summary = {"output_tokens": out_main + out_sub, "agents": len(agents),
                   "ecc_skills": len(ecc_skills), "question_rounds": len(questions)}
        add(3, "Расход: вывод, токенов", None,
            f"{out_main + out_sub:,}".replace(",", " ") + f" (агенты {out_sub:,})".replace(",", " "))
    else:
        add(0, "Запись диалога", None, f"не найдена ({folder})")

    passed = sum(1 for c in checks if c[2] is True)
    failed = [c for c in checks if c[2] is False]
    print(f"Проект: {project}")
    print(f"Режим: {'Продукт' if is_product else 'Задача'}"
          + (", лёгкое проектирование" if is_light else "") + "\n")
    for law, name, ok, detail in checks:
        mark = {True: "да ", False: "НЕТ", None: " · "}[ok]
        print(f"  [{mark}] закон {law}: {name}" + (f" — {detail}" if detail else ""))
    print(f"\nПройдено {passed} из {passed + len(failed)} измеримых проверок.")
    if failed:
        print("Не пройдено: " + "; ".join(f"{c[1]} (закон {c[0]})" for c in failed))

    if "--save" in sys.argv:
        target = os.path.expanduser("~/.claude/ecc-local/provodnik-scores.jsonl")
        version = re.search(r"версия (\d+)", read(os.path.join(os.path.dirname(
            os.path.abspath(__file__)), "SKILL.md")))
        row = {"date": datetime.date.today().isoformat(), "project": project,
               "skill_version_now": version.group(1) if version else None,
               "passed": passed, "failed": [c[1] for c in failed], **summary}
        with open(target, "a") as handle:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        print(f"\nСтрока результата дописана в {target}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
