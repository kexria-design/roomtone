"""APK Signature Scheme v2 signer. Run this file to exercise the verifier."""
import hashlib
import io
from pathlib import Path
import struct
import subprocess
import tempfile
import zipfile

WORK = Path(__file__).resolve().parent.parent / "work"
KEY = WORK / "roomtone-key.pem"
CERT = WORK / "roomtone-cert.pem"
MAGIC = b"APK Sig Block 42"
V2 = 0x7109871A
ALG = struct.pack("<I", 0x0103)  # RSA PKCS#1 v1.5 with SHA-256
CHUNK = 1 << 20


def _openssl(*args, data=b""):
    prefix = subprocess.check_output(["git", "--exec-path"], text=True).strip()
    exe = Path(prefix).parents[1] / "bin" / "openssl.exe"
    result = subprocess.run([exe, *args], input=data, capture_output=True)
    if result.returncode:
        raise ValueError(result.stderr.decode(errors="replace") or "OpenSSL failed")
    return result.stdout


def _identity():
    WORK.mkdir(exist_ok=True)
    if not KEY.exists() and not CERT.exists():
        with tempfile.TemporaryDirectory(dir=WORK) as tmp:
            key = Path(tmp) / KEY.name
            cert = _openssl("req", "-new", "-x509", "-newkey", "rsa:2048",
                            "-nodes", "-sha256", "-days", "10950",
                            "-subj", "/CN=Roomtone", "-keyout", key)
            # Exclusive creation prevents accidentally replacing a signing identity.
            with KEY.open("xb") as out:
                out.write(key.read_bytes())
            with CERT.open("xb") as out:
                out.write(cert)
    if not KEY.is_file() or not CERT.is_file():
        raise FileNotFoundError("Restore the missing Roomtone key or certificate")
    der = _openssl("x509", "-in", CERT, "-outform", "DER")
    public = _openssl("pkey", "-in", KEY, "-pubout", "-outform", "DER")
    if public != _public_key(der):
        raise ValueError("Roomtone key and certificate do not match")
    return der, public


def _public_key(cert):
    pem = _openssl("x509", "-inform", "DER", "-pubkey", "-noout", data=cert)
    return _openssl("pkey", "-pubin", "-outform", "DER", data=pem)


def _u32(n):
    return struct.pack("<I", n)


def _lp(data):
    return _u32(len(data)) + data


def _directory(apk):
    # A ZIP comment can itself contain an EOCD marker.
    start = max(0, len(apk) - 22 - 65535)
    end = len(apk)
    while True:
        pos = apk.rfind(b"PK\x05\x06", start, end)
        if pos < 0:
            raise ValueError("Missing or invalid ZIP end record")
        end = pos
        if pos + 22 > len(apk):
            continue
        disk, first, count, total, size, offset, comment = struct.unpack_from(
            "<4H2IH", apk, pos + 4)
        if pos + 22 + comment != len(apk):
            continue
        if disk or first or count != total or total == 65535 or offset + size != pos:
            raise ValueError("Expected single-disk ZIP32 with contiguous directory")
        if total and apk[offset:offset+4] != b"PK\x01\x02":
            raise ValueError("Invalid central directory")
        return offset, pos


def _digest(*sections):
    # Restart chunking at each section boundary.
    count = sum((len(s) + CHUNK - 1) // CHUNK for s in sections)
    result = hashlib.sha256(b"\x5a" + _u32(count))
    for section in sections:
        for i in range(0, len(section), CHUNK):
            chunk = section[i:i+CHUNK]
            part = hashlib.sha256(b"\xa5" + _u32(len(chunk)))
            part.update(chunk)
            result.update(part.digest())
    return result.digest()


def sign(unsigned_bytes: bytes) -> bytes:
    """Sign an unsigned ZIP32 APK, preserving entry offsets and ZIP comments."""
    apk = unsigned_bytes
    cd, end = _directory(apk)
    if cd >= 16 and apk[cd-16:cd] == MAGIC:
        raise ValueError("APK already has a signing block")
    view = memoryview(apk)
    digest = _digest(view[:cd], view[cd:end], view[end:])
    cert, public = _identity()
    signed = _lp(_lp(ALG + _lp(digest))) + _lp(_lp(cert)) + _lp(b"")
    signature = _openssl("dgst", "-sha256", "-sign", KEY, data=signed)
    signer = _lp(signed) + _lp(_lp(ALG + _lp(signature))) + _lp(public)
    pair = _u32(V2) + _lp(_lp(signer))
    size = struct.pack("<Q", len(pair) + 32)
    block = size + struct.pack("<Q", len(pair)) + pair + size + MAGIC
    if cd + len(block) >= 0xffffffff:
        raise ValueError("Signed directory offset exceeds ZIP32 limit")
    return b"".join((view[:cd], block, view[cd:end+16],
                     _u32(cd + len(block)), view[end+20:]))


def _require(ok):
    if not ok:
        raise ValueError("Invalid Roomtone v2 signature or APK contents")


def _fields(data, count):
    fields = []
    for _ in range(count):
        _require(len(data) >= 4)
        length = int.from_bytes(data[:4], "little")
        _require(length <= len(data) - 4)
        fields.append(data[4:4+length])
        data = data[4+length:]
    _require(not data)
    return fields


def verify(apk: bytes) -> bool:
    """Check this signer's single-pair format and local certificate. Raise on failure."""
    cd, end = _directory(apk)
    _require(cd >= 44 and apk[cd-16:cd] == MAGIC)
    size = struct.unpack_from("<Q", apk, cd-24)[0]
    start = cd - size - 8
    _require(start >= 0 and size >= 36)
    _require(struct.unpack_from("<QQI", apk, start) == (size, size-32, V2))
    sequence, = _fields(apk[start+20:cd-24], 1)
    signer, = _fields(sequence, 1)
    signed, signatures, public = _fields(signer, 3)
    digests, certs, attrs = _fields(signed, 3)
    cert, = _fields(certs, 1)
    sig, = _fields(signatures, 1)
    record, = _fields(digests, 1)
    _require(not attrs and sig[:4] == record[:4] == ALG)
    signature, = _fields(sig[4:], 1)
    expected, = _fields(record[4:], 1)
    # Restore the pre-insertion directory offset for the EOCD hash.
    eocd = apk[end:end+16] + _u32(start) + apk[end+20:]
    _require(expected == _digest(apk[:start], apk[cd:end], eocd))
    _require(cert == _openssl("x509", "-in", CERT, "-outform", "DER"))
    _require(public == _public_key(cert))
    with tempfile.TemporaryDirectory(dir=WORK) as tmp:
        pub = Path(tmp) / "public.pem"
        sigfile = Path(tmp) / "signature.bin"
        pub.write_bytes(_openssl("pkey", "-pubin", "-inform", "DER", data=public))
        sigfile.write_bytes(signature)
        _openssl("dgst", "-sha256", "-verify", pub, "-signature", sigfile,
                 data=signed)
    return True


def _test():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        archive.writestr("classes.dex", b"x" * (CHUNK + 97))
        archive.comment = b"Roomtone"
    apk = sign(buf.getvalue())
    verify(apk)
    with zipfile.ZipFile(io.BytesIO(apk)) as archive:
        _require(archive.testzip() is None and archive.comment == b"Roomtone")
    cd, _ = _directory(apk)
    public = _openssl("pkey", "-in", KEY, "-pubout", "-outform", "DER")
    # Final signature byte precedes the length-prefixed public key.
    for index in (CHUNK + 1, cd + 12, -1, cd - 24 - len(public) - 5):
        modified = bytearray(apk)
        modified[index] ^= 1
        try:
            verify(bytes(modified))
        except ValueError:
            continue
        raise AssertionError(f"Accepted tampering at {index}")
    print("PASS: v2 RSA/SHA-256, ZIP integrity, four tamper checks")


if __name__ == "__main__":
    _test()
