import asyncio
import json
import re

import anyio
import pytest
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from conftest import AUTH_HEADERS, TEST_SHARED_SECRET

import llm_service
import server
from agents.orchestrator import OrchestratorAgent


def recv_raw(ws, timeout=5.0):
    """receive_json with a timeout so a regression fails instead of hanging the suite."""
    async def _receive():
        with anyio.fail_after(timeout):
            return await ws._send_rx.receive()

    message = ws.portal.call(_receive)
    assert message["type"] == "websocket.send", message
    return json.loads(message["text"])


def recv(ws, timeout=5.0):
    """The next reply, skipping streamed response_chunk events.

    These tests are about final replies -- ordering, isolation, concurrency. Chunks are progress for
    the same request and are checked separately in test_chat_reply_streams_before_the_final_response.
    """
    while True:
        message = recv_raw(ws, timeout)
        if message.get("event") != "response_chunk":
            return message


def user_msg(session_id, request_id, text):
    return {"requestId": request_id, "sessionId": session_id, "method": "handle_user_message",
            "params": {"message": text, "context": {"userId": "u1"}}}


async def fake_generate(prompt, generation_config_override=None, max_tokens=None, timeout=None, on_delta=None):
    if isinstance(prompt, str):  # routing / classification prompts
        return "CHAT"
    message = re.search(r'USER MESSAGE: (.*)', prompt[-1]["content"]).group(1)
    if "SLOW" in message:
        await asyncio.sleep(0.4)
    text = f"echo:{message}"
    if on_delta is not None:
        await on_delta(text)
    return text


async def fake_generate_json(messages, **kwargs):
    # Brief updates of a new-project chat: the user's message becomes the idea.
    return {"idea": re.search(r"USER'S MESSAGE: (.*)", messages[-1]["content"]).group(1)}


@pytest.fixture
def agent(monkeypatch):
    fresh = OrchestratorAgent()
    monkeypatch.setattr(server, "orchestrator", fresh)
    monkeypatch.setattr(llm_service, "generate", fake_generate)
    monkeypatch.setattr(llm_service, "generate_json", fake_generate_json)
    return fresh


@pytest.fixture
def ws(agent):
    with TestClient(server.app).websocket_connect("/ws", headers=AUTH_HEADERS) as socket:
        yield socket


def test_two_sessions_do_not_share_state(agent, ws):
    ws.send_json(user_msg("A", "r1", "I want to build an app for dogs"))
    ws.send_json(user_msg("B", "r2", "hello from B"))
    replies = {reply["sessionId"]: reply for reply in (recv(ws), recv(ws))}

    assert replies["A"]["requestId"] == "r1"
    assert replies["A"]["data"]["content"] == "echo:I want to build an app for dogs"
    assert replies["B"]["requestId"] == "r2"
    assert replies["B"]["data"]["content"] == "echo:hello from B"
    history_a = agent.sessions["A"]["conversation_history"]
    history_b = agent.sessions["B"]["conversation_history"]
    assert all("B" not in line for line in history_a)
    assert all("dogs" not in line for line in history_b)
    assert "dogs" in agent.sessions["A"]["brief"].idea
    assert agent.sessions["B"]["brief"].idea == "hello from B"


def test_slow_session_does_not_block_other_session(ws):
    ws.send_json(user_msg("A", "slow", "SLOW question"))
    ws.send_json(user_msg("B", "fast", "quick question"))
    first, second = recv(ws), recv(ws)
    assert (first["sessionId"], first["requestId"]) == ("B", "fast")
    assert (second["sessionId"], second["requestId"]) == ("A", "slow")


def test_order_is_preserved_within_a_session(ws):
    ws.send_json(user_msg("A", "1", "SLOW one"))
    ws.send_json(user_msg("A", "2", "two"))
    ws.send_json(user_msg("A", "3", "three"))
    assert [recv(ws)["requestId"] for _ in range(3)] == ["1", "2", "3"]


def test_stateless_requests_do_not_wait_for_the_session_lock(ws):
    ws.send_json(user_msg("A", "chat", "SLOW question"))
    ws.send_json({"requestId": "an", "sessionId": "A", "type": "analytics",
                  "action": "get_team_analytics", "data": {"group_id": "unknown-group"}})
    first = recv(ws)
    assert (first["event"], first["requestId"]) == ("analytics_response", "an")
    assert recv(ws)["requestId"] == "chat"


def test_pipeline_proposals_do_not_wait_for_the_session_lock(ws, monkeypatch):
    proposal = {"project": {"dir": ".", "stack": "static"}, "runtime": None, "install": None, "lint": None,
                "audit": False, "test": None, "build": None,
                "deploy": {"target": "github-pages", "framework": "static", "outputDir": "."},
                "explanation": "Sitio estático publicado en GitHub Pages."}

    async def fake_generate_json(messages, **kwargs):
        return proposal

    monkeypatch.setattr(llm_service, "generate_json", fake_generate_json)
    ws.send_json(user_msg("A", "chat", "SLOW question"))
    ws.send_json({"requestId": "pipe", "sessionId": "A", "method": "propose_pipeline", "params": {
        "repo": {"fullName": "acme/site", "defaultBranch": "main"},
        "projects": [{"dir": ".", "stack": "static", "siteDirs": ["."]}],
        "detected": {}, "options": {"nodeVersions": ["24"], "pythonVersions": ["3.13"]}}})
    first = recv(ws)
    assert first == {"event": "pipeline_proposal", "requestId": "pipe", "sessionId": "A",
                     "data": {"proposal": proposal}}
    assert recv(ws)["requestId"] == "chat"


def test_deeply_nested_json_gets_an_error_and_the_connection_stays_open(agent, ws):
    ws.send_text('{"sessionId": "S1", "requestId": "deep", "params": ' + "[" * 100000)
    assert recv(ws) == {"event": "error", "sessionId": "S1", "requestId": "deep", "error": "Invalid JSON format."}
    ws.send_json(user_msg("S1", "after", "still here"))
    assert recv(ws)["requestId"] == "after"


def test_every_error_reply_carries_session_and_request_ids(agent, ws, monkeypatch):
    ws.send_text('{"sessionId": "S1", "requestId": "bad-json", "params": ')
    reply = recv(ws)
    assert reply == {"event": "error", "sessionId": "S1", "requestId": "bad-json", "error": "Invalid JSON format."}

    ws.send_text("not json at all")
    reply = recv(ws)
    assert "sessionId" in reply and "requestId" in reply and reply["event"] == "error"

    ws.send_json({"requestId": "no-session", "params": {"message": "hi"}})
    assert recv(ws) == {"event": "error", "sessionId": None, "requestId": "no-session",
                        "error": "Session ID not provided."}

    ws.send_json({"requestId": "r-unknown", "sessionId": "S1", "method": "does_not_exist"})
    reply = recv(ws)
    assert (reply["event"], reply["sessionId"], reply["requestId"]) == ("error", "S1", "r-unknown")

    ws.send_json(user_msg("S1", "r-empty", "   "))
    reply = recv(ws)
    assert (reply["event"], reply["sessionId"], reply["requestId"]) == ("error", "S1", "r-empty")

    async def boom(*_args, **_kwargs):
        raise RuntimeError("secret internal detail")

    monkeypatch.setattr(agent, "_handle_user_message", boom)
    ws.send_json(user_msg("S1", "r-crash", "hello"))
    reply = recv(ws)
    assert (reply["event"], reply["sessionId"], reply["requestId"]) == ("error", "S1", "r-crash")
    assert "secret internal detail" not in reply["error"]

    monkeypatch.setattr(agent.analytics_agent, "handle", boom)
    ws.send_json({"requestId": "r-an", "sessionId": "S2", "type": "analytics", "action": "x", "data": {}})
    reply = recv(ws)
    assert (reply["event"], reply["sessionId"], reply["requestId"]) == ("analytics_error", "S2", "r-an")

    monkeypatch.setattr(agent.repo_analysis_agent, "analyze", boom)
    ws.send_json({"requestId": "r-repo", "sessionId": "S3", "method": "analyze_repository", "params": {}})
    reply = recv(ws)
    assert (reply["event"], reply["sessionId"], reply["requestId"]) == ("repo_analysis_error", "S3", "r-repo")
    assert reply["error"]["code"] == "INTERNAL_ERROR"


def test_llm_failure_becomes_a_friendly_reply(agent, ws, monkeypatch):
    async def rate_limited(*_args, **_kwargs):
        raise llm_service.LLMRateLimitError("limit", retry_after=12.2)

    monkeypatch.setattr(llm_service, "generate", rate_limited)
    ws.send_json(user_msg("A", "r1", "I want to build a website"))
    reply = recv(ws)
    assert reply["event"] == "response"
    assert (reply["sessionId"], reply["requestId"]) == ("A", "r1")
    assert "try again in 12s" in reply["data"]["content"]
    assert reply["data"]["error"] == {"code": "LLM_RATE_LIMIT", "retryAfterSec": 12}
    # The failed turn is not kept, so a retry does not duplicate it in the LLM context.
    assert agent.sessions["A"]["conversation_history"] == []


def test_session_state_survives_disconnect_and_expires_by_ttl(agent):
    client = TestClient(server.app)
    with client.websocket_connect("/ws", headers=AUTH_HEADERS) as socket:
        socket.send_json(user_msg("A", "r1", "first message"))
        recv(socket)
    assert "A" in agent.sessions

    with client.websocket_connect("/ws", headers=AUTH_HEADERS) as socket:
        socket.send_json(user_msg("A", "r2", "second message"))
        recv(socket)
    history = agent.sessions["A"]["conversation_history"]
    assert history[0] == "User: first message" and "User: second message" in history

    last_seen = agent.sessions["A"]["last_seen"]
    assert agent.purge_expired_sessions(now=last_seen + agent.session_ttl_sec - 1) == 0
    assert agent.purge_expired_sessions(now=last_seen + agent.session_ttl_sec + 1) == 1
    assert "A" not in agent.sessions


async def test_connection_close_cancels_in_flight_tasks():
    started = asyncio.Event()
    cancelled = asyncio.Event()

    class SlowAgent:
        requires_session_lock = staticmethod(lambda request: True)
        error_reply = staticmethod(OrchestratorAgent.error_reply)

        async def handle_message(self, session_id, websocket, request):
            started.set()
            try:
                await asyncio.sleep(30)
            except asyncio.CancelledError:
                cancelled.set()
                raise

    class DeadSocket:
        async def send_json(self, message):
            raise RuntimeError("closed")

    connection = server.Connection(DeadSocket(), SlowAgent())
    connection.dispatch(json.dumps(user_msg("A", "r1", "hi")))
    await asyncio.wait_for(started.wait(), 1)
    await asyncio.wait_for(connection.close(), 1)
    assert cancelled.is_set()
    assert not connection._tasks and not connection._session_locks


@pytest.mark.parametrize("headers", [
    {},
    {"X-MCP-Secret": "wrong-secret"},
    {"X-MCP-Secret": TEST_SHARED_SECRET + "x"},
    {**AUTH_HEADERS, "Origin": "http://localhost:3000"},
    {**AUTH_HEADERS, "Origin": "null"},
])
def test_unauthorized_connections_are_rejected_before_accept(agent, headers):
    with pytest.raises(WebSocketDisconnect) as info:
        with TestClient(server.app).websocket_connect("/ws", headers=headers):
            pass
    assert info.value.code == server.POLICY_VIOLATION


def test_correct_secret_is_accepted(agent):
    with TestClient(server.app).websocket_connect("/ws", headers={"x-mcp-secret": TEST_SHARED_SECRET}) as socket:
        socket.send_json(user_msg("A", "r1", "hello"))
        assert recv(socket)["requestId"] == "r1"


def test_without_a_secret_the_server_refuses_to_start_unless_allowed():
    with pytest.raises(RuntimeError):
        server.resolve_shared_secret({})
    with pytest.raises(RuntimeError):
        server.resolve_shared_secret({"MCP_SHARED_SECRET": "", "MCP_ALLOW_NO_SECRET": "true"})
    assert server.resolve_shared_secret({"MCP_ALLOW_NO_SECRET": "1"}) is None
    assert server.resolve_shared_secret({"MCP_SHARED_SECRET": TEST_SHARED_SECRET, "MCP_ALLOW_NO_SECRET": "1"}) == TEST_SHARED_SECRET


@pytest.mark.parametrize("weak", [
    "s",
    "a" * 31,
    "change-me-to-a-long-random-string",
    "your-secret-value-that-is-long-enough-to-pass",
    "this-is-just-an-example-but-it-is-long-enough",
])
def test_weak_or_placeholder_secrets_are_rejected(weak):
    with pytest.raises(RuntimeError):
        server.resolve_shared_secret({"MCP_SHARED_SECRET": weak})


def test_allow_no_secret_mode_still_rejects_browsers(agent, monkeypatch):
    monkeypatch.setattr(server, "SHARED_SECRET", None)
    with TestClient(server.app).websocket_connect("/ws") as socket:
        socket.send_json(user_msg("A", "r1", "hello"))
        assert recv(socket)["requestId"] == "r1"
    with pytest.raises(WebSocketDisconnect):
        with TestClient(server.app).websocket_connect("/ws", headers={"Origin": "https://evil.example"}):
            pass


def test_too_long_user_message_gets_an_error_and_the_connection_stays_open(agent, ws):
    ws.send_json(user_msg("A", "long", "x" * 4001))
    reply = recv(ws)
    assert reply["event"] == "error" and reply["code"] == "MESSAGE_TOO_LONG"
    assert (reply["sessionId"], reply["requestId"]) == ("A", "long")
    assert "A" not in agent.sessions

    ws.send_json(user_msg("A", "ok", "x" * 4000))
    assert recv(ws)["requestId"] == "ok"


def test_oversized_frames_are_rejected_without_closing_the_shared_connection(agent, ws, monkeypatch):
    monkeypatch.setattr(server, "MAX_MESSAGE_CHARS", 2000)
    ws.send_json(user_msg("A", "huge", "y" * 3000))
    reply = recv(ws)
    assert reply == {"event": "error", "sessionId": "A", "requestId": "huge",
                     "error": "The message is too large.", "code": "MESSAGE_TOO_LONG"}

    ws.send_json({"requestId": "huge-repo", "sessionId": "B", "method": "analyze_repository",
                  "params": {"snapshot": {"readme": "z" * 3000}}})
    reply = recv(ws)
    assert (reply["event"], reply["sessionId"], reply["requestId"]) == ("repo_analysis_error", "B", "huge-repo")
    assert reply["error"]["code"] == "MESSAGE_TOO_LONG"

    ws.send_json({"requestId": "huge-pipe", "sessionId": "P", "method": "propose_pipeline",
                  "params": {"detected": {"blob": "p" * 3000}}})
    assert recv(ws) == {"event": "pipeline_proposal_error", "sessionId": "P", "requestId": "huge-pipe",
                        "error": {"code": "MESSAGE_TOO_LONG", "message": "The message is too large."}}

    ws.send_json({"requestId": "huge-an", "sessionId": "C", "type": "analytics", "action": "x", "data": {"p": "q" * 3000}})
    reply = recv(ws)
    assert (reply["event"], reply["code"], reply["requestId"]) == ("analytics_error", "MESSAGE_TOO_LONG", "huge-an")

    ws.send_json(user_msg("A", "after", "still here"))
    assert recv(ws)["requestId"] == "after"


def test_uvicorn_frame_limit_is_above_the_application_limit():
    assert server.WS_MAX_SIZE == 4 * 1024 * 1024 > server.MAX_MESSAGE_CHARS


def test_chat_reply_streams_before_the_final_response(ws):
    ws.send_json(user_msg("S", "r1", "hello"))
    events = []
    while True:
        message = recv_raw(ws)
        events.append(message)
        if message["event"] == "response":
            break

    chunks = [m for m in events if m["event"] == "response_chunk"]
    final = events[-1]
    assert chunks, "expected at least one response_chunk before the final response"
    # Chunks carry the same routing as the reply, so Node can attach them to the right request.
    assert all((c["sessionId"], c["requestId"]) == ("S", "r1") for c in chunks)
    # The final response still carries the whole text: a client that ignores chunks loses nothing.
    assert "".join(c["data"]["content"] for c in chunks) == final["data"]["content"] == "echo:hello"


def test_streaming_can_be_turned_off(ws, monkeypatch):
    from agents import orchestrator as orchestrator_module
    monkeypatch.setattr(orchestrator_module, "STREAM_CHAT", False)
    ws.send_json(user_msg("S", "r1", "hello"))
    first = recv_raw(ws)
    assert first["event"] == "response" and first["data"]["content"] == "echo:hello"
