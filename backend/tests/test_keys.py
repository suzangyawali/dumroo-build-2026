import base64
from types import SimpleNamespace

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from pydantic import SecretStr

from agenttrust import keys


def test_derive_public_values_does_not_print_private_key(monkeypatch, capsys):
    private = Ed25519PrivateKey.generate()
    seed = private.private_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PrivateFormat.Raw,
        encryption_algorithm=serialization.NoEncryption(),
    )
    private_value = base64.b64encode(seed).decode("ascii")
    monkeypatch.setattr(
        keys,
        "Settings",
        lambda: SimpleNamespace(auditor_private_key=SecretStr(private_value)),
    )

    keys._derive_public_values()

    output = capsys.readouterr().out
    expected_public = base64.b64encode(
        private.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
    ).decode("ascii")
    assert f"AUDITOR_PUBLIC_KEY={expected_public}" in output
    assert "AUDITOR_KEY_ID=" in output
    assert "AUDITOR_PRIVATE_KEY" not in output
