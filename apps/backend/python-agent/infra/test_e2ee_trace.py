"""Tests for infra/e2ee_trace.py. Run: python -m unittest infra.test_e2ee_trace (from python-agent/)."""
import logging
import unittest

from infra.e2ee_trace import _format, trace_call_e2ee


class FormatTest(unittest.TestCase):
    def test_simple_values_unchanged(self):
        self.assertEqual(_format("google"), "google")
        self.assertEqual(_format(3), "3")

    def test_booleans_lowercase(self):
        self.assertEqual(_format(True), "true")
        self.assertEqual(_format(False), "false")

    def test_whitespace_and_quotes_are_quoted(self):
        self.assertEqual(_format("a b"), '"a b"')
        self.assertEqual(_format("x\nstep=fake"), '"x\\nstep=fake"')
        self.assertEqual(_format('say "hi"'), '"say \\"hi\\""')


class TraceTest(unittest.TestCase):
    def trace(self, *args, **kwargs):
        with self.assertLogs("call_e2ee_trace", level="INFO") as logs:
            trace_call_e2ee(*args, **kwargs)
        return logs

    def test_line_format(self):
        logs = self.trace("room-1", "stt.provider_selected", provider="google", shadow_provider=None, encrypted=True)
        self.assertEqual(
            logs.records[0].getMessage(),
            "[room-1] call_e2ee_trace step=stt.provider_selected status=ok component=agent provider=google encrypted=true",
        )

    def test_failed_is_warning(self):
        logs = self.trace("room-1", "agent.key_opened", "failed")
        self.assertEqual(logs.records[0].levelno, logging.WARNING)

    def test_id_and_step_cannot_break_the_line(self):
        logs = self.trace("x\n[y] call_e2ee_trace", "a b", "ok")
        self.assertEqual(logs.records[0].getMessage(), "[unknown] call_e2ee_trace step=invalid_step status=ok component=agent")
        logs = self.trace(None, "agent.room_joined")
        self.assertTrue(logs.records[0].getMessage().startswith("[unknown] "))


if __name__ == "__main__":
    unittest.main()
