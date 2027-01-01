"""Offline vCard and transcript formats. No remote resources in HTML exports."""
import csv
from html import escape
import io
import re


def vcard(rows):
    lines = []
    for row in rows:
        lines.extend(["BEGIN:VCARD", "VERSION:3.0"])
        for prop, field in (("FN","name"),("N","name"),("TEL","number"),("EMAIL","email"),
                            ("ORG","company"),("BDAY","birthday"),("NOTE","notes")):
            value = row.get(field) or (row["number"] if field=="name" else "")
            if not value:
                continue
            value = re.sub(r"([\\,;])",r"\\\1",value.replace("\r","")).replace("\n", r"\n")
            line = prop + ":" + value + (";;;;" if prop=="N" else "")
            part = ""
            size = 0
            for char in line:
                width = len(char.encode())
                if size + width > 75:
                    lines.append(part)
                    part, size = " ", 1
                part += char
                size += width
            lines.append(part)
        lines.append("END:VCARD")
    return ("\r\n".join(lines)+"\r\n").encode()


def parse_vcard(text):
    cards = {}
    current = None
    for line in re.sub(r"\r?\n[ \t]", "", text.lstrip("\ufeff")).splitlines():
        key, sep, value = line.partition(":")
        if not sep:
            continue
        key = key.partition(";")[0].split(".")[-1].upper()
        if key == "BEGIN" and value.upper()=="VCARD":
            current = {"phones":[]}
            continue
        if current is None:
            continue
        if key == "END" and value.upper()=="VCARD":
            for number in current["phones"]:
                name = current.get("FN") or current.get("N","").replace(";"," ").strip() or number
                cards.setdefault(number,(number,name[:160],*(current.get(k,"")[:4096] for k in ("EMAIL","ORG","BDAY","NOTE"))))
            current = None
        elif key == "TEL":
            number = re.sub(r"[\s().-]", "", re.sub("^tel:", "", value, flags=re.I))
            if re.fullmatch(r"\+?[0-9]{1,20}",number):
                current["phones"].append(number)
        elif key in ("FN","N","EMAIL","ORG","BDAY","NOTE"):
            current.setdefault(key,re.sub(r"\\([\\,;nN])",lambda m: "\n" if m[1] in "nN" else m[1], value))
    if not cards or len(cards)>5000:
        raise ValueError("No compatible telephone numbers or too many contacts")
    return list(cards.values())


def transcript(rows, fmt):
    if fmt=="csv":
        buf=io.StringIO()
        out=csv.writer(buf)
        fields=("id","number","date","received","is_read","direction","text")
        out.writerow(fields)
        for row in rows:
            values = [str(row.get(k,"")) for k in fields]
            out.writerow(["'"+s if s.lstrip().startswith(("=","+","-","@")) or s.startswith(("\t","\r","\n")) else s for s in values])
        return buf.getvalue().encode("utf-8-sig")
    parts = ['<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
             '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">',
             '<title>SMS</title><style>body{font:16px/1.45 system-ui;max-width:780px;margin:2em auto;padding:1em;color:#142938}article{width:fit-content;max-width:85%;overflow-wrap:anywhere;white-space:pre-wrap;margin:12px 0;padding:14px;background:#edf2f6;border-radius:16px}article.out{margin-left:auto;background:#d4f1ff}small{display:block;color:#426477}</style><h1>SMS</h1>']
    for row in rows:
        side = "out" if row["direction"]=="out" else "in"
        parts.append(f'<article class="{side}"><small>{escape(row["number"])} · {escape(row["date"])} · {side}</small>{escape(row["text"])}</article>')
    return "".join(parts).encode()
