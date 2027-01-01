"""Inspect revoked shares or retry their object cleanup without starting the application."""

import argparse
import os
import sys
from pathlib import Path

from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import create_engine, func, select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from .shares import FilmShare, Shares
from .video_store import VideoStore


def counts(session: sessionmaker[Session]) -> tuple[int, int]:
    revoked = select(func.count()).select_from(FilmShare).where(FilmShare.revoked.is_(True))
    with session() as db:
        pending = db.scalar(revoked.where(FilmShare.remaining_parts > 0))
        legacy = db.scalar(revoked.where(FilmShare.remaining_parts.is_(None)))
    return pending or 0, legacy or 0


def retry(session: sessionmaker[Session], limit: int) -> int:
    storage = VideoStore("shares/")
    target = storage.storage_id()
    if not target:
        return 0
    with session() as db:
        tokens = list(
            db.scalars(
                select(FilmShare.token)
                .where(
                    FilmShare.revoked.is_(True),
                    FilmShare.remaining_parts > 0,
                    FilmShare.storage_id == target,
                )
                .order_by(FilmShare.created_at, FilmShare.token)
                .limit(limit)
            )
        )
    shares = Shares(session, storage)
    for token in tokens:
        shares.clean_revoked(token)
    return len(tokens)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        allow_abbrev=False, description="统计已撤回分享的待清理记录，默认只读"
    )
    parser.add_argument("--apply", action="store_true", help="重试当前存储位置的删除操作")
    parser.add_argument("--limit", type=int, default=25, help="最多处理多少条分享，默认 25")
    args = parser.parse_args(argv)
    if args.limit < 1:
        parser.error("--limit 必须为正整数")
    try:
        # Store() performs migrations. The maintenance command must never create or upgrade a DB.
        url = make_url(os.environ["FRAMEOUT_DATABASE_URL"])
        if url.get_backend_name() == "sqlite" and not Path(url.database or "").is_file():
            raise ValueError("database missing")
        engine = create_engine(url, hide_parameters=True)
        try:
            session = sessionmaker(engine)
            pending, legacy = counts(session)
            attempted = 0
            if args.apply and pending:
                attempted = retry(session, args.limit)
                pending, legacy = counts(session)
            print(f"pending={pending} legacy={legacy} attempted={attempted}")
            if args.apply and pending:
                print("仍有待清理的分享。请核对原存储配置、删除权限和本批上限。", file=sys.stderr)
                return 1
        finally:
            engine.dispose()
    except (
        SQLAlchemyError,
        BotoCoreError,
        ClientError,
        KeyError,
        ValueError,
        OSError,
        OverflowError,
        ImportError,
    ):
        # Do not expose connection strings, storage credentials or private share tokens.
        print("清理检查失败。请核对 FRAMEOUT_DATABASE_URL、数据库版本和存储配置。", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
