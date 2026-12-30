"""Read optional integer settings consistently across account services."""

import os


def optional_limit(name: str, maximum: int, *, allow_zero: bool = False) -> int | None:
    value = os.environ.get(name, "").strip()
    if not value:
        return None
    digits = value.lstrip("0")
    if allow_zero and not digits:
        return 0
    if (
        not digits.isascii()
        or not digits.isdecimal()
        or len(digits) > len(str(maximum))
        or int(digits) > maximum
    ):
        raise ValueError(f"{name} 必须是 {0 if allow_zero else 1} 到 {maximum} 的整数或留空")
    return int(digits)
