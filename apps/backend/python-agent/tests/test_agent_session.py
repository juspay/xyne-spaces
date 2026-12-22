"""The token `/session` gives goes with every later request to the backend about the call."""
from domain.call_context import CallContext


def test_tools_get_the_session_token():
    context = CallContext(call_id="room-1", safe_call_id="room-1", session_token="token-1")
    assert context.to_room_context()["session_token"] == "token-1"
