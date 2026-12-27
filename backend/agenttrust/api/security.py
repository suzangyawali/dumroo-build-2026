import base64
import hashlib
import hmac
import json
from datetime import datetime, timezone

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from agenttrust.settings import Settings

bearer = HTTPBearer(auto_error=False)


def canonical_json(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def encoded_public_key(key: Ed25519PublicKey) -> str:
    raw = key.public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    return base64.b64encode(raw).decode("ascii")


def load_auditor_public_key(settings: Settings) -> Ed25519PublicKey:
    if settings.auditor_public_key is None or settings.auditor_key_id is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "AUDITOR_TRUST_NOT_CONFIGURED", "message": "Configure AUDITOR_PUBLIC_KEY and AUDITOR_KEY_ID before verifying receipts."},
        )
    try:
        raw = base64.b64decode(settings.auditor_public_key, validate=True)
        if len(raw) != 32:
            raise ValueError("An Ed25519 public key must be exactly 32 bytes.")
        expected_key_id = hashlib.sha256(raw).hexdigest()[:16]
        if not hmac.compare_digest(expected_key_id, settings.auditor_key_id):
            raise ValueError("AUDITOR_KEY_ID does not match AUDITOR_PUBLIC_KEY.")
        return Ed25519PublicKey.from_public_bytes(raw)
    except (ValueError, TypeError) as error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "AUDITOR_TRUST_INVALID", "message": "AUDITOR_PUBLIC_KEY or AUDITOR_KEY_ID is invalid."},
        ) from error


def auditor_key_id(settings: Settings) -> str:
    public_key = load_auditor_public_key(settings)
    return hashlib.sha256(
        public_key.public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
    ).hexdigest()[:16]


def load_auditor_private_key(settings: Settings) -> Ed25519PrivateKey:
    if settings.auditor_private_key is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "AUDITOR_KEY_NOT_CONFIGURED", "message": "Configure AUDITOR_PRIVATE_KEY before running verification."},
        )
    trusted_public_key = load_auditor_public_key(settings)
    try:
        raw = base64.b64decode(
            settings.auditor_private_key.get_secret_value(),
            validate=True,
        )
        if len(raw) != 32:
            raise ValueError("An Ed25519 private seed must be exactly 32 bytes.")
        private_key = Ed25519PrivateKey.from_private_bytes(raw)
    except (ValueError, TypeError) as error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "AUDITOR_KEY_INVALID", "message": "AUDITOR_PRIVATE_KEY must be base64-encoded 32-byte Ed25519 seed material."},
        ) from error
    if not hmac.compare_digest(
        encoded_public_key(private_key.public_key()),
        encoded_public_key(trusted_public_key),
    ):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "AUDITOR_SIGNING_KEY_MISMATCH", "message": "AUDITOR_PRIVATE_KEY does not match the pinned public Auditor key."},
        )
    return private_key


def sign_receipt(settings: Settings, body: dict[str, object]) -> tuple[str, str]:
    private_key = load_auditor_private_key(settings)
    key_id = auditor_key_id(settings)
    if (
        body.get("auditor_key_id") != key_id
        or body.get("auditor_public_key") != settings.auditor_public_key
    ):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "AUDITOR_TRUST_MISMATCH", "message": "Receipt signing identity does not match the pinned Auditor key."},
        )
    signature = private_key.sign(canonical_json(body))
    return key_id, base64.b64encode(signature).decode("ascii")


def verify_receipt_signature(receipt: dict[str, object], settings: Settings) -> bool:
    body = {
        key: value for key, value in receipt.items()
        if key not in {"_id", "signature", "status", "processed_at", "created_at"}
    }
    trusted_key = load_auditor_public_key(settings)
    trusted_key_id = auditor_key_id(settings)
    try:
        if not hmac.compare_digest(
            str(receipt["auditor_public_key"]),
            encoded_public_key(trusted_key),
        ) or not hmac.compare_digest(
            str(receipt["auditor_key_id"]),
            trusted_key_id,
        ):
            return False
        trusted_key.verify(
            base64.b64decode(str(receipt["signature"]), validate=True),
            canonical_json(body),
        )
    except (InvalidSignature, KeyError, TypeError, ValueError):
        return False
    return True


async def require_teacher(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> str:
    settings: Settings = request.app.state.settings
    expected = settings.teacher_demo_token
    if expected is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "TEACHER_TOKEN_NOT_CONFIGURED", "message": "Configure TEACHER_DEMO_TOKEN on the backend."},
        )
    if credentials is None or not hmac.compare_digest(
        credentials.credentials, expected.get_secret_value()
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "UNAUTHORIZED", "message": "A valid teacher bearer token is required."},
            headers={"WWW-Authenticate": "Bearer"},
        )
    return "TEACHER-001"


async def require_demo_admin(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
) -> str:
    settings: Settings = request.app.state.settings
    expected = settings.demo_admin_token
    if expected is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "DEMO_ADMIN_TOKEN_NOT_CONFIGURED", "message": "Configure DEMO_ADMIN_TOKEN on the backend."},
        )
    if credentials is None or not hmac.compare_digest(
        credentials.credentials, expected.get_secret_value()
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "UNAUTHORIZED", "message": "A valid demo-admin bearer token is required."},
            headers={"WWW-Authenticate": "Bearer"},
        )
    return "DEMO-ADMIN"
