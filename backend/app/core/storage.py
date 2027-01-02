"""Storage backend abstraction for exercise media and patient uploads.

Current deployments store files on local disk via LocalStorageBackend.
Switching to object storage (COS/OSS/S3/MinIO) only requires implementing
StorageBackend and updating get_storage_backend().
"""

from pathlib import Path
from typing import Protocol


class StorageBackend(Protocol):
    def exists(self, key: str) -> bool: ...
    def read_bytes(self, key: str) -> bytes: ...
    def write_bytes(self, key: str, data: bytes) -> None: ...
    def delete(self, key: str) -> bool: ...
    def resolve_path(self, key: str) -> Path: ...


class LocalStorageBackend:
    """Safe path-confined local filesystem storage backend."""

    def __init__(self, base_dir: Path) -> None:
        self._base_dir = base_dir.resolve()
        self._base_dir.mkdir(parents=True, exist_ok=True)

    def resolve_path(self, key: str) -> Path:
        if not key or key.startswith("/") or "\\" in key:
            raise ValueError(f"Invalid storage key: {key!r}")
        candidate = (self._base_dir / key).resolve()
        if candidate == self._base_dir or self._base_dir not in candidate.parents:
            raise ValueError(f"Storage key escapes base directory: {key!r}")
        return candidate

    def exists(self, key: str) -> bool:
        return self.resolve_path(key).is_file()

    def read_bytes(self, key: str) -> bytes:
        return self.resolve_path(key).read_bytes()

    def write_bytes(self, key: str, data: bytes) -> None:
        target = self.resolve_path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)

    def delete(self, key: str) -> bool:
        target = self.resolve_path(key)
        if not target.is_file():
            return False
        target.unlink()
        return True


def get_storage_backend(namespace: str) -> StorageBackend:
    """Return the configured storage backend for a media namespace."""
    data_root = Path(__file__).resolve().parents[2] / "data"
    return LocalStorageBackend(data_root / namespace)
