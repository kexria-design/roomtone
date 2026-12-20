package ie.roomtone.player;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;

/**
 * Serves one range of a file to the WebView.
 *
 * Chromium applies the Range header to intercepted responses itself: it takes available() as the size of the whole
 * file and then skips to the first byte. A stream already placed at the range would be skipped twice, so this one
 * reports the whole file and lets itself be skipped. If nobody skips, the first read starts at the range.
 */
final class RangeStream extends InputStream {
    private final FileChannel channel;
    private final long offset;
    private final long length;
    private final Range range;
    private final Closeable owner;
    private long position;
    private boolean reading;

    /** @param offset where the file begins inside the channel */
    RangeStream(FileChannel channel, long offset, long length, Range range, Closeable owner) {
        this.channel = channel;
        this.offset = offset;
        this.length = length;
        this.range = range;
        this.owner = owner;
    }

    @Override
    public int available() {
        if (range.status == 416) return 0;
        long left = (reading ? range.end + 1 : length) - position;
        return (int) Math.max(0, Math.min(Integer.MAX_VALUE, left));
    }

    @Override
    public long skip(long count) {
        long limit = reading ? range.end + 1 : length;
        long skipped = Math.max(0, Math.min(count, limit - position));
        position += skipped;
        return skipped;
    }

    @Override
    public int read() throws IOException {
        byte[] one = new byte[1];
        return read(one, 0, 1) < 0 ? -1 : one[0] & 255;
    }

    @Override
    public int read(byte[] target, int start, int count) throws IOException {
        if (!reading) {
            reading = true;
            if (position == 0) position = range.start;
        }
        if (count == 0) return 0;
        long left = range.end + 1 - position;
        if (left <= 0) return -1;
        ByteBuffer buffer = ByteBuffer.wrap(target, start, (int) Math.min(count, left));
        int got = channel.read(buffer, offset + position);
        if (got > 0) position += got;
        return got;
    }

    @Override
    public void close() throws IOException {
        owner.close();
    }
}
