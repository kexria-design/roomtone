"""Build build/Roomtone.apk without Gradle.

    python android/build.py --setup   download the portable JDK and SDK into toolchain/ (once)
    python android/build.py           compile, package and sign
    python android/build.py --check   inspect the finished APK
    python android/build.py --test    test range handling on the desktop
"""
import argparse
import base64
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

ANDROID = Path(__file__).resolve().parent
ROOT = ANDROID.parent
APP = ROOT / "app"
TOOLCHAIN = ROOT / "toolchain"
BUILD = ROOT / "build"
APK = BUILD / "Roomtone.apk"

IDENTITY = ROOT.parent / "work"
KEY = IDENTITY / "roomtone-key.pem"
CERT = IDENTITY / "roomtone-cert.pem"

MIN_SDK = "28"
PACKAGE = "ie.roomtone.player"

# folder: (url, file that proves the folder is complete)
DOWNLOADS = {
    "jdk": ("https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse",
            "bin/javac.exe"),
    "build-tools": ("https://dl.google.com/android/repository/build-tools_r34-windows.zip", "aapt2.exe"),
    "platform": ("https://dl.google.com/android/repository/platform-34-ext7_r03.zip", "android.jar"),
}

JAVA = TOOLCHAIN / "jdk/bin/java.exe"
JAVAC = TOOLCHAIN / "jdk/bin/javac.exe"
TOOLS = TOOLCHAIN / "build-tools"
ANDROID_JAR = TOOLCHAIN / "platform/android.jar"

# Already compressed; stored so that zipalign can align them.
STORED = {".woff2", ".png", ".jpg", ".webp", ".mp3", ".ogg"}


def run(*args, capture=False):
    result = subprocess.run([str(a) for a in args], text=True, encoding="utf-8", errors="replace",
                            stdout=subprocess.PIPE if capture else None)
    if result.returncode:
        sys.exit(f"{Path(args[0]).name} failed ({result.returncode})")
    return result.stdout


def setup():
    TOOLCHAIN.mkdir(exist_ok=True)
    for name, (url, proof) in DOWNLOADS.items():
        target = TOOLCHAIN / name
        if (target / proof).exists():
            print(f"{name}: ready")
            continue
        archive = TOOLCHAIN / f"{name}.zip"
        unpacked = TOOLCHAIN / f"{name}.tmp"
        print(f"{name}: downloading {url}", flush=True)
        request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(request) as source, archive.open("wb") as out:
            shutil.copyfileobj(source, out, 1 << 20)
        shutil.rmtree(unpacked, ignore_errors=True)
        with zipfile.ZipFile(archive) as z:
            z.extractall(unpacked)
        archive.unlink()
        # Each archive holds a single top folder.
        top, = unpacked.iterdir()
        shutil.rmtree(target, ignore_errors=True)
        top.rename(target)
        unpacked.rmdir()
        if not (target / proof).exists():
            sys.exit(f"{name}: {proof} is missing from the download")


def require_toolchain():
    missing = [name for name, (_, proof) in DOWNLOADS.items() if not (TOOLCHAIN / name / proof).exists()]
    if missing:
        sys.exit(f"Missing {', '.join(missing)}. Run: python android/build.py --setup")


def require_identity():
    for path in (KEY, CERT):
        if not path.is_file():
            sys.exit(f"Signing file not found: {path}\n"
                     "Restore it from backup. A new key could not update installed copies, so none is created.")


def pem_body(path, label):
    match = re.search(rf"-----BEGIN {label}-----(.+?)-----END {label}-----", path.read_text(), re.S)
    if not match:
        sys.exit(f"{path.name} is not a PEM {label}")
    return base64.b64decode(match[1])


def certificate_digest():
    return hashlib.sha256(pem_body(CERT, "CERTIFICATE")).hexdigest()


def compile_resources():
    run(TOOLS / "aapt2.exe", "compile", "--dir", ANDROID / "res", "-o", BUILD / "res.zip")
    run(TOOLS / "aapt2.exe", "link", "-I", ANDROID_JAR, "--manifest", ANDROID / "AndroidManifest.xml",
        "--java", BUILD / "gen", "-o", BUILD / "base.apk", BUILD / "res.zip")


def compile_java():
    classes = BUILD / "classes"
    classes.mkdir()
    sources = [*(ANDROID / "src").rglob("*.java"), *(BUILD / "gen").rglob("*.java")]
    library = os.pathsep.join(map(str, (ANDROID_JAR, TOOLS / "core-lambda-stubs.jar")))
    run(JAVAC, "-source", "8", "-target", "8", "-bootclasspath", library, "-encoding", "UTF-8",
        "-Xlint:all,-options,-deprecation,-serial", "-d", classes, *sources)
    jar = BUILD / "classes.jar"
    with zipfile.ZipFile(jar, "w") as z:
        for path in sorted(classes.rglob("*.class")):
            z.write(path, path.relative_to(classes).as_posix())
    run(JAVA, "-cp", TOOLS / "lib/d8.jar", "com.android.tools.r8.D8", "--release", "--min-api", MIN_SDK,
        "--lib", ANDROID_JAR, "--output", BUILD, jar)


def package():
    with zipfile.ZipFile(BUILD / "base.apk", "a") as z:
        def add(path, name):
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED if path.suffix in STORED else zipfile.ZIP_DEFLATED
            z.writestr(info, path.read_bytes())

        add(BUILD / "classes.dex", "classes.dex")
        for path in sorted(p for p in APP.rglob("*") if p.is_file()):
            add(path, "assets/" + path.relative_to(APP).as_posix())
    run(TOOLS / "zipalign.exe", "-f", "-p", "4", BUILD / "base.apk", BUILD / "aligned.apk")


def sign():
    handle, name = tempfile.mkstemp(suffix=".pk8")
    try:
        with os.fdopen(handle, "wb") as out:
            out.write(pem_body(KEY, "PRIVATE KEY"))
        run(JAVA, "-jar", TOOLS / "lib/apksigner.jar", "sign", "--key", name, "--cert", CERT,
            "--min-sdk-version", MIN_SDK, "--v1-signing-enabled", "false", "--v2-signing-enabled", "true",
            "--v3-signing-enabled", "true", "--v4-signing-enabled", "false", "--out", APK, BUILD / "aligned.apk")
    finally:
        os.unlink(name)


def check(apk=APK):
    run(TOOLS / "zipalign.exe", "-c", "-p", "4", apk)
    report = run(JAVA, "-jar", TOOLS / "lib/apksigner.jar", "verify", "--print-certs", apk, capture=True)
    signer = re.search(r"certificate SHA-256 digest: (\w+)", report)[1]
    if signer != certificate_digest():
        sys.exit("The APK is not signed with the Roomtone certificate")
    badging = run(TOOLS / "aapt2.exe", "dump", "badging", apk, capture=True)
    if f"package: name='{PACKAGE}'" not in badging:
        sys.exit("Wrong package name")
    if f"launchable-activity: name='{PACKAGE}.Main'" not in badging:
        sys.exit("The launcher activity must stay .Main")
    if "android.permission.INTERNET" in badging:
        sys.exit("The APK must not ask for INTERNET")
    version = re.search(r"versionCode='(\d+)' versionName='([^']+)'", badging)
    print(f"{apk}\n  version {version[2]} ({version[1]}), {apk.stat().st_size:,} bytes, signer {signer}")


def test():
    with tempfile.TemporaryDirectory() as classes:
        java = ANDROID / "src/ie/roomtone/player"
        run(JAVAC, "-encoding", "UTF-8", "-d", classes, java / "Range.java", java / "RangeStream.java",
            ROOT / "tests/host.RangeTest.java")
        run(JAVA, "-cp", classes, f"{PACKAGE}.RangeTest")


def build():
    require_identity()
    if not (APP / "index.html").exists():
        print("warning: app/index.html does not exist yet")
    BUILD.mkdir(exist_ok=True)
    for folder in ("gen", "classes"):
        shutil.rmtree(BUILD / folder, ignore_errors=True)
    compile_resources()
    compile_java()
    package()
    sign()
    for name in ("res.zip", "base.apk", "aligned.apk", "classes.jar", "classes.dex"):
        (BUILD / name).unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--setup", action="store_true", help="download the toolchain")
    parser.add_argument("--check", action="store_true", help="inspect the finished APK")
    parser.add_argument("--test", action="store_true", help="test range handling on the desktop")
    options = parser.parse_args()
    if options.setup:
        return setup()
    require_toolchain()
    if options.test:
        return test()
    if not options.check:
        build()
    check()


if __name__ == "__main__":
    main()
