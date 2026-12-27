import argparse
import base64
import hashlib

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from pydantic import ValidationError

from agenttrust.settings import Settings


def _print_public_values(private_key: Ed25519PrivateKey) -> None:
    public_key = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    print(f"AUDITOR_PUBLIC_KEY={base64.b64encode(public_key).decode('ascii')}")
    print(f"AUDITOR_KEY_ID={hashlib.sha256(public_key).hexdigest()[:16]}")


def _generate_keypair() -> None:
    private_key = Ed25519PrivateKey.generate()
    private_seed = private_key.private_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PrivateFormat.Raw,
        encryption_algorithm=serialization.NoEncryption(),
    )
    print(f"AUDITOR_PRIVATE_KEY={base64.b64encode(private_seed).decode('ascii')}")
    _print_public_values(private_key)
    print("Keep AUDITOR_PRIVATE_KEY only in backend/.env or a secret manager.")


def _derive_public_values() -> None:
    try:
        settings = Settings()
    except ValidationError as error:
        raise SystemExit("Could not load backend/.env settings. Ensure MONGODB_URI is configured.") from error
    if settings.auditor_private_key is None:
        raise SystemExit("AUDITOR_PRIVATE_KEY is not configured in backend/.env.")
    try:
        seed = base64.b64decode(settings.auditor_private_key.get_secret_value(), validate=True)
        if len(seed) != 32:
            raise ValueError("An Ed25519 private seed must be exactly 32 bytes.")
        private_key = Ed25519PrivateKey.from_private_bytes(seed)
    except (ValueError, TypeError) as error:
        raise SystemExit("AUDITOR_PRIVATE_KEY must be a base64-encoded 32-byte Ed25519 seed.") from error
    _print_public_values(private_key)


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate or derive the Auditor verification key values.")
    parser.add_argument(
        "--derive-public",
        action="store_true",
        help="Derive the public key and key ID from AUDITOR_PRIVATE_KEY in backend/.env without printing the private key.",
    )
    args = parser.parse_args()
    if args.derive_public:
        _derive_public_values()
    else:
        _generate_keypair()


if __name__ == "__main__":
    main()
