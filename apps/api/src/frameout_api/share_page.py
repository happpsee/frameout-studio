"""A script-free, standalone mobile player. No project data, account or external resources."""

from html import escape

from .shares import FilmShare

STYLE = """
*{box-sizing:border-box}
body{margin:0;background:#101112;color:#f4f4ef;font:15px/1.6 system-ui,sans-serif}
main{max-width:1000px;margin:auto;padding:0 32px 64px}
header,h2{display:flex;align-items:center;gap:10px}
header{padding:26px 0;border-bottom:1px solid #303234}
strong{font-size:14px;letter-spacing:2px;font-weight:800}
strong:before{content:'';display:inline-block;width:16px;height:12px;margin-right:9px;
background:linear-gradient(120deg,transparent 12%,#c7f270 13% 45%,transparent 46% 55%,#c7f270 56% 87%,transparent 88%)}
header span{margin-left:auto;color:#b5b6b6;font-size:12px}
h1{margin:30px 0 6px;font-size:clamp(25px,4vw,38px);line-height:1.28;overflow-wrap:anywhere}
p{margin:0;color:#b5b6b6;white-space:pre-wrap;overflow-wrap:anywhere;max-width:72ch}
video{display:block;width:100%;max-height:75vh;aspect-ratio:auto 16/9;object-fit:contain;
background:#030303;border-radius:10px;margin-top:24px}
section{margin-top:34px}
h2{font-size:17px;letter-spacing:1px;margin:0 0 14px}
h2 span{color:#abadac;font:13px ui-monospace,monospace}
div{display:grid;gap:14px;grid-template-columns:repeat(3,minmax(0,1fr))}
a{position:relative;display:block;border-radius:7px;overflow:hidden;background:#242526}
img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover}
.cast img{aspect-ratio:auto;max-height:420px;object-fit:contain}
.cast a{align-self:start}
a span{position:absolute;left:10px;bottom:8px;text-shadow:0 1px 3px black;color:white;
font:600 12px ui-monospace,monospace}
@media(max-width:640px){
main{padding:0 18px 44px}header{padding:18px 0}h1{margin-top:20px}video{margin-top:18px}
section{margin-top:24px}div{gap:8px}.cast div{grid-template-columns:repeat(2,minmax(0,1fr))}
a span{left:6px;bottom:4px;font-size:10px}}
"""


def gallery(path: str, title: str, start: int, end: int, css: str = "") -> str:
    if start >= end:
        return ""
    pictures = "".join(
        f'<a href="{path}/{index}"><img loading="lazy" alt="{title} {number}" '
        f'src="{path}/{index}"><span>{number:02d}</span></a>'
        for number, index in enumerate(range(start, end), 1)
    )
    return (
        f'<section class="{css}"><h2>{title}<span>{end - start:02d}</span></h2>'
        f"<div>{pictures}</div></section>"
    )


def page(share: FilmShare | None) -> str:
    title = escape(share.title) if share else "分享已撤回或链接无效"
    content = ""
    if share:
        path = f"/s/{share.token}"
        if share.description:
            content += f"<p>{escape(share.description)}</p>"
        poster = f' poster="{path}/1"' if share.boards else ""
        content += (
            f'<video controls playsinline webkit-playsinline x5-playsinline preload="metadata"'
            f'{poster} src="{path}/0">请使用支持 MP4 的浏览器播放。</video>'
            + gallery(path, "分镜", 1, share.boards + 1)
            + gallery(path, "角色", share.boards + 1, len(share.sizes), "cast")
        )
    return f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} · 帧外</title><style>{STYLE}</style></head>
<body><main><header><strong>FRAMEOUT</strong><span>仅持有链接的人可看</span></header>
<h1>{title}</h1>{content}</main></body></html>"""
