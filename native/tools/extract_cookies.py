#!/usr/bin/env python3
"""Read cookies for a domain from local Chrome and print RSSHub-ready values.

Usage:
    python3 extract_cookies.py weibo.cn
    python3 extract_cookies.py xiaohongshu.com --raw
"""
import argparse, hashlib, os, shutil, sqlite3, subprocess, sys, tempfile

PROFILE = os.path.expanduser("~/Library/Application Support/Google/Chrome/Default/Cookies")


def get_safe_storage_key():
    out = subprocess.run(
        ["security", "find-generic-password", "-s", "Chrome Safe Storage", "-w"],
        capture_output=True, text=True, check=True
    )
    return out.stdout.strip()


def derive(key):
    return hashlib.pbkdf2_hmac("sha1", key.encode(), b"saltysalt", 1003, 16)


def decrypt(blob, dk, iv=b" " * 16):
    if not blob or blob[:3] not in (b"v10", b"v11"):
        try:
            return blob.decode("utf-8")
        except UnicodeDecodeError:
            return ""
    ct = blob[3:]
    proc = subprocess.run(
        ["openssl", "enc", "-d", "-aes-128-cbc",
         "-K", dk.hex(), "-iv", iv.hex(), "-nopad"],
        input=ct, capture_output=True
    )
    if proc.returncode != 0:
        return ""
    data = proc.stdout
    if not data:
        return ""
    pad = data[-1]
    if 1 <= pad <= 16:
        data = data[:-pad]
    if len(data) > 32:
        try:
            text = data[32:].decode("utf-8")
            if text.isprintable():
                return text
        except UnicodeDecodeError:
            pass
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("domain")
    ap.add_argument("--raw", action="store_true")
    args = ap.parse_args()

    if not os.path.exists(PROFILE):
        sys.exit("Chrome cookie database not found")

    tmp = tempfile.mkdtemp()
    dst = os.path.join(tmp, "Cookies")
    shutil.copy2(PROFILE, dst)
    for ext in ("-wal", "-shm"):
        src = PROFILE + ext
        if os.path.exists(src):
            shutil.copy2(src, dst + ext)

    dk = derive(get_safe_storage_key())
    con = sqlite3.connect(dst)
    rows = con.execute(
        "SELECT host_key, name, encrypted_value, value FROM cookies "
        "WHERE host_key LIKE ? ORDER BY length(host_key) DESC, name",
        (f"%{args.domain}%",)
    ).fetchall()
    con.close()
    shutil.rmtree(tmp, ignore_errors=True)

    if not rows:
        sys.exit(f"No cookies found for {args.domain}")

    pairs, seen = [], set()
    for host, name, enc, plain in rows:
        val = plain if plain else decrypt(enc, dk)
        if not val or name in seen:
            continue
        seen.add(name)
        pairs.append(f"{name}={val}")

    print("; ".join(pairs) if args.raw else "\n".join(pairs))


if __name__ == "__main__":
    main()
