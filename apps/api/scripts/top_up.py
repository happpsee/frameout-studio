"""给帧外账号手动加余额（真实支付接入之前的办法），在后端所在的机器上运行：

    uv run python scripts/top_up.py someone@example.com 50 "首充"

金额单位是元，可以是负数（退款）。数据库地址读 FRAMEOUT_DATABASE_URL，和后端一致。
"""

import os
import sys

from frameout_api.store import Store, StoreError


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print(__doc__)
        return 2
    email, yuan = argv[1], float(argv[2])
    note = argv[3] if len(argv) > 3 else "手动充值"
    store = Store(os.environ.get("FRAMEOUT_DATABASE_URL", "sqlite:///./frameout.db"))
    try:
        balance = store.top_up(email, round(yuan * 100), note)
    except StoreError as error:
        print(error.message)
        return 1
    print(f"{email} 余额 ¥{balance / 100:.2f}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
