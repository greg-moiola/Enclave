"""Trusted Enclave directory matching. Model output is never treated as identity."""
from __future__ import annotations
import re
import unicodedata
from dataclasses import dataclass

@dataclass(frozen=True)
class DirectoryMatch:
    status: str
    uid: str | None = None
    nickname: str | None = None
    enclave_id: str | None = None

def _normalize(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).casefold().strip()
    return re.sub(r"\\s+", " ", value)

def resolve_recipient(name: str, candidates: object) -> DirectoryMatch:
    """Resolve only a unique exact nickname or Enclave ID from trusted records."""
    if not isinstance(name, str) or not name.strip() or not isinstance(candidates, list):
        return DirectoryMatch("not_found")
    needle = _normalize(name)
    matches: dict[str, dict] = {}
    for item in candidates[:50]:
        if not isinstance(item, dict):
            continue
        uid, nickname, enclave_id = item.get("uid"), item.get("nickname"), item.get("enclave_id")
        if not all(isinstance(v, str) and v.strip() for v in (uid, nickname)):
            continue
        if not isinstance(enclave_id, str):
            enclave_id = ""
        if needle in {_normalize(nickname), _normalize(enclave_id)}:
            matches[uid] = {"uid": uid.strip(), "nickname": nickname.strip(), "enclave_id": enclave_id.strip()}
    if not matches:
        return DirectoryMatch("not_found")
    if len(matches) != 1:
        return DirectoryMatch("ambiguous")
    match = next(iter(matches.values()))
    return DirectoryMatch("resolved", match["uid"], match["nickname"], match["enclave_id"])
