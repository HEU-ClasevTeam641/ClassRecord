"""把本地 SQLite 数据迁移到华为云 RDS（PostgreSQL / MySQL）。

在 backend 目录执行：

  python scripts/migrate_sqlite_to_rds.py \
    --source sqlite:///./data/classrecord.db \
    --target "postgresql+psycopg2://<user>:<password>@<rds-host>:5432/classrecord?sslmode=require"

说明：
- 目标库应为新库；脚本会调用 create_all 建表，并检查表结构是否完整。
- 默认目标库已有数据时拒绝执行，确认可清空后追加 --replace。
- 保留原主键与时间字段；PostgreSQL 迁移完成后自动校正自增序列。
- 密码含 @ : / # 等字符时需先做 URL 编码。
"""

import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import Integer, create_engine, inspect, text
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.models import (
    HomeworkExtractionJob,
    HomeworkTask,
    QaRecord,
    Recording,
    SegmentSummary,
    User,
)

# 按外键依赖顺序写入；清空时反向删除
COPY_ORDER = [
    User,
    Recording,
    QaRecord,
    SegmentSummary,
    HomeworkExtractionJob,
    HomeworkTask,
]


def engine_options(url: str) -> dict:
    if url.startswith("sqlite"):
        return {"connect_args": {"check_same_thread": False}}
    return {"pool_pre_ping": True}


def count_tables(engine) -> dict[str, int]:
    inspector = inspect(engine)
    existing = set(inspector.get_table_names())
    counts: dict[str, int] = {}
    with engine.connect() as conn:
        for model in COPY_ORDER:
            table = model.__tablename__
            if table in existing:
                counts[table] = conn.execute(text(f"SELECT COUNT(*) FROM {table}")).scalar() or 0
    return counts


def schema_issues(engine) -> list[str]:
    inspector = inspect(engine)
    existing = set(inspector.get_table_names())
    issues: list[str] = []
    for model in COPY_ORDER:
        table = model.__tablename__
        if table not in existing:
            continue
        actual = {column["name"] for column in inspector.get_columns(table)}
        expected = {column.name for column in model.__table__.columns}
        missing = expected - actual
        if missing:
            issues.append(f"{table}: 缺少列 {sorted(missing)}")
    return issues


def clear_target(engine) -> None:
    inspector = inspect(engine)
    existing = set(inspector.get_table_names())
    with engine.begin() as conn:
        for model in reversed(COPY_ORDER):
            table = model.__tablename__
            if table in existing:
                conn.execute(text(f"DELETE FROM {table}"))


def copy_rows(source_engine, target_engine) -> dict[str, int]:
    SourceSession = sessionmaker(bind=source_engine, autoflush=False, autocommit=False)
    TargetSession = sessionmaker(bind=target_engine, autoflush=False, autocommit=False)
    counts: dict[str, int] = {}
    with SourceSession() as source, TargetSession() as target:
        for model in COPY_ORDER:
            column_names = [column.name for column in model.__table__.columns]
            rows = source.query(model).all()
            for row in rows:
                target.add(model(**{name: getattr(row, name) for name in column_names}))
            target.flush()
            counts[model.__tablename__] = len(rows)
        target.commit()
    return counts


def reset_postgres_sequences(target_engine) -> None:
    """显式插入主键后校正 SERIAL 序列，避免后续插入主键冲突。"""
    if target_engine.dialect.name != "postgresql":
        return
    with target_engine.begin() as conn:
        for model in COPY_ORDER:
            primary_key = list(model.__table__.primary_key.columns)
            if len(primary_key) != 1:
                continue
            column = primary_key[0]
            if column.name != "id" or not isinstance(column.type, Integer):
                continue
            table = model.__tablename__
            conn.execute(
                text(
                    f"SELECT setval(pg_get_serial_sequence('{table}', 'id'), "
                    f"COALESCE((SELECT MAX(id) FROM {table}), 1))"
                )
            )


def main() -> int:
    parser = argparse.ArgumentParser(description="SQLite → 华为云 RDS 数据迁移")
    parser.add_argument("--source", default="sqlite:///./data/classrecord.db")
    parser.add_argument("--target", default=os.environ.get("DATABASE_URL", ""))
    parser.add_argument("--replace", action="store_true", help="清空目标库同名表后迁移")
    parser.add_argument("--dry-run", action="store_true", help="只统计源表行数")
    args = parser.parse_args()

    if not args.target:
        parser.error("缺少 --target，或未设置环境变量 DATABASE_URL")
    if args.target.startswith("sqlite"):
        parser.error("--target 必须是华为云 RDS 的 PostgreSQL/MySQL 连接串")

    source_engine = create_engine(args.source, **engine_options(args.source))

    print("源库行数:", count_tables(source_engine))
    if args.dry_run:
        return 0

    target_engine = create_engine(args.target, **engine_options(args.target))
    Base.metadata.create_all(bind=target_engine)

    issues = schema_issues(target_engine)
    if issues:
        print("目标库表结构与当前代码不一致，请改用新库后重试：", file=sys.stderr)
        for issue in issues:
            print(f"  - {issue}", file=sys.stderr)
        return 3

    if any(count_tables(target_engine).values()):
        if not args.replace:
            print("目标库已有数据，已中止。确认可清空后追加 --replace。", file=sys.stderr)
            return 2
        print("按 --replace 清空目标表...")
        clear_target(target_engine)

    print("已迁移:", copy_rows(source_engine, target_engine))
    reset_postgres_sequences(target_engine)
    print("目标库行数:", count_tables(target_engine))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())