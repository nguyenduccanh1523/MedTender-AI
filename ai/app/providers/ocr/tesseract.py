import os
from collections import defaultdict

import pytesseract
from PIL import Image
from pytesseract import Output

from app.pipelines.documents.models import ParseError


def read_lines(image: Image.Image):
    try:
        result = pytesseract.image_to_data(
            image, lang=os.getenv("OCR_LANGS", "vie+eng"), output_type=Output.DICT, timeout=12,
        )
    except (pytesseract.TesseractNotFoundError, pytesseract.TesseractError) as exc:
        raise ParseError("OCR_UNAVAILABLE") from exc
    except RuntimeError as exc:
        raise ParseError("OCR_TIMEOUT") from exc

    lines = defaultdict(list)
    confidences = []
    for idx, raw in enumerate(result["text"]):
        text = raw.strip()
        confidence = float(result["conf"][idx])
        if not text or confidence < 0:
            continue
        key = tuple(result[field][idx] for field in ("block_num", "par_num", "line_num"))
        x, y, width, height = (result[k][idx] for k in ("left", "top", "width", "height"))
        lines[key].append((text, x, y, x + width, y + height))
        confidences.append(confidence)

    blocks = []
    for words in lines.values():
        bounds = (
            min(w[1] for w in words) / image.width,
            min(w[2] for w in words) / image.height,
            max(w[3] for w in words) / image.width,
            max(w[4] for w in words) / image.height,
        )
        blocks.append((" ".join(w[0] for w in words), bounds))
    return blocks, not confidences or sum(confidences) / len(confidences) < 70
