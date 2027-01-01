"""Private media in S3, streamed through the application when access must be revocable."""

from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Iterator
from typing import BinaryIO

from botocore.exceptions import BotoCoreError, ClientError

from .store import StoreError
from .team_media import LINK_SECONDS, _client


def unavailable() -> StoreError:
    return StoreError(502, "VIDEO_STORE_UNAVAILABLE", "成片存储暂时不可用")


class VideoStore:
    def __init__(self, prefix: str) -> None:
        self.bucket = os.getenv("FRAMEOUT_S3_BUCKET") or ""
        self.prefix = os.getenv("FRAMEOUT_S3_PREFIX", "frameout/").lstrip("/") + prefix
        self.enabled = bool(self.bucket)
        self.client = _client() if self.enabled else None

    def storage_id(self) -> str | None:
        """Identify the object namespace independently of credentials or their rotation."""
        if not self.client:
            return None
        meta = self.client.meta
        target = [meta.endpoint_url, meta.region_name, self.bucket, self.prefix]
        return hashlib.sha256(json.dumps(target).encode()).hexdigest()

    def put(self, key: str, stream: BinaryIO, kind: str = "video/mp4") -> None:
        if not self.client:
            raise StoreError(503, "VIDEO_STORE_OFF", "未配置成片对象存储")
        try:
            self.client.put_object(
                Bucket=self.bucket,
                Key=self.prefix + key,
                Body=stream,
                ContentType=kind,
                CacheControl="private, no-store",
            )
        except (BotoCoreError, ClientError):
            raise unavailable() from None

    def open(self, key: str, byte_range: str | None = None) -> Iterator[bytes]:
        if not self.client:
            raise StoreError(503, "VIDEO_STORE_OFF", "未配置成片对象存储")
        try:
            if byte_range:
                response = self.client.get_object(
                    Bucket=self.bucket, Key=self.prefix + key, Range=byte_range
                )
            else:
                response = self.client.get_object(Bucket=self.bucket, Key=self.prefix + key)
        except (BotoCoreError, ClientError):
            raise unavailable() from None
        body = response["Body"]
        if byte_range and response["ResponseMetadata"]["HTTPStatusCode"] != 206:
            body.close()
            raise unavailable()

        def chunks() -> Iterator[bytes]:
            try:
                yield from body.iter_chunks(chunk_size=256 * 1024)
            finally:
                body.close()

        return chunks()

    def link(self, key: str) -> str:
        if not self.client:
            raise StoreError(503, "VIDEO_STORE_OFF", "未配置成片对象存储")
        try:
            return self.client.generate_presigned_url(
                "get_object",
                Params={"Bucket": self.bucket, "Key": self.prefix + key},
                ExpiresIn=LINK_SECONDS,
            )
        except (BotoCoreError, ClientError):
            raise unavailable() from None

    def delete(self, key: str) -> None:
        if not self.client:
            raise StoreError(503, "VIDEO_STORE_OFF", "未配置成片对象存储")
        try:
            self.client.delete_object(Bucket=self.bucket, Key=self.prefix + key)
        except (BotoCoreError, ClientError):
            raise unavailable() from None
