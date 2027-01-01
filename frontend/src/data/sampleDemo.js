export const SAMPLE_DEMO_REPO_ID = "demo/auth-service";

export const SAMPLE_DEMO_PY_PATH = "auth_service.py";
export const SAMPLE_DEMO_MD_PATH = "README.md";

export const SAMPLE_DEMO_PY_CODE = `"""Authentication & Session Service for CodeCompass Live Demo."""

from typing import Dict, List, Optional


def create_access_token(
    account_id: str,
    role: str = "viewer",
    expiry_minutes: int = 60,
    scopes: Optional[List[str]] = None,
) -> Dict[str, str]:
    """Generate a signed access token payload for the given account."""
    if not account_id:
        raise ValueError("account_id cannot be empty")
    return {
        "sub": account_id,
        "role": role,
        "exp_minutes": str(expiry_minutes),
        "scopes": ",".join(scopes or []),
    }


def verify_access_token(token: str, strict_mode: bool = True) -> Dict[str, str]:
    """Validate an incoming access token and return decoded claims."""
    if not token or not token.startswith("cc_"):
        raise PermissionError("Invalid or expired access token")
    return {"sub": "demo-user", "valid": str(strict_mode)}


def sync_session_store(endpoint: str, max_retries: int = 5) -> bool:
    """Push active session metadata to the configured auth store."""
    if not endpoint.startswith("https://"):
        raise ValueError("endpoint must use HTTPS")
    return True


def rotate_signing_key(key_id: str, grace_period_hours: int = 24) -> str:
    """Rotate the active HMAC signing key without dropping live tokens."""
    if not key_id:
        raise ValueError("key_id is required")
    return f"rotated:{key_id}:{grace_period_hours}"
`;

export const SAMPLE_DEMO_MD_CODE = `# Auth Service Documentation

Lightweight token issuance and validation utilities.

## API Reference

### \`create_access_token(user_id, role="viewer", expiry_minutes=30)\`
Generates a signed access token dictionary for an authenticated user.
- \`user_id\` (str): Unique identifier of the user.
- \`role\` (str, default: "viewer"): Permission role assigned to the token.
- \`expiry_minutes\` (int, default: 30): Minutes before the token expires.
Returns a \`dict\` containing the encoded token claims.

### \`verify_access_token(token, strict_mode=True)\`
Validates an incoming token string against the signing secret.
Returns \`None\` on failure or invalid token format.

### \`sync_session_store(endpoint, max_retries=3)\`
Synchronizes session state with the remote backing store.
- \`max_retries\` (int, default: 3): Maximum retry attempts before aborting.
Returns \`bool\` indicating whether the sync succeeded.

### \`revoke_legacy_session(session_id)\`
Immediately invalidates a legacy v1 cookie-based session identifier.
Returns \`True\` if the session was revoked.
`;
