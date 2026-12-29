"""Private, content-addressed team pictures. Old volumes remain readable when enabling S3."""

from __future__ import annotations

import hashlib
import os
import secrets
from pathlib import Path
from typing import TYPE_CHECKING

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from .store import StoreError

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client

MAX_MEDIA_BYTES = 20 * 1024 * 1024
LINK_SECONDS = 600


def _client() -> S3Client:
    endpoint = os.getenv("FRAMEOUT_S3_ENDPOINT") or None
    access = os.getenv("FRAMEOUT_S3_ACCESS_KEY_ID") or None
    secret = os.getenv("FRAMEOUT_S3_SECRET_ACCESS_KEY") or None
    if bool(access) != bool(secret):
        raise ValueError("需同时配置 FRAMEOUT_S3_ACCESS_KEY_ID 和 FRAMEOUT_S3_SECRET_ACCESS_KEY")
    path_style = endpoint and os.getenv("FRAMEOUT_S3_PATH_STYLE") != "0"
    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        region_name=os.getenv("FRAMEOUT_S3_REGION") or "us-east-1",
        aws_access_key_id=access,
        aws_secret_access_key=secret,
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path" if path_style else "virtual"},
            connect_timeout=3,
            read_timeout=10,
            retries={"total_max_attempts": 2},
        ),
    )


def _unavailable() -> StoreError:
    return StoreError(502, "MEDIA_STORE_UNAVAILABLE", "团队图片存储暂时不可用")


class TeamPictures:
    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.bucket = os.getenv("FRAMEOUT_S3_BUCKET") or ""
        self.prefix = os.getenv("FRAMEOUT_S3_PREFIX", "frameout/").lstrip("/") + "team-media/"
        self.client = _client() if self.bucket else None

    def local(self, digest: str) -> bytes:
        try:
            data = (self.directory / digest).read_bytes()
        except FileNotFoundError:
            raise StoreError(404, "NO_MEDIA", "没有这张图片") from None
        if len(data) > MAX_MEDIA_BYTES or hashlib.sha256(data).hexdigest() != digest:
            raise StoreError(502, "BAD_MEDIA", "团队图片内容和校验值对不上")
        return data

    def _exists(self, digest: str) -> bool:
        assert self.client
        try:
            self.client.head_object(Bucket=self.bucket, Key=self.prefix + digest)
            return True
        except ClientError as exc:
            if exc.response["ResponseMetadata"]["HTTPStatusCode"] == 404:
                return False
            raise _unavailable() from None
        except BotoCoreError:
            raise _unavailable() from None

    def _upload(self, digest: str, data: bytes, kind: str) -> None:
        assert self.client
        try:
            self.client.put_object(
                Bucket=self.bucket,
                Key=self.prefix + digest,
                Body=data,
                ContentType=kind,
                CacheControl="private, no-store",
                IfNoneMatch="*",
            )
        except ClientError as exc:
            # Concurrent publishers of the same bytes cannot overwrite one another.
            status = exc.response["ResponseMetadata"]["HTTPStatusCode"]
            if status == 412 or (status == 409 and self._exists(digest)):
                return
            raise _unavailable() from None
        except BotoCoreError:
            raise _unavailable() from None

    def put(self, digest: str, data: bytes, kind: str) -> None:
        if self.client:
            if not self._exists(digest):
                self._upload(digest, data, kind)
            return
        path = self.directory / digest
        if not path.exists():
            self.directory.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(f".{secrets.token_hex(4)}.tmp")
            tmp.write_bytes(data)
            tmp.replace(path)

    def link(self, digest: str, kind: str) -> str | None:
        """Called only after checking the team and its ownership of this hash."""
        if not self.client:
            return None
        if not self._exists(digest):
            # A pre-S3 version. Verify and migrate it once, keeping the old volume intact.
            self._upload(digest, self.local(digest), kind)
        try:
            return self.client.generate_presigned_url(
                "get_object",
                Params={"Bucket": self.bucket, "Key": self.prefix + digest},
                ExpiresIn=LINK_SECONDS,
            )
        except (BotoCoreError, ClientError):
            raise _unavailable() from None
