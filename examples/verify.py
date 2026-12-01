"""Reference webhook and attestation verification helpers for Python integrators."""
import hashlib
import hmac
import json
import time
import jwt
from jwt import PyJWKClient


def verify_webhook(
    header: str,
    raw_body: bytes,
    secret: str,
    tolerance_s: int = 300,
    now_s: int | None = None,
) -> bool:
    """Verify X-2earl-Signature against raw request bytes before JSON parsing."""
    parts = [p.split("=", 1) for p in header.split(",") if "=" in p]
    ts = next((v for k, v in parts if k == "t"), None)
    if not ts or not ts.isdigit():
        return False
    now = int(time.time()) if now_s is None else now_s
    if abs(now - int(ts)) > tolerance_s:
        return False
    try:
        event_id = json.loads(raw_body)["id"]
    except (ValueError, KeyError, TypeError):
        return False
    if not isinstance(event_id, str):
        return False
    signed = f"{ts}.{event_id}.".encode("utf-8") + raw_body
    expected = hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()
    return any(k == "v1" and hmac.compare_digest(expected, v) for k, v in parts)


def verify_attestation(
    jws: str,
    organization_id: str,
    issuer: str = "https://kyc.2earl.com",
) -> dict:
    """Verify an ES256 kyc-attestation+jwt offline using the public JWKS endpoint."""
    jwks = PyJWKClient(f"{issuer.rstrip('/')}/.well-known/jwks.json")
    signing_key = jwks.get_signing_key_from_jwt(jws)
    return jwt.decode(
        jws,
        signing_key.key,
        algorithms=["ES256"],
        issuer=issuer,
        audience=organization_id,
    )
