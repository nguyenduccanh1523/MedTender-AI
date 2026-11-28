import json
import resource
import sys
from pathlib import Path

from app.pipelines.documents.parser import failure_code, parse, render_page


def main():
    operation, input_file, output_file, argument = sys.argv[1:]
    output = Path(output_file)
    resource.setrlimit(resource.RLIMIT_CPU, (95, 96))
    if sys.platform.startswith("linux"):
        cap = 768 * 1024**2
        resource.setrlimit(resource.RLIMIT_AS, (cap, cap))
    try:
        if operation == "render":
            render_page(Path(input_file), int(argument), output)
        else:
            output.write_text(parse(Path(input_file), argument).model_dump_json(), encoding="utf-8")
    except Exception as exc:  # noqa: BLE001 - isolate parser errors at the process boundary
        print(json.dumps({"code": failure_code(exc)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
