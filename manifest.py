"""Build Roomtone's compiled AndroidManifest.xml without Android build tools."""

from struct import pack


def manifest() -> bytes:
    """Return a complete little-endian Android binary XML document."""
    absent = 0xFFFFFFFF
    reference, string, decimal, flags, boolean = 1, 3, 16, 17, 18

    # Resource map entries correspond to the first strings in the pool.
    resources = {
        "theme": 0x01010000,
        "label": 0x01010001,
        "name": 0x01010003,
        "exported": 0x01010010,
        "configChanges": 0x0101001F,
        "minSdkVersion": 0x0101020C,
        "versionCode": 0x0101021B,
        "versionName": 0x0101021C,
        "targetSdkVersion": 0x01010270,
        "maxSdkVersion": 0x01010271,
        "hardwareAccelerated": 0x010102D3,
    }
    pool = {key: i for i, key in enumerate(resources)}

    def intern(value):
        return pool.setdefault(value, len(pool))

    def chunk(kind, header, payload):
        size = 8 + len(header)
        return pack("<HHI", kind, size, size + len(payload)) + header + payload

    prefix = intern("android")
    android = intern("http://schemas.android.com/apk/res/android")
    namespace = pack("<II", prefix, android)
    nodes = bytearray()

    def node(kind, payload):
        nodes.extend(chunk(kind, pack("<II", 1, absent), payload))

    def start(tag, *attributes):
        element = pack("<II6H", absent, intern(tag), 20, 20, len(attributes), 0, 0, 0)
        for key, kind, value in attributes:
            ns = android if key in resources else absent
            raw = absent
            if kind == string:
                raw = value = intern(value)
            element += pack("<IIIHBBI", ns, intern(key), raw, 8, 0, kind, value)
        node(0x0102, element)

    def end(tag):
        node(0x0103, pack("<II", absent, pool[tag]))

    def leaf(tag, *attributes):
        start(tag, *attributes)
        end(tag)

    node(0x0100, namespace)
    start("manifest",
          ("versionCode", decimal, 1),
          ("versionName", string, "1.0"),
          ("package", string, "ie.roomtone.player"))
    leaf("uses-sdk", ("minSdkVersion", decimal, 28), ("targetSdkVersion", decimal, 34))
    leaf("uses-permission", ("name", string, "android.permission.READ_MEDIA_AUDIO"))
    leaf("uses-permission",
         ("name", string, "android.permission.READ_EXTERNAL_STORAGE"),
         ("maxSdkVersion", decimal, 32))
    start("application",
          ("theme", reference, 0x0103022E),  # Theme.Material.NoActionBar
          ("label", string, "Roomtone"),
          ("hardwareAccelerated", boolean, 0xFFFFFFFF))
    # keyboardHidden | orientation | screenSize | smallestScreenSize
    start("activity",
          ("name", string, ".Main"),
          ("exported", boolean, 0xFFFFFFFF),
          ("configChanges", flags, 0x20 | 0x80 | 0x400 | 0x800))
    start("intent-filter")
    leaf("action", ("name", string, "android.intent.action.MAIN"))
    leaf("category", ("name", string, "android.intent.category.LAUNCHER"))
    end("intent-filter")
    end("activity")
    end("application")
    end("manifest")
    node(0x0101, namespace)

    # All strings here fit the single-word UTF-16 length encoding.
    offsets = bytearray()
    data = bytearray()
    for value in pool:
        offsets.extend(pack("<I", len(data)))
        encoded = value.encode("utf-16le")
        data.extend(pack("<H", len(encoded) // 2) + encoded + b"\0\0")
    data.extend(bytes(-len(data) % 4))
    header = pack("<5I", len(pool), 0, 0, 28 + len(offsets), 0)
    strings = chunk(0x0001, header, offsets + data)
    mapping = chunk(0x0180, b"", pack(f"<{len(resources)}I", *resources.values()))
    return chunk(0x0003, b"", strings + mapping + nodes)
