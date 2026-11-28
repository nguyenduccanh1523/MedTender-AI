import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.pipelines.matching.engine import match_batch
from app.pipelines.matching.models import Batch

fixtures = json.loads((Path(__file__).parent / "fixtures/matching_gold.json").read_text())


def batch_data(fixture):
    def spec(index, actual, state):
        return {"id": f"s{index}", "key": fixture.get("key", "Length"),
                "value": actual[0], "unit": actual[1], "sourceState": state}

    return {
        "candidates": [{"id": "v1", "specs": [
            spec(1, fixture["actual"], fixture.get("state", "VERIFIED")),
            *([spec(2, fixture["extra"], "VERIFIED")] if "extra" in fixture else []),
        ]}],
        "pairs": [{
            "candidate": "v1", "position": 1,
            "requirementGrounded": fixture.get("grounded", True), "requirementLowOcr": False,
            "rule": {"logic": "SINGLE", "mandatory": True, "flags": [], "conditions": [{
                "attribute": fixture.get("key", "Bắt buộc chiều dài"),
                "operator": fixture.get("operator", "GTE"), "expected": fixture["expected"][0],
                "unit": fixture["expected"][1], "qualifiers": fixture.get("qualifiers", ""),
            }]},
        }],
    }


@pytest.mark.parametrize("fixture", fixtures, ids=[fixture["name"] for fixture in fixtures])
def test_labelled_matching_benchmark(fixture):
    result = match_batch(Batch.model_validate(batch_data(fixture))).results[0]
    assert (result.status, result.reason) == (fixture["status"], fixture["reason"])
    if "comparison" in fixture:
        assert result.trace[0].comparison == fixture["comparison"]
        assert result.trace[0].specIds == ["s1"]


def test_logic_and_candidate_isolation():
    data = batch_data(fixtures[0])
    pair = data["pairs"][0]
    first = pair["rule"]["conditions"][0]
    pair["rule"]["conditions"].append({**first, "expected": "50"})
    pair["rule"]["logic"] = "OR"
    assert match_batch(Batch.model_validate(data)).results[0].status == "PASS"
    pair["rule"]["logic"] = "AND"
    assert match_batch(Batch.model_validate(data)).results[0].status == "FAIL"
    data["candidates"].append({"id": "v2", "specs": []})
    data["pairs"].append({**pair, "position": 2, "candidate": "v2"})
    assert [result.status for result in match_batch(Batch.model_validate(data)).results] == ["FAIL", "UNKNOWN"]


def test_endpoint_requires_internal_token_and_unique_pair(monkeypatch):
    token = "a" * 48
    monkeypatch.setenv("DOCUMENT_PARSER_TOKEN", token)
    client = TestClient(app)
    data = batch_data(fixtures[0])
    route = "/internal/v1/matching/evaluate"
    assert client.post(route, json=data).status_code == 401
    authorized = {"Authorization": f"Bearer {token}"}
    assert client.post(route, json=data, headers=authorized).json()["results"][0]["status"] == "PASS"
    data["pairs"] *= 2
    assert client.post(route, json=data, headers=authorized).status_code == 422
