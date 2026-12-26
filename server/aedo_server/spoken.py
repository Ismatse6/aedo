"""Escribe con palabras lo que los motores leen mal: abreviaturas, importes, unidades y ordinales."""

from __future__ import annotations

import re
import unicodedata

BASIC = [
    "cero",
    "uno",
    "dos",
    "tres",
    "cuatro",
    "cinco",
    "seis",
    "siete",
    "ocho",
    "nueve",
    "diez",
    "once",
    "doce",
    "trece",
    "catorce",
    "quince",
    "dieciséis",
    "diecisiete",
    "dieciocho",
    "diecinueve",
    "veinte",
    "veintiuno",
    "veintidós",
    "veintitrés",
    "veinticuatro",
    "veinticinco",
    "veintiséis",
    "veintisiete",
    "veintiocho",
    "veintinueve",
]
TENS = ["-", "-", "-", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"]
HUNDREDS = ["-", "ciento", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos", "setecientos", "ochocientos", "novecientos"]  # fmt: skip


def words(n: int, short: bool = False) -> str:
    """Un número en español. Con `short`, la forma que va delante de un nombre: «veintiún euros»."""
    if n >= 1_000_000:
        m, rest = divmod(n, 1_000_000)
        head = "un millón" if m == 1 else f"{words(m, True)} millones"
        return head if not rest else f"{head} {words(rest, short)}"
    if n >= 1000:
        t, rest = divmod(n, 1000)
        head = "mil" if t == 1 else f"{words(t, True)} mil"
        return head if not rest else f"{head} {words(rest, short)}"
    if n == 100:
        return "cien"
    if n > 100:
        h, rest = divmod(n, 100)
        return HUNDREDS[h] if not rest else f"{HUNDREDS[h]} {words(rest, short)}"
    if n >= 30:
        t, u = divmod(n, 10)
        return TENS[t] if not u else f"{TENS[t]} y {words(u, short)}"
    if short and n in (1, 21):
        return "un" if n == 1 else "veintiún"
    return BASIC[n]


# 1.299,50 y también 1,299.50, como se escribe en buena parte de América.
NUMBER = r"\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?"


def parts(s: str) -> tuple[int, str]:
    """La parte entera y los decimales, en cualquiera de las dos escrituras."""
    if re.fullmatch(r"\d{1,3}(?:\.\d{3})+(?:,\d+)?", s):
        s = s.replace(".", "")
    elif re.fullmatch(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?", s):
        s = s.replace(",", "")
    whole, _, dec = s.replace(",", ".").partition(".")
    return int(whole), dec


def decimals(dec: str) -> str:
    zeros = len(dec) - len(dec.lstrip("0"))
    rest = dec[zeros:]
    if len(dec) > 3:
        return " ".join(BASIC[int(c)] for c in dec)
    return " ".join(["cero"] * zeros + ([words(int(rest))] if rest else []))


COINS = {
    "€": ("euro", "euros"),
    "EUR": ("euro", "euros"),
    "$": ("dólar", "dólares"),
    "USD": ("dólar", "dólares"),
    "US$": ("dólar", "dólares"),
    "£": ("libra", "libras"),
}
COIN = r"€|EUR\b|US\$|\$|USD\b|£"


def money(number: str, coin: str, scale: str = "") -> str:
    n, dec = parts(number)
    one, many = COINS[coin]
    if n > 999_999_999_999:
        return f"{number} {many}"
    if scale:
        size = words(n, True) if not dec.strip("0") else f"{words(n)} coma {decimals(dec)}"
        big = "millones" if n != 1 or dec.strip("0") else "millón"
        return f"{size} {big} de {many}"
    if len(dec) == 2 and not n and dec != "00" and coin != "£":
        return f"{words(int(dec), True)} {'céntimo' if one == 'euro' else 'centavo'}{'' if int(dec) == 1 else 's'}"
    if len(dec) == 2:
        cents = "" if dec == "00" else f" con {words(int(dec))}"
    elif dec.strip("0"):
        return f"{words(n)} coma {decimals(dec)} {many}"
    else:
        cents = ""
    size = words(n, True)
    if one == "libra":  # la única moneda femenina de la lista
        size = (
            re.sub(r"\bun$", "una", size)
            .replace("veintiún", "veintiuna")
            .replace("cientos", "cientas")
            .replace("quinientos", "quinientas")
        )
    link = " de" if n and n % 1_000_000 == 0 else ""
    return f"{size}{link} {one if n == 1 else many}{cents}"


UNITS = {
    "km/h": ("kilómetro por hora", "kilómetros por hora"),
    "m/s": ("metro por segundo", "metros por segundo"),
    "km²": ("kilómetro cuadrado", "kilómetros cuadrados"),
    "km2": ("kilómetro cuadrado", "kilómetros cuadrados"),
    "m²": ("metro cuadrado", "metros cuadrados"),
    "m2": ("metro cuadrado", "metros cuadrados"),
    "cm²": ("centímetro cuadrado", "centímetros cuadrados"),
    "m³": ("metro cúbico", "metros cúbicos"),
    "m3": ("metro cúbico", "metros cúbicos"),
    "km": ("kilómetro", "kilómetros"),
    "cm": ("centímetro", "centímetros"),
    "mm": ("milímetro", "milímetros"),
    "m": ("metro", "metros"),
    "kg": ("kilo", "kilos"),
    "mg": ("miligramo", "miligramos"),
    "g": ("gramo", "gramos"),
    "ml": ("mililitro", "mililitros"),
    "cl": ("centilitro", "centilitros"),
    "l": ("litro", "litros"),
    "ha": ("hectárea", "hectáreas"),
    "kWh": ("kilovatio hora", "kilovatios hora"),
    "kW": ("kilovatio", "kilovatios"),
    "MW": ("megavatio", "megavatios"),
    "GB": ("giga", "gigas"),
    "MB": ("mega", "megas"),
    "TB": ("tera", "teras"),
    "min": ("minuto", "minutos"),
    "h": ("hora", "horas"),
}
UNIT = re.compile(rf"(?<![\w.,])({NUMBER})\s?({'|'.join(sorted(map(re.escape, UNITS), key=len, reverse=True))})(?![\w²³/])")

# Lo que sigue se cambia solo donde no puede ser otra cosa. La mayúscula inicial se conserva.
SHORT = [
    (r"\barts\.\s?(?=\d)", "artículos "),
    (r"\bart\.\s?(?=\d)", "artículo "),
    (r"\bp[áa]rrs\.\s?(?=\d)", "párrafos "),
    (r"\bp[áa]rr\.\s?(?=\d)", "párrafo "),
    (r"\b(?:p[áa]gs|pp)\.\s?(?=\d)", "páginas "),
    (r"\b(?:p[áa]g|p)\.\s?(?=\d)", "página "),
    (r"\b(?:n[úu]ms\.|n\.?[ºo]s)\s?(?=\d)", "números "),
    (r"\b(?:n[úu]m\.|n\.\s?[ºo°]|n[º°])\s?(?=\d)", "número "),
    (r"\bcaps\.\s?(?=\d|(?-i:[IVXLC]+)\b)", "capítulos "),
    (r"\bcap\.\s?(?=\d|(?-i:[IVXLC]+)\b)", "capítulo "),
    (r"\bvol\.\s?(?=\d|(?-i:[IVXLC]+)\b)", "volumen "),
    (r"\bfigs\.\s?(?=\d)", "figuras "),
    (r"\bfig\.\s?(?=\d)", "figura "),
    (r"\bapdo\.\s?(?=\d)", "apartado "),
    (r"\btel(?:[ée]f)?\.\s?:?\s?(?=\d|\+)", "teléfono "),
    (r"\bss\.\s?(?=(?-i:[IVXLC]+)\b)", "siglos "),
    (r"\bs\.\s?(?=(?-i:[IVXLC]+)\b)", "siglo "),
    (r"\by\sss\.", "y siguientes"),
    (r"\bavda\.\s?", "avenida "),
    (r"\bc/\s?(?=[A-ZÁÉÍÓÚÑ])", "calle "),
    (r"\bsres\.\s?", "señores "),
    (r"\bsras\.\s?", "señoras "),
    (r"\bsrta\.\s?", "señorita "),
    (r"\bsra\.\s?", "señora "),
    (r"\bsr\.\s?", "señor "),
    (r"\bdres\.\s?", "doctores "),
    (r"\bdra\.\s?", "doctora "),
    (r"\bdr\.\s?", "doctor "),
    (r"\b(?:dña\.|d\.ª)\s?", "doña "),
    (r"\bprofa\.\s?", "profesora "),
    (r"\bprof\.\s?", "profesor "),
    (r"\b[uv]ds\.", "ustedes"),
    (r"\b[uv]d\.", "usted"),
    (r"\bexcmo\.", "excelentísimo"),
    (r"\bexcma\.", "excelentísima"),
    (r"\bilmo\.", "ilustrísimo"),
    (r"\bilma\.", "ilustrísima"),
    (r"\bp\.\s?ej\.", "por ejemplo"),
    (r"\baprox\.", "aproximadamente"),
    (r"(?<!\d)(?<!\d\s)\bm[áa]x\.", "máximo"),
    (r"(?<!\d)(?<!\d\s)\bm[íi]n\.", "mínimo"),
    (r"\bop\.\s?cit\.", "obra citada"),
    (r"\bvs\.?(?=\s)", "contra"),
    (r"\ba\.\s?C\.", "antes de Cristo"),
    (r"\bd\.\s?C\.", "después de Cristo"),
    (r"\bEE\.?\s?UU\b\.?", "Estados Unidos"),
    (r"\bJJ\.?\s?OO\b\.?", "Juegos Olímpicos"),
    (r"\bCC\.?\s?AA\b\.?", "comunidades autónomas"),
    (r"\bFF\.?\s?AA\b\.?", "Fuerzas Armadas"),
    (r"\bRR\.?\s?HH\b\.?", "recursos humanos"),
    (r"\bSS\.\s?MM\.", "Sus Majestades"),
    (r"\bS\.\s?M\.", "Su Majestad"),
]
# Las siglas y «a. C.» distinguen mayúsculas.
SHORT_RE = [(re.compile("(?<!-)" + p, 0 if re.search(r"[A-Z]{2}|[SC]\\\.", p) and "ÁÉ" not in p else re.I), r) for p, r in SHORT]

ORDINALS = ["-", "primer", "segund", "tercer", "cuart", "quint", "sext", "séptim", "octav", "noven", "décim"]
SIGNS = {"±": " más menos ", "×": " por ", "÷": " entre ", "≈": " aproximadamente ", "≥": " mayor o igual que ", "≤": " menor o igual que ", "‰": " por mil", "&": " y "}  # fmt: skip


ROMAN = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100}


def roman(s: str) -> int:
    v = [ROMAN[c] for c in s]
    return sum(-a if a < b else a for a, b in zip(v, [*v[1:], 0], strict=True))


def thousands(m: re.Match) -> str:
    n = int(m[0].replace(".", ""))
    return words(n) if 1_000_000 <= n < 1_000_000_000_000 else str(n)


def numeral(m: re.Match) -> str:
    """«Capítulo IV» se dice «capítulo cuarto», y «siglo XVI», «siglo dieciséis»."""
    n = roman(m[2])
    if n > 10:
        return f"{m[1]} {words(n)}"
    return f"{m[1]} {ORDINALS[n]}{'a' if re.match('parte|secci', m[1], re.I) else 'o'}"


def spanish(t: str) -> str:
    def short(new: str):
        def sub(m: re.Match) -> str:
            old = m[0]
            text = new[0].upper() + new[1:] if old[0].isupper() else new
            if not old.endswith(".") or new.endswith(" "):
                return text
            # El punto de la abreviatura también cerraba la frase, salvo en «S. M. Felipe».
            after = m.string[m.end() :]
            title = new.startswith(("Su", "excel", "ilus"))
            closes = not after.strip() or (not title and re.match(r"\s+[A-ZÁÉÍÓÚÑ¿¡«“]", after))
            return text + "." if closes else text

        return sub

    # 3 000 000, como lo escribe la Unión Europea. En una tabla, «100 250» son dos números.
    t = re.sub(
        rf"(?<![\d.,])\d{{1,3}}(?:[ \u00a0\u202f]\d{{3}})+(?![ \u00a0\u202f]?\d|\w)(\s?(?:{COIN}))?",
        lambda m: re.sub(r"\s", "", m[0]) if m[1] or re.search(r"000$|[\u00a0\u202f]", m[0]) else m[0],
        t,
    )
    for rx, new in SHORT_RE:
        t = rx.sub(short(new), t)
    t = re.sub(r"\betc\.(?=\s*$|\s+[A-ZÁÉÍÓÚÑ¿¡«“])", "etcétera.", t)
    t = re.sub(r"\betc\.", "etcétera", t)
    # «D. Juan», pero no la inicial de «Philip D. Murphy».
    t = re.sub(
        r"(\S+\s+|^|[(«“])D\.\s(?=[A-ZÁÉÍÓÚÑ][a-záéíóúñ])",
        lambda m: m[0] if re.match(r"[A-ZÁÉÍÓÚÑ][\w.]*\s", m[1]) else m[1] + "don ",
        t,
    )

    t = re.sub(rf"({NUMBER})\s?(M|MM|millones de)\s?({COIN})", lambda m: money(m[1], m[3], "M"), t)
    t = re.sub(rf"({COIN})\s?({NUMBER})\s(millones|millón)\b", lambda m: money(m[2], m[1], "M"), t)
    t = re.sub(
        rf"({COIN})\s?({NUMBER})\s(mil(?:\smillones)?)\b",
        lambda m: f"{m[2]} {m[3]} {'de ' if ' ' in m[3] else ''}{COINS[m[1]][1]}",
        t,
    )
    t = re.sub(rf"({NUMBER})\s?({COIN})(?!\d)", lambda m: money(m[1], m[2]), t)
    t = re.sub(rf"({COIN})\s?({NUMBER})", lambda m: money(m[2], m[1]), t)

    # Temperaturas y números negativos.
    t = re.sub(r"(?<![\w)])−\s?(?=\d)", "menos ", t)
    t = re.sub(r"(?<![\w)])[-–]\s?(?=\d+(?:[.,]\d+)?\s?[°º]\s?C?\b)", "menos ", t)
    t = re.sub(r"\b1\s?[°º]\s?C\b", "un grado", t)
    t = re.sub(r"(?<=\d)\s?[°º]\s?C\b", " grados", t)
    t = re.sub(r"(?<=\d)\s?°\s?F\b", " grados Fahrenheit", t)
    t = re.sub(r"(?<=\d)\s?°(?!\w)", " grados", t)

    def unit(m: re.Match) -> str:
        one, many = UNITS[m[2]]
        if m[1] == "1":
            return f"{'una' if one in ('hora', 'hectárea') else 'un'} {one}"
        return f"{m[1]} {many}"

    t = UNIT.sub(unit, t)

    def ordinal(m: re.Match) -> str:
        n, end = int(m[1]), m[2]
        if not 1 <= n <= 10:
            return m[0]
        if end == "er":
            return ORDINALS[n] if n in (1, 3) else m[0]
        return ORDINALS[n] + ("a" if end == "ª" else "o")

    t = re.sub(r"(?<![\d.])\b(\d{1,2})\.?(º|ª|er\b)(?!\w)", ordinal, t)
    t = re.sub(
        r"\b(siglos?|cap[íi]tulo|t[íi]tulo|tomo|libro|canto|volumen|acto|parte|secci[óo]n)\s((?-i:[IVXLC]+))\b(?!\.?(?-i:[A-Z]))",
        numeral,
        t,
        flags=re.I,
    )
    # Alfonso XIII, Luis XVI, «del XV al XVIII». Hasta el diez decide el sexo del rey, y eso lo sabe mejor el motor.
    t = re.sub(r"\bX{1,3}(?:IX|IV|V?I{0,3})\b(?!\.?[A-Z])", lambda m: words(roman(m[0])) if roman(m[0]) > 10 else m[0], t)
    # Con el punto de los miles, a veces lee otra cifra.
    t = re.sub(r"(?<![\d.,])\d{1,3}(?:\.\d{3})+(?![\d.]*\d)", thousands, t)
    for sign, new in SIGNS.items():
        t = t.replace(sign, new)
    return t


ENGLISH = [
    (r"\bNo\.\s?(?=\d)", "number "),
    (r"\bFigs\.\s?(?=\d)", "Figures "),
    (r"\bFig\.\s?(?=\d)", "Figure "),
    (r"\bEqs?\.\s?(?=[\d(])", "Equation "),
    (r"\bSecs?\.\s?(?=\d)", "Section "),
    (r"\bpp\.\s?(?=\d)", "pages "),
    (r"\bp\.\s?(?=\d)", "page "),
    (r"\be\.\s?g\.,?", "for example,"),
    (r"\bi\.\s?e\.,?", "that is,"),
    (r"\bvs\.?(?=\s)", "versus"),
    (r"\bet al\.", "and others"),
    (r"\bw\.r\.t\.", "with respect to"),
]
ENGLISH_RE = [(re.compile(p), r) for p, r in ENGLISH]

ONES = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
    "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
]  # fmt: skip
TENTHS = ["-", "-", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December"
KINGS = (
    "Alexander|Alfonso|Benedict|Catherine|Charles|Clement|Edward|Elizabeth|Ferdinand|Francis|Frederick|George|Gregory|Henry|Innocent|"
    "James|John|John Paul|Leo|Louis|Mary|Napoleon|Nicholas|Paul|Peter|Philip|Pius|Richard|Urban|William"
)
PLACES = {
    "one": "first",
    "two": "second",
    "three": "third",
    "five": "fifth",
    "eight": "eighth",
    "nine": "ninth",
    "twelve": "twelfth",
}


def small(n: int) -> str:
    """Hasta cien, en inglés."""
    if n < 20:
        return ONES[n]
    return TENTHS[n // 10] + (f"-{ONES[n % 10]}" if n % 10 else "")


def place(n: int) -> str:
    head, dash, last = small(n).rpartition("-")
    last = PLACES.get(last) or (last[:-1] + "ieth" if last.endswith("y") else last + "th")
    return head + dash + last


def year(n: int) -> str:
    """1531 es «fifteen thirty-one». Con las cifras, el motor grande inventa palabras."""
    century, rest = divmod(n, 100)
    if century == 20 and rest < 10:
        return "two thousand" + (f" and {ONES[rest]}" if rest else "")
    if not rest:
        return f"{small(century)} hundred"
    return f"{small(century)} {'oh ' if rest < 10 else ''}{small(rest)}"


def english(t: str) -> str:
    for rx, new in ENGLISH_RE:
        t = rx.sub(new, t)
    year_ = r"(1[1-9]\d\d|20\d\d)(?![\d.,]*\d)"
    t = re.sub(rf"\b((?:{MONTHS})(?:\s\d{{1,2}}(?:st|nd|rd|th)?)?,?\s){year_}", lambda m: m[1] + year(int(m[2])), t)
    t = re.sub(
        rf"\b((?:[Ii]n|[Ss]ince|[Uu]ntil|[Ss]pring of|[Yy]ear)\s){year_}(?=\s?[,.;:)]|\s[a-z]|$)",
        lambda m: m[1] + year(int(m[2])),
        t,
    )
    t = re.sub(rf"\b({KINGS})\s([IVX]+)\b(?!\.\s?[A-Z])", lambda m: f"{m[1]} the {place(roman(m[2]))}", t)
    t = re.sub(
        r"\b(chapter|part|book|section|act|scene|volume|canto|world war|appendix)\s((?-i:[IVXL]+))\b(?!\.?(?-i:[A-Z]))",
        lambda m: m[0] if m[2] == "I" and m[1][0].islower() else f"{m[1]} {small(roman(m[2]))}",
        t,
        flags=re.I,
    )
    t = re.sub(r"£\s?(\d[\d,]*(?:\.\d+)?)(?!\s?(?:m|bn|k|million|billion)\b)", r"\1 pounds", t)
    t = re.sub(r"€\s?(\d[\d,]*(?:\.\d+)?)(?!\s?(?:m|bn|k|million|billion)\b)", r"\1 euros", t)
    t = re.sub(r"(?<![\w)])−\s?(?=\d)", "minus ", t)
    t = re.sub(r"(?<=\d)\s?[°º]\s?C\b", " degrees Celsius", t)
    return re.sub(r"(?<=\d)\s?°\s?F\b", " degrees Fahrenheit", t)


# Correos y páginas web: «ana.gil@uni.es», «www.aedo.es/guia».
ADDRESS = re.compile(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\b(?:https?://|www\.)[\w-]+(?:\.[\w-]+)+(?:/[\w./-]*[\w/])?", re.I)
ADDRESS_SIGNS = {
    "es": {"@": "arroba", ".": "punto", "-": "guion", "_": "guion bajo", "/": "barra", "+": "más"},
    "en": {"@": "at", ".": "dot", "-": "dash", "_": "underscore", "/": "slash", "+": "plus"},
}


def spell(address: str, lang: str) -> str:
    said = re.sub(r"^https?://(?:www\.)?|^www\.|/$", "", address, flags=re.I)
    return re.sub(r"[@.\-_/+]", lambda m: f" {ADDRESS_SIGNS[lang][m[0]]} ", said).strip()


# Las palabras griegas de un ensayo: los motores leen λόγος como «locos», y «lógos» lo dicen bien.
GREEK = re.compile(r"(?<![^\W\d_])[\u0370-\u03ff\u1f00-\u1fff][\u0370-\u03ff\u1f00-\u1fff\u0300-\u036f]*(?![^\W\d_])")
LATIN = "a b g d e z e t i k l m n x o p r s s t i f j ps o"
LETTERS = dict(zip("αβγδεζηθικλμνξοπρσςτυφχψω", LATIN.split(), strict=True))
LETTER_NAMES = {
    "es": "alfa beta gamma delta épsilon zeta eta teta iota kappa lambda mu nu xi ómicron pi ro sigma sigma tau ípsilon fi ji psi omega",
    "en": "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma sigma tau upsilon phi chi psi omega",
}


def greek(word: str, lang: str) -> str:
    bare = unicodedata.normalize("NFD", word)
    letters = [c for c in bare if c.lower() in LETTERS]
    if len(letters) == 1 and len(word) == 1:
        names = LETTER_NAMES.get(lang)
        return names.split()["".join(LETTERS).index(word.lower())] if names else word
    english_ = lang == "en"
    out: list[str] = []
    before = ""
    for i, c in enumerate(bare):
        low = c.lower()
        if low not in LETTERS:
            # Acentos agudo, grave y circunflejo: los tres marcan la sílaba fuerte.
            if c in "\u0301\u0300\u0342" and not english_ and out and out[-1][-1:].lower() in "aeiou":
                out[-1] += "\u0301"
            elif c == "\u0314" and english_ and len(out) <= 2:
                out.insert(0, "H" if word[0].isupper() else "h")
                if len(out) > 1 and out[0] == "H":
                    out[1] = out[1].lower()
            continue
        new = LETTERS[low]
        if low == "υ":
            new = "u" if before in ("α", "ε", "ο") else "y" if english_ else "i"
            if before == "ο":
                out.pop()
        elif low == "γ" and i + 1 < len(bare) and bare[i + 1].lower() in "γκχξ":
            new = "n"
        elif low == "γ" and i + 1 < len(bare) and bare[i + 1].lower() in "εηιυ":
            new = {"es": "gu", "fr": "gu", "pt": "gu", "it": "gh"}.get(lang, new)
        elif english_:
            new = {"θ": "th", "χ": "ch", "φ": "ph"}.get(low, new)
        out.append(new.capitalize() if c.isupper() else new)
        before = low
    return unicodedata.normalize("NFC", "".join(out))


def symbols(t: str, lang: str) -> str:
    """10 Ω son ohmios, y en «2π» y «β2» la letra va aparte."""
    t = re.sub(r"(?<=\d)(\s?[kM]?)[Ω\u2126](?!\w)", rf"\1{'ohmios' if lang == 'es' else 'ohm'}", t)
    return re.sub(r"(?<=\d)(?=[α-ω](?!\w))|(?<![^\W\d_][α-ω])(?<=[α-ω])(?=\d)", " ", t)


# «IV.» o «IV. El faro», al empezar un capítulo. «I. Newton» es una persona: una sola letra solo vale si está sola.
NUMERAL = r"(?=[IVXL])(?:XL|L?X{0,3})(?:IX|IV|V?I{0,3})"
HEADING = re.compile(
    rf"^\s*(?:(?!L\b)({NUMERAL})\.?\s*$|(?=[IVXL]{{2}})({NUMERAL})(?:\.[-–—]?|\s?[-–—:])\s+(?=[¿¡«“\"]?[A-ZÁÉÍÓÚÜÑ]))"
)


def heading(text: str, lang: str) -> str:
    m = HEADING.match(text)
    if not m:
        return text
    n = roman(m[1] or m[2])
    return f"{words(n) if lang == 'es' else small(n)}. {text[m.end() :]}".strip()


def aloud(text: str, lang: str) -> str:
    """El texto tal como lo diría una persona. En los idiomas que no conoce, lo deja igual."""
    base = lang.lower().split("-")[0]
    if base in ADDRESS_SIGNS:
        text = heading(ADDRESS.sub(lambda m: spell(m[0], base), text), base)
    if base == "es":
        text = spanish(text)
    elif base == "en":
        text = english(text)
    if base in ("es", "en", "fr", "it", "pt", "de"):
        text = GREEK.sub(lambda m: greek(m[0], base), symbols(text, base))
    return re.sub(r"\s+", " ", text).strip()
