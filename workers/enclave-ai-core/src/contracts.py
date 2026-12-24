"""Pure request/response contracts for the isolated EnclaveAI Python Core."""

MAX_BODY_BYTES = 1_000_000
MAX_MESSAGES = 40
MAX_MESSAGE_CHARS = 40_000
MAX_TOOLS = 48
MAX_TOOL_NAME_CHARS = 100


def validate_messages(messages):
    if not isinstance(messages, list) or not 1 <= len(messages) <= MAX_MESSAGES:
        return False

    for message in messages:
        if not isinstance(message, dict):
            return False
        if message.get("role") not in ("system", "user", "assistant", "tool"):
            return False
        content = message.get("content")
        tool_calls = message.get("tool_calls")
        if content is not None and (
            not isinstance(content, str) or len(content) > MAX_MESSAGE_CHARS
        ):
            return False
        if content is None and not tool_calls:
            return False
        if tool_calls is not None and not isinstance(tool_calls, list):
            return False

    return True


def validate_tools(tools):
    if tools is None:
        return True
    if not isinstance(tools, list) or len(tools) > MAX_TOOLS:
        return False

    names = set()
    for tool in tools:
        if not isinstance(tool, dict) or tool.get("type") != "function":
            return False
        function = tool.get("function")
        if not isinstance(function, dict):
            return False
        name = function.get("name")
        parameters = function.get("parameters")
        if (
            not isinstance(name, str)
            or not name
            or len(name) > MAX_TOOL_NAME_CHARS
            or name in names
            or not isinstance(parameters, dict)
        ):
            return False
        names.add(name)

    return True


def validate_request(body):
    if not isinstance(body, dict):
        return False, "INVALID_BODY"
    if not validate_messages(body.get("messages")):
        return False, "INVALID_MESSAGES"
    if not validate_tools(body.get("tools")):
        return False, "INVALID_TOOLS"

    mode = body.get("mode", "text")
    if mode not in ("text", "voice"):
        return False, "INVALID_MODE"

    context = body.get("user_context", {})
    if not isinstance(context, dict):
        return False, "INVALID_USER_CONTEXT"

    return True, None
