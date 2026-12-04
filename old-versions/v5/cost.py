#!/usr/bin/env python3
"""Фактический расход токенов по проекту — для сметы Проводника.

Запуск:  python3 cost.py <папка проекта> [--since 2026-11-10T20:00:00]

Читает записи диалогов Claude Code для этой папки (включая субагентов) и
журнал хука ECC `~/.claude/metrics/costs.jsonl`. Ничего не меняет и никуда
не отправляет. Числа — токены; доллары берутся только из журнала ECC и
означают «сколько это стоило бы по ценам API» (на подписке это расход
лимита, а не деньги).
"""
import glob
import json
import os
import re
import sys

FIELDS = (
    ("input_tokens", "ввод"),
    ("output_tokens", "вывод"),
    ("cache_creation_input_tokens", "запись в кэш"),
    ("cache_read_input_tokens", "чтение из кэша"),
)


def usage_of(path, since):
    """Сумма расхода по одной записи диалога; каждое сообщение считается раз."""
    total = dict.fromkeys((f for f, _ in FIELDS), 0)
    seen, first, last = set(), None, None
    try:
        handle = open(path, errors="ignore")
    except OSError:
        return total, None, None
    with handle:
        for line in handle:
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if row.get("type") != "assistant":
                continue
            stamp = row.get("timestamp") or ""
            if since and stamp and stamp < since:
                continue
            message = row.get("message") or {}
            usage, ident = message.get("usage"), message.get("id")
            if not usage or ident in seen:
                continue
            seen.add(ident)
            for field in total:
                total[field] += usage.get(field) or 0
            if stamp:
                first = first or stamp
                last = stamp
    return total, first, last


def add(a, b):
    return {k: a[k] + b[k] for k in a}


def fmt(n):
    return f"{n:,}".replace(",", " ")


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    since = None
    if "--since" in sys.argv:
        since = sys.argv[sys.argv.index("--since") + 1]
        args = [a for a in args if a != since]
    if not args:
        print(__doc__)
        return 1

    project = os.path.realpath(os.path.expanduser(args[0]))
    home = os.path.expanduser("~/.claude")
    folder = os.path.join(home, "projects", re.sub(r"[^A-Za-z0-9]", "-", project))
    sessions = sorted(glob.glob(os.path.join(folder, "*.jsonl")))
    if not sessions:
        print(f"Записей диалогов для {project} не найдено ({folder}).")
        return 0

    # Доллары по оценке хука ECC: последняя строка на сессию.
    ecc = {}
    try:
        with open(os.path.join(home, "metrics", "costs.jsonl"), errors="ignore") as log:
            for line in log:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                ecc[row.get("session_id")] = row.get("estimated_cost_usd")
    except OSError:
        pass

    zero = dict.fromkeys((f for f, _ in FIELDS), 0)
    grand_main, grand_sub, dollars, has_dollars = dict(zero), dict(zero), 0.0, False
    print(f"Проект: {project}" + (f"  (с {since})" if since else ""))
    print(f"Диалогов: {len(sessions)}\n")
    for path in sessions:
        sid = os.path.basename(path)[:-6]
        main_use, first, last = usage_of(path, since)
        sub_use = dict(zero)
        subs = glob.glob(os.path.join(folder, sid, "subagents", "*.jsonl"))
        for sub in subs:
            sub_use = add(sub_use, usage_of(sub, since)[0])
        if not any(main_use.values()) and not any(sub_use.values()):
            continue
        grand_main, grand_sub = add(grand_main, main_use), add(grand_sub, sub_use)
        cost = ecc.get(sid)
        if isinstance(cost, (int, float)) and not since:
            dollars += cost
            has_dollars = True
        span = f"{(first or '?')[:16]} … {(last or '?')[11:16]}"
        print(f"- {sid[:8]}  {span}  субагентов: {len(subs)}")
        print(f"    главный агент: вывод {fmt(main_use['output_tokens'])}, "
              f"чтение из кэша {fmt(main_use['cache_read_input_tokens'])}, "
              f"запись в кэш {fmt(main_use['cache_creation_input_tokens'])}")
        if subs:
            print(f"    субагенты:     вывод {fmt(sub_use['output_tokens'])}, "
                  f"чтение из кэша {fmt(sub_use['cache_read_input_tokens'])}, "
                  f"запись в кэш {fmt(sub_use['cache_creation_input_tokens'])}")

    both = add(grand_main, grand_sub)
    print("\nИтого по проекту:")
    for field, name in FIELDS:
        print(f"  {name:>15}: {fmt(both[field])}   "
              f"(главный {fmt(grand_main[field])}, субагенты {fmt(grand_sub[field])})")
    if has_dollars:
        print(f"\nОценка хука ECC для главных агентов: ≈${dollars:.2f} по ценам API "
              "(субагенты в неё могут не входить; на подписке это расход лимита, не деньги).")
    else:
        print("\nДолларовой оценки нет: хук ECC cost-tracker не записал эти диалоги "
              "или задан --since.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
