package ie.roomtone.player;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.Arrays;

/** Run by `python android/build.py --test`. */
final class RangeTest {
    private static final int OFFSET = 7;
    private static final byte[] SONG = new byte[1000];

    public static void main(String[] args) throws IOException {
        for (int i = 0; i < SONG.length; i++) SONG[i] = (byte) (i * 31);

        expect(null, 1000, 200, 0, 999, null);
        expect("bytes=0-", 1000, 206, 0, 999, "bytes 0-999/1000");
        expect("bytes=600-", 1000, 206, 600, 999, "bytes 600-999/1000");
        expect("bytes=10-19", 1000, 206, 10, 19, "bytes 10-19/1000");
        expect("Bytes = 10 - 5000", 1000, 206, 10, 999, "bytes 10-999/1000");
        expect("bytes=-100", 1000, 206, 900, 999, "bytes 900-999/1000");
        expect("bytes=-5000", 1000, 206, 0, 999, "bytes 0-999/1000");
        expect("bytes=999-999", 1000, 206, 999, 999, "bytes 999-999/1000");
        expect("bytes=1000-", 1000, 416, 0, -1, "bytes */1000");
        expect("bytes=-0", 1000, 416, 0, -1, "bytes */1000");
        expect("bytes=0-", 0, 416, 0, -1, "bytes */0");
        expect("bytes=99999999999999999999-", 1000, 416, 0, -1, "bytes */1000");
        for (String ignored : new String[] {"", "bytes=", "bytes=-", "bytes=9-2", "bytes=0-1,5-6", "items=0-1"}) {
            expect(ignored, 1000, 200, 0, 999, null);
        }

        Path file = Files.createTempFile("range", ".bin");
        try {
            byte[] padded = new byte[OFFSET + SONG.length + 5];
            System.arraycopy(SONG, 0, padded, OFFSET, SONG.length);
            Files.write(file, padded);
            for (String header : new String[] {null, "bytes=0-", "bytes=600-", "bytes=10-19", "bytes=-100"}) {
                Range range = Range.parse(header, SONG.length);
                byte[] wanted = Arrays.copyOfRange(SONG, (int) range.start, (int) range.end + 1);
                check(Arrays.equals(wanted, read(file, range, true)), "as Chromium reads " + header);
                check(Arrays.equals(wanted, read(file, range, false)), "read plainly " + header);
            }
            check(read(file, Range.parse("bytes=1000-", SONG.length), false).length == 0, "416 has no body");
        } finally {
            Files.delete(file);
        }
        System.out.println("range: all passed");
    }

    /** Chromium's order of calls: available, skip to the first byte, then read. */
    private static byte[] read(Path file, Range range, boolean likeChromium) throws IOException {
        FileChannel channel = FileChannel.open(file, StandardOpenOption.READ);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (RangeStream stream = new RangeStream(channel, OFFSET, SONG.length, range, channel)) {
            if (likeChromium) {
                check(stream.available() == SONG.length, "available is the whole file");
                for (long left = range.start; left > 0; ) left -= stream.skip(left);
            }
            byte[] buffer = new byte[64];
            for (int count; (count = stream.read(buffer, 0, buffer.length)) >= 0; ) out.write(buffer, 0, count);
        }
        check(!channel.isOpen(), "closed");
        return out.toByteArray();
    }

    private static void expect(String header, long size, int status, long start, long end, String contentRange) {
        Range range = Range.parse(header, size);
        check(range.status == status && range.start == start && range.end == end
                && java.util.Objects.equals(range.contentRange(), contentRange), header + " of " + size);
    }

    private static void check(boolean passed, String what) {
        if (!passed) throw new AssertionError(what);
    }
}
