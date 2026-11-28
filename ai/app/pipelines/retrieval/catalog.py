import re
import unicodedata

# Small, versioned vocabulary used only to identify comparable attributes.
ALIASES = {
    "điện áp": ("điện áp nguồn", "điện áp đầu vào", "supply voltage", "input voltage", "voltage"),
    "chiều dài": ("length",),
    "tần số": ("frequency",),
    "bảo hành": ("thời hạn bảo hành", "warranty"),
    "số kênh": ("channels", "channel count"),
    "khối lượng": ("trọng lượng", "weight"),
    "giao diện": ("cổng kết nối", "interface"),
}


def normalize_text(value: str) -> str:
    return " ".join(unicodedata.normalize("NFC", value).casefold().split())


ALIASED = {
    alias: key for key, aliases in ALIASES.items() for alias in aliases
}


def attribute_key(value: str) -> str:
    normalized = normalize_text(value).strip(" :-")
    normalized = re.sub(r"^(?:bắt buộc|yêu cầu|phải có|required)\s+", "", normalized)
    return ALIASED.get(normalized, normalized)
