package ie.roomtone.player;

/** The part of a file asked for by an HTTP Range header. Only single byte ranges are honoured. */
final class Range {
    final int status;
    final long start;
    final long end;
    private final long size;

    private Range(int status, long start, long end, long size) {
        this.status = status;
        this.start = start;
        this.end = end;
        this.size = size;
    }

    static Range parse(String header, long size) {
        Range whole = new Range(200, 0, size - 1, size);
        if (header == null) return whole;
        String text = header.trim().toLowerCase(java.util.Locale.ROOT);
        if (!text.matches("bytes\\s*=\\s*(\\d+\\s*-\\s*\\d*|-\\s*\\d+)")) return whole;

        String spec = text.substring(text.indexOf('=') + 1).replaceAll("\\s", "");
        int dash = spec.indexOf('-');
        long first;
        long last = size - 1;
        try {
            if (dash == 0) {
                long suffix = Long.parseLong(spec.substring(1));
                if (suffix == 0) return unsatisfiable(size);
                first = Math.max(0, size - suffix);
            } else {
                first = Long.parseLong(spec.substring(0, dash));
                if (dash < spec.length() - 1) {
                    long asked = Long.parseLong(spec.substring(dash + 1));
                    if (asked < first) return whole;
                    last = Math.min(last, asked);
                }
            }
        } catch (NumberFormatException tooLarge) {
            return unsatisfiable(size);
        }
        return first >= size ? unsatisfiable(size) : new Range(206, first, last, size);
    }

    private static Range unsatisfiable(long size) {
        return new Range(416, 0, -1, size);
    }

    String reason() {
        return status == 200 ? "OK" : status == 206 ? "Partial Content" : "Range Not Satisfiable";
    }

    /** The Content-Range value, or null for a whole file. */
    String contentRange() {
        if (status == 200) return null;
        return "bytes " + (status == 206 ? start + "-" + end : "*") + "/" + size;
    }
}
