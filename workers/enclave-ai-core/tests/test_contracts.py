from contracts import validate_messages, validate_request, validate_tools


def test_valid_text_request():
    ok, reason = validate_request({
        "mode": "text",
        "messages": [{"role": "user", "content": "Ciao Enclave"}],
        "tools": [],
    })
    assert ok is True
    assert reason is None


def test_valid_voice_request_uses_same_contract():
    ok, reason = validate_request({
        "mode": "voice",
        "messages": [{"role": "user", "content": "Apri la chat con Marco"}],
    })
    assert ok is True
    assert reason is None


def test_rejects_empty_or_oversized_context():
    assert not validate_messages([])
    assert not validate_messages([{"role": "user", "content": "x" * 40001}])


def test_rejects_invalid_tool_catalogue():
    assert not validate_tools([{"type": "function", "function": {"name": "x"}}])
    assert not validate_tools([{"type": "function", "function": {"name": "x", "parameters": {}}}] * 2)


def test_rejects_unknown_mode():
    ok, reason = validate_request({
        "mode": "background",
        "messages": [{"role": "user", "content": "Ciao"}],
    })
    assert ok is False
    assert reason == "INVALID_MODE"


def test_rejects_missing_user_message():
    ok, reason = validate_request({"messages": [], "mode": "text"})
    assert ok is False
    assert reason == "INVALID_MESSAGES"


def test_accepts_single_server_defined_tool():
    assert validate_tools([{
        "type": "function",
        "function": {
            "name": "open_section",
            "parameters": {"type": "object", "properties": {}}
        }
    }])
