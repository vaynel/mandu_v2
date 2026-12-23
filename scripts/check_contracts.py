# /// script
# requires-python = ">=3.10"
# dependencies = ["jsonschema[format]>=4.18,<5"]
# ///
"""Check the Mandu v1 examples and message constraints with uv run scripts/check_contracts.py.

With --verdicts, read a JSON array of messages from stdin and print whether each one is valid.
packages/contracts compares those verdicts with its generated TypeScript validator.
"""

import json
import sys
import unittest
from copy import deepcopy
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

CONTRACTS = Path(__file__).resolve().parents[1] / "docs" / "contracts"


def read_json(name):
    return json.loads((CONTRACTS / name).read_text(encoding="utf-8"))


def build_validator():
    schema = read_json("mandu-v1.schema.json")
    Draft202012Validator.check_schema(schema)
    checker = FormatChecker()
    if checker.conforms("invalid", "date-time"):
        raise RuntimeError("Date-time checker missing. Run uv run scripts/check_contracts.py")
    return Draft202012Validator(schema, format_checker=checker)


def matches_termination(report):
    """Check the minimum evidence for reassignment across two schema-valid messages."""
    result = report["response"]["result"]
    return not result["reassignable"] or (
        result["accepted"] and report["request"]["params"]["status"] == "confirmed"
    )


def matches_review(check, submission):
    """Compare the two example messages. Live permissions and replay protection need a server."""
    request = check["request"]
    result = check["response"]["result"]
    params = submission["params"]
    return (
        result["verdict"] == "pass"
        and result["checkId"] == params["checkId"]
        and request["scope"] == submission["scope"]
        and request["contextVersion"] == submission["contextVersion"]
        and request["params"]["action"] == "review"
        and request["params"]["target"] == {
            "kind": "artifact",
            "ref": params["artifactId"],
            "version": params["artifactVersion"],
        }
        and result["version"] == submission["update"]["expectedVersion"]
        and request["update"]["operationId"] != submission["update"]["operationId"]
    )


class ContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.validator = build_validator()

    def setUp(self):
        self.check = read_json("check-context.example.json")
        self.review = read_json("submit-review.example.json")
        self.report = read_json("report-termination.example.json")

    def test_examples(self):
        for example in (self.check, self.review, self.report):
            for kind, key in (("request", "request"), ("success", "response")):
                message = example[key]
                self.assertEqual(message["kind"], kind)
                self.assertEqual(message["action"], example["request"]["action"])
                self.assertTrue(self.validator.is_valid(message), message)
        self.assertTrue(matches_review(self.check, self.review["request"]))
        self.assertTrue(matches_termination(self.report))
        self.assertTrue(self.report["response"]["result"]["accepted"])
        self.assertFalse(self.report["response"]["result"]["reassignable"])

    def test_unconfirmed_time(self):
        report = self.report["request"]
        params = report["params"]
        for status in ("failed", "unknown"):
            params["status"] = status
            self.assertTrue(self.validator.is_valid(report))
            for bad_time in (None, "yesterday"):
                bad = deepcopy(report)
                if bad_time is None:
                    del bad["params"]["observedAt"]
                else:
                    bad["params"]["observedAt"] = bad_time
                self.assertFalse(self.validator.is_valid(bad))
            params["terminatedAt"] = params["observedAt"]
            self.assertFalse(self.validator.is_valid(report))
            del params["terminatedAt"]

    def test_confirmed_evidence(self):
        report = self.report["request"]
        params = report["params"]
        params.update(status="confirmed", childrenTerminated="confirmed",
                      evidence={"method": "exit_code", "detail": "Process exited", "exitCode": 0})
        self.assertFalse(self.validator.is_valid(report))
        params["terminatedAt"] = params.pop("observedAt")
        for code in (0, 1, None, "0"):
            params["evidence"]["exitCode"] = code
            self.assertEqual(self.validator.is_valid(report), type(code) is int)
        del params["evidence"]["exitCode"]
        self.assertFalse(self.validator.is_valid(report))
        params["evidence"]["method"] = "watcher"
        self.assertTrue(self.validator.is_valid(report))
        for children in ("remaining", "unknown"):
            params["childrenTerminated"] = children
            self.assertFalse(self.validator.is_valid(report))

    def test_receipt_is_not_permission(self):
        response = self.report["response"]
        for accepted in (True, False):
            for reassignable in (True, False):
                response["result"].update(accepted=accepted, reassignable=reassignable)
                self.assertEqual(self.validator.is_valid(response), accepted or not reassignable)

    def test_reassignment_needs_confirmed_report(self):
        params = self.report["request"]["params"]
        result = self.report["response"]["result"]
        for status in ("unknown", "failed", "confirmed"):
            params["status"] = status
            if status == "confirmed":
                params["childrenTerminated"] = "confirmed"
                params["terminatedAt"] = params.pop("observedAt")
                params["evidence"]["detail"] = "감시 프로세스가 전체 작업 종료 확인"
            self.assertTrue(self.validator.is_valid(self.report["request"]))
            for allowed in (True, False):
                result["reassignable"] = allowed
                self.assertTrue(self.validator.is_valid(self.report["response"]))
                self.assertEqual(matches_termination(self.report), not allowed or status == "confirmed")

    def test_check_reference_only_on_pass(self):
        response = self.check["response"]
        check_id = response["result"]["checkId"]
        for verdict in ("pass", "human", "reread", "handoff"):
            result = response["result"]
            result.update(verdict=verdict, checkId=check_id)
            self.assertEqual(self.validator.is_valid(response), verdict == "pass")
            del result["checkId"]
            self.assertEqual(self.validator.is_valid(response), verdict != "pass")

    def test_review_requires_artifact_and_check_id(self):
        request = self.check["request"]
        for key, value in (("kind", "file"), ("ref", "other"), ("version", "3")):
            bad = deepcopy(request)
            bad["params"]["target"][key] = value
            self.assertFalse(self.validator.is_valid(bad))
        submission = self.review["request"]
        del submission["params"]["checkId"]
        self.assertFalse(self.validator.is_valid(submission))

    def test_mismatched_review_examples(self):
        other = self.review["response"]["result"]["reviewId"]
        for section, field, value in (
            ("scope", "sessionId", other),
            ("scope", "stepId", other),
            ("scope", "taskId", other),
            ("params", "checkId", other),
            ("params", "artifactId", other),
            ("params", "artifactVersion", 4),
            ("update", "expectedVersion", 7),
            (None, "contextVersion", 5),
        ):
            with self.subTest(field=field):
                changed = deepcopy(self.review["request"])
                target = changed[section] if section else changed
                target[field] = value
                self.assertTrue(self.validator.is_valid(changed))
                self.assertFalse(matches_review(self.check, changed))


if __name__ == "__main__":
    if sys.argv[1:] == ["--verdicts"]:
        validator = build_validator()
        json.dump([validator.is_valid(message) for message in json.load(sys.stdin)], sys.stdout)
    else:
        unittest.main(verbosity=2)
